import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readComposition } from '../apps/server/src/composition.ts';
import { checkCompositionInput } from '../apps/server/src/operation-contract.ts';

const example = () => JSON.parse(readFileSync(new URL('../examples/composition.json', import.meta.url), 'utf8'));
const errors = (change) => {
  const composition = example();
  change(composition);
  return readComposition(JSON.stringify(composition)).errors.map((error) => error.path);
};

test('the example is accepted and lists the assets it needs', () => {
  const read = readComposition(JSON.stringify(example()));
  assert.deepEqual(read.errors, []);
  assert.deepEqual(read.assets.map(({ assetId, kind }) => [assetId, kind]),
    [['asset_image_demo', 'image'], ['asset_voice_demo', 'audio']]);
});

test('no code, markup option or address can be slipped in', () => {
  const first = (composition) => composition.scenes[0].layers[0];
  assert.deepEqual(errors((c) => { first(c).style = 'position:fixed'; }), ['/scenes/0/layers/0/style']);
  assert.deepEqual(errors((c) => { c.script = 'alert(1)'; }), ['/script']);
  assert.ok(errors((c) => { first(c).assetId = 'https://example.invalid/a.png'; }).includes('/scenes/0/layers/0/assetId'));
  assert.ok(errors((c) => { first(c).type = 'html'; }).length > 0);
  assert.deepEqual(errors((c) => { c.scenes[0].layers[1].fontFamily = 'url(https://example.invalid)'; }),
    ['/scenes/0/layers/1/fontFamily']);
  assert.deepEqual(readComposition('<script>').errors.map((error) => error.message), ['is not valid JSON']);
});

test('frames stay inside their scene and tracks inside the video', () => {
  // 150 + 165 frames with 15 shared: 300 frames.
  assert.deepEqual(errors((c) => { c.audioTracks[0].durationFrames = 301; }), ['/audioTracks/0']);
  assert.deepEqual(errors((c) => { c.audioTracks[0].fadeInFrames = 200; c.audioTracks[0].fadeOutFrames = 101; }), ['/audioTracks/0']);
  assert.deepEqual(errors((c) => { c.scenes[0].layers[0].endFrame = 151; }), ['/scenes/0/layers/0']);
  assert.deepEqual(errors((c) => { c.scenes[0].layers[1].animation.durationFrames = 151; }), ['/scenes/0/layers/1/animation']);
  assert.deepEqual(errors((c) => { c.subtitles.cues[1].startFrame = 119; }), ['/subtitles/cues/1']);
  assert.deepEqual(errors((c) => { c.subtitles.cues[1].endFrame = 301; }), ['/subtitles/cues/1']);
});

test('transitions cannot run past a scene or pile up', () => {
  const cut = { type: 'cut', durationFrames: 0 };
  const fade = (durationFrames) => ({ type: 'crossfade', durationFrames });
  const scene = (id, transition) => ({ id, durationFrames: 30, layers: [], transition });
  const of = (...scenes) => (c) => { c.scenes = scenes; c.audioTracks = []; delete c.subtitles; };
  assert.deepEqual(errors(of(scene('a', fade(15)), scene('b', fade(15)), scene('c', cut))), []);
  assert.deepEqual(errors(of(scene('a', fade(20)), scene('b', fade(15)), scene('c', cut))), ['/scenes/1/transition']);
  assert.deepEqual(errors(of(scene('a', fade(30)), scene('b', cut))), ['/scenes/0/transition']);
  assert.deepEqual(errors(of(scene('a', fade(5)))), ['/scenes/0/transition']);
  assert.deepEqual(errors(of(scene('a', { type: 'cut', durationFrames: 3 }), scene('b', cut))), ['/scenes/0/transition']);
  assert.deepEqual(errors(of(scene('a', cut), scene('a', cut))), ['/scenes/1/id']);
});

test('limits and encoder constraints apply', () => {
  assert.deepEqual(errors((c) => { c.width = 1919; }), ['']);
  assert.deepEqual(errors((c) => { c.scenes[1].durationFrames = 600 * 30; }), ['/scenes']);
  const many = (c) => {
    c.audioTracks = Array.from({ length: 100 }, (_, index) => ({ assetId: `a${index}`, startFrame: 0, durationFrames: 1, volume: 1 }));
  };
  assert.deepEqual(errors(many), ['']);
  assert.deepEqual(errors((c) => { Object.assign(c.scenes[1].layers[0], { chartType: 'pie', data: [{ label: 'x', value: 0 }] }); }),
    ['/scenes/1/layers/0/data']);
});

test('a render operation must declare its composition input', () => {
  const outputs = [{ name: 'video', mimeTypes: ['video/mp4'], required: true }];
  const definition = (inputs, providerId = 'remotion') => ({ providerId, inputs, outputs });
  const composition = { name: 'composition', mimeTypes: ['application/json'], required: true };
  assert.deepEqual(checkCompositionInput(definition([composition])), []);
  assert.deepEqual(checkCompositionInput(definition([], 'comfyui')), []);
  for (const inputs of [[], [{ ...composition, required: false }], [{ ...composition, multiple: true }]]) {
    assert.equal(checkCompositionInput(definition(inputs)).length, 1);
  }
});
