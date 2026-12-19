// A fictional budget video, checked with the server's own validation. Every five
// seconds a white square and a click share one frame, to measure the A/V sync.
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { readComposition } from '../../apps/server/src/composition.ts';

export const FPS = 30;
export const MARK_EVERY = 5 * FPS;
const SCENE = 6 * FPS;
const OVERLAP = 15;

const base = { left: 160, width: 1600, startFrame: 0 };
const text = (content, top, fontSize, end) => ({ ...base, type: 'text', top, height: fontSize * 2, endFrame: end, content, fontSize, color: '#ffffff', align: 'center', animation: { type: 'fade-in', durationFrames: 15, easing: 'ease-out' } });
const data = [{ label: 'Logement', value: 720 }, { label: 'Courses', value: 340 }, { label: 'Transport', value: 160 }, { label: 'Loisirs', value: 110 }];

function scene(i, length, transition) {
  const end = length;
  const kind = i % 4;
  const layers = [text(`Budget fictif — partie ${i + 1}`, 60, 72, end)];
  if (kind === 0) layers.push({ ...base, type: 'image', top: 240, height: 700, endFrame: end, assetId: 'image.svg', objectFit: 'contain', animation: { type: 'zoom-in', durationFrames: 30, easing: 'ease-in-out' } });
  if (kind === 1) layers.push({ ...base, type: 'chart', top: 240, height: 640, endFrame: end, chartType: 'bar', data });
  if (kind === 2) layers.push({ type: 'video', left: 320, top: 220, width: 1280, height: 720, startFrame: 0, endFrame: end, assetId: 'clip.mp4', shortClip: 'loop' });
  if (kind === 3) {
    layers.push({ type: 'chart', left: 100, top: 240, width: 850, height: 640, startFrame: 0, endFrame: end, chartType: i % 8 === 3 ? 'pie' : 'line', data });
    layers.push({ type: 'shape', left: 1050, top: 330, width: 700, height: 420, startFrame: 0, endFrame: end, shape: 'rectangle', color: '#2a3a63', borderRadius: 32, animation: { type: 'slide-in', durationFrames: 20, easing: 'ease-out' } });
    layers.push({ ...text('Reste à vivre : 1 250 €', 480, 56, end), left: 1080, width: 640, zIndex: 1 });
  }
  return { id: `scene-${i}`, durationFrames: length, backgroundColor: kind % 2 ? '#101828' : '#14213d', layers, transition };
}

export function composition(seconds) {
  const total = seconds * FPS;
  const count = Math.round((total - OVERLAP) / (SCENE - OVERLAP));
  const scenes = [];
  let covered = 0;
  for (let i = 0; i < count; i += 1) {
    const last = i === count - 1;
    const length = last ? total - covered : SCENE;
    const transition = last ? { type: 'cut', durationFrames: 0 } : { type: i % 2 ? 'slide' : 'crossfade', durationFrames: OVERLAP };
    scenes.push(scene(i, length, transition));
    covered += length - OVERLAP;
  }

  // Every scene showing a marked frame carries the square, so a transition cannot hide it.
  let start = 0;
  for (const s of scenes) {
    for (let mark = Math.ceil(start / MARK_EVERY) * MARK_EVERY; mark < start + s.durationFrames; mark += MARK_EVERY) {
      s.layers.push({ type: 'shape', left: 0, top: 0, width: 96, height: 96, zIndex: 1000, startFrame: mark - start, endFrame: mark - start + 1, shape: 'rectangle', color: '#ffffff' });
    }
    start += s.durationFrames - s.transition.durationFrames;
  }

  const audioTracks = [
    { assetId: 'clicks.wav', startFrame: 0, durationFrames: total, volume: 1 },
    { assetId: 'music.wav', startFrame: 0, durationFrames: total, volume: 0.5, fadeInFrames: 45, fadeOutFrames: 45 },
  ];
  const cues = [];
  // The voice stays between two clicks.
  for (let mark = 0; mark + MARK_EVERY <= total; mark += MARK_EVERY) {
    audioTracks.push({ assetId: 'voice.wav', startFrame: mark + 20, trimStartFrame: (mark / MARK_EVERY % 8) * 100, durationFrames: 105, volume: 0.6, fadeInFrames: 5, fadeOutFrames: 10 });
    cues.push({ startFrame: mark + 20, endFrame: mark + 125, text: `Sous-titre fictif ${mark / MARK_EVERY + 1} : on met de côté 150 € par mois.` });
  }
  const result = { schemaVersion: '1.0.0', width: 1920, height: 1080, fps: FPS, scenes, audioTracks, subtitles: { cues, fontSize: 40, color: '#ffffff', backgroundColor: '#000000aa' } };
  const { errors } = readComposition(JSON.stringify(result));
  if (errors?.length) throw new Error(`invalid composition: ${JSON.stringify(errors.slice(0, 5))}`);
  return result;
}

// node composition.mjs <work folder>
const work = process.argv[2];
if (!work) throw new Error('usage: node composition.mjs <work folder>');
for (const seconds of [30, 300]) writeFileSync(`${work}/composition-${seconds}.json`, JSON.stringify(composition(seconds)));
