// What a Remotion composition may contain. Pure validation: no database, no
// storage. The JSON Schema closes the structure; the rules here relate the
// frames, the scenes and the tracks to each other.
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { FieldError } from './operation-contract.js';

// Proposed limits. RH-35 keeps canvases above STANDARD_SIDE for the high profile.
export const MAX_COMPOSITION_BYTES = 2 * 1024 * 1024;
export const MAX_SECONDS = 600;
/** The longest side the standard profile renders. */
export const STANDARD_SIDE = 1920;
export const MAX_LAYERS = 2000;
export const MAX_ASSETS = 100;
const MAX_ERRORS = 50;
/** Generic families only: the renderer ships no font file. */
export const FONT_FAMILIES = ['sans-serif', 'serif', 'monospace'];

type Layer = {
  type: 'image' | 'video' | 'text' | 'shape' | 'chart';
  width: number; height: number; startFrame: number; endFrame: number;
  assetId?: string; fontFamily?: string; animation?: { type: string; durationFrames: number };
  chartType?: string; data?: { value: number }[];
};
type Scene = { id: string; durationFrames: number; layers: Layer[]; transition: { type: string; durationFrames: number } };
export type Composition = {
  width: number; height: number; fps: number; scenes: Scene[];
  audioTracks: { assetId: string; startFrame: number; durationFrames: number; fadeInFrames?: number; fadeOutFrames?: number }[];
  subtitles?: { cues: { startFrame: number; endFrame: number }[] };
};
export type AssetReference = { assetId: string; kind: 'image' | 'video' | 'audio'; path: string };

const schema = JSON.parse(readFileSync(new URL('../../../contracts/composition.schema.json', import.meta.url), 'utf8')) as object;
const contract = new Ajv2020({ strict: false, discriminator: true }).compile(schema);

function checkRules(composition: Composition, fail: (path: string, message: string) => void) {
  const { scenes, fps } = composition;
  if (composition.width % 2 || composition.height % 2) fail('', 'width and height must be even, as H.264 requires');

  let total = 0;
  let layers = 0;
  const ids = new Set<string>();
  scenes.forEach((scene, index) => {
    const at = `/scenes/${index}`;
    const { type, durationFrames: overlap } = scene.transition;
    if (ids.has(scene.id)) fail(`${at}/id`, 'is already used by another scene');
    ids.add(scene.id);

    if (type === 'cut') {
      if (overlap !== 0) fail(`${at}/transition`, 'a cut has no duration');
    } else if (index === scenes.length - 1) {
      fail(`${at}/transition`, 'the last scene must end with a cut');
    } else if (overlap < 1 || overlap >= scene.durationFrames || overlap >= scenes[index + 1]!.durationFrames) {
      fail(`${at}/transition`, 'must last at least one frame and be shorter than both scenes');
    }
    const incoming = index > 0 ? scenes[index - 1]!.transition.durationFrames : 0;
    if (incoming + overlap > scene.durationFrames) fail(`${at}/transition`, 'would overlap the previous transition');
    total += scene.durationFrames - (index < scenes.length - 1 ? overlap : 0);

    layers += scene.layers.length;
    scene.layers.forEach((layer, position) => {
      const path = `${at}/layers/${position}`;
      if (layer.startFrame >= layer.endFrame || layer.endFrame > scene.durationFrames) {
        fail(path, 'must start before it ends, within its scene');
      } else if (layer.animation && layer.animation.durationFrames > layer.endFrame - layer.startFrame) {
        fail(`${path}/animation`, 'must not last longer than its layer');
      }
      if (layer.fontFamily !== undefined && !FONT_FAMILIES.includes(layer.fontFamily)) {
        fail(`${path}/fontFamily`, `must be one of ${FONT_FAMILIES.join(', ')}`);
      }
      if (layer.chartType === 'pie'
          && (layer.data!.some(({ value }) => value < 0) || !layer.data!.some(({ value }) => value > 0))) {
        fail(`${path}/data`, 'a pie needs values of zero or more, with at least one above zero');
      }
    });
  });
  if (layers > MAX_LAYERS) fail('/scenes', `must not hold more than ${MAX_LAYERS} layers in total`);
  if (total > MAX_SECONDS * fps) fail('/scenes', `must not last more than ${MAX_SECONDS} seconds`);

  composition.audioTracks.forEach((track, index) => {
    const path = `/audioTracks/${index}`;
    if (track.startFrame + track.durationFrames > total) fail(path, 'must end within the video');
    if ((track.fadeInFrames ?? 0) + (track.fadeOutFrames ?? 0) > track.durationFrames) fail(path, 'fades must fit in the track');
  });

  let previous = 0;
  composition.subtitles?.cues.forEach((cue, index) => {
    if (cue.startFrame < previous || cue.startFrame >= cue.endFrame || cue.endFrame > total) {
      fail(`/subtitles/cues/${index}`, 'cues must follow each other without overlap, within the video');
    }
    previous = cue.endFrame;
  });
}

function references(composition: Composition): AssetReference[] {
  const found: AssetReference[] = [];
  composition.scenes.forEach((scene, index) => scene.layers.forEach((layer, position) => {
    if (layer.type === 'image' || layer.type === 'video') {
      found.push({ assetId: layer.assetId!, kind: layer.type, path: `/scenes/${index}/layers/${position}/assetId` });
    }
  }));
  composition.audioTracks.forEach(({ assetId }, index) => found.push({ assetId, kind: 'audio', path: `/audioTracks/${index}/assetId` }));
  return found;
}

/** Checks a composition file and lists the assets it needs. Error paths are relative to the file. */
export function readComposition(file: string): { errors: FieldError[]; assets: AssetReference[]; longestSide?: number } {
  const errors: FieldError[] = [];
  const fail = (path: string, message: string) => {
    if (errors.length < MAX_ERRORS) errors.push({ path, message });
  };
  let value: unknown;
  try {
    value = JSON.parse(file);
  } catch {
    fail('', 'is not valid JSON');
    return { errors, assets: [] };
  }
  if (!contract(value)) {
    for (const { instancePath, message, params } of contract.errors ?? []) {
      const extra = (params as { additionalProperty?: string }).additionalProperty;
      fail(`${instancePath}${extra ? `/${extra}` : ''}`, message ?? 'is invalid');
    }
    return { errors, assets: [] };
  }
  const composition = value as Composition;
  checkRules(composition, fail);
  const assets = references(composition);
  if (new Set(assets.map((asset) => asset.assetId)).size > MAX_ASSETS) fail('', `must not use more than ${MAX_ASSETS} assets`);
  return { errors, assets: errors.length > 0 ? [] : assets, longestSide: Math.max(composition.width, composition.height) };
}
