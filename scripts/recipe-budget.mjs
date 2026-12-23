// RH-50: a fictitious external client that only uses the public API of a deployed
// server. All the orchestration is here; RenderHub only runs the jobs.
//   RENDERHUB_URL            https address of the server
//   RENDERHUB_API_KEY        key of the fictitious application, never an argument
//   RENDERHUB_RECIPE_OUT     folder receiving the files and report.json
//   RENDERHUB_VOICE_PROFILE  optional; the first profile of the application otherwise
// Usage: node scripts/recipe-budget.mjs A|B|C|D
//   A nominal chain, B variants, C five minute renders, D three jobs for a PC that is off.
// C reuses the files of A, B its image.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const required = (name) => {
  assert.ok(process.env[name], `${name} is required`);
  return process.env[name];
};
const base = `${required('RENDERHUB_URL').replace(/\/$/, '')}/api/v1`;
const key = required('RENDERHUB_API_KEY');
const out = path.resolve(required('RENDERHUB_RECIPE_OUT'));
const trial = process.argv[2];
assert.ok(['A', 'B', 'C', 'D'].includes(trial), 'trial must be A, B, C or D');

const narration = 'Anticiper ses dépenses, c\'est garder le contrôle. Ce mois-ci, la famille Martin met de côté '
  + 'cent cinquante euros pour les vacances et soixante-quinze euros pour les imprévus.';
const prompt = 'flat illustration of a family planning a household budget at a kitchen table, jar of coins, warm colors';
const motion = 'the camera slowly zooms in, coins drop into the jar';

async function send(method, url, body, headers = {}) {
  const answer = await fetch(base + url, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body && { 'content-type': 'application/json' }), ...headers },
    ...(body && { body: JSON.stringify(body) }),
  });
  const text = await answer.text();
  assert.ok(answer.ok, `${method} ${url}: ${answer.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const reportFile = path.join(out, 'report.json');
mkdirSync(out, { recursive: true });
let report = { jobs: [] };
try {
  report = JSON.parse(readFileSync(reportFile, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
const save = () => writeFileSync(reportFile, `${JSON.stringify(report, null, 2)}\n`);

async function submit(name, operationId, parameters, inputs) {
  const { id } = await send('POST', '/jobs', { operationId, parameters, ...(inputs && { inputs }) },
    { 'idempotency-key': randomUUID() });
  console.log(`..  ${name}: job ${id}`);
  return { name, operationId, id, submitted: Date.now() };
}

// The PC may be off: there is no timeout, and a lost connection is only retried.
async function finish(job) {
  let started;
  let previous;
  for (;;) {
    await sleep(3000);
    let found;
    try {
      found = await send('GET', `/jobs/${job.id}`);
    } catch (error) {
      console.log(`    ${job.name}: ${error.message}`);
      continue;
    }
    if (found.status !== previous) console.log(`    ${job.name}: ${found.status}`);
    previous = found.status;
    if (found.status !== 'queued') started ??= Date.now();
    if (!['completed', 'failed', 'cancelled'].includes(found.status)) continue;
    assert.equal(found.status, 'completed', JSON.stringify(found));
    const assetId = found.outputs[0].assetId;
    const asset = await send('GET', `/assets/${assetId}`);
    const entry = {
      trial, name: job.name, operationId: job.operationId, jobId: job.id, assetId, sizeBytes: asset.sizeBytes,
      waitSeconds: Math.round((started - job.submitted) / 1000), runSeconds: Math.round((Date.now() - started) / 1000),
      endedAt: new Date().toISOString(),
    };
    report.jobs.push(entry);
    save();
    console.log(`ok  ${job.name}: wait ${entry.waitSeconds} s, run ${entry.runSeconds} s, ${asset.sizeBytes} bytes`);
    return { assetId, outputs: found.outputs };
  }
}

const run = async (...job) => finish(await submit(...job));

async function download(assetId, name) {
  const { url } = await send('GET', `/assets/${assetId}/download`);
  const content = Buffer.from(await (await fetch(url)).arrayBuffer());
  writeFileSync(path.join(out, name), content);
  return content;
}

async function upload(name, contentType, content) {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const prepared = await send('POST', '/assets/uploads', { name, contentType, sizeBytes: content.length, sha256 });
  const sent = await fetch(prepared.uploadUrl, { method: prepared.method, headers: prepared.headers, body: content });
  assert.ok(sent.ok, `upload ${name}: ${sent.status}`);
  return (await send('POST', `/assets/uploads/${prepared.uploadId}/complete`)).id;
}

function wavSeconds(content) {
  let byteRate;
  for (let at = 12; at + 8 <= content.length;) {
    const id = content.toString('ascii', at, at + 4);
    const size = content.readUInt32LE(at + 4);
    if (id === 'fmt ') byteRate = content.readUInt32LE(at + 16);
    if (id === 'data') return Math.min(size, content.length - at - 8) / byteRate;
    at += 8 + size + (size % 2);
  }
  throw new Error('not a WAV file');
}

// Composition cues must not overlap nor pass the end of the video.
function cues(vtt, frames, offset = 0) {
  const seconds = (text) => text.split(':').reduce((total, part) => total * 60 + Number(part.replace(',', '.')), 0);
  let last = offset;
  return vtt.split(/\r?\n\r?\n/).flatMap((block) => {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((line) => line.includes('-->'));
    if (at < 0) return [];
    const [from, to] = lines[at].split('-->').map((part) => seconds(part.trim().split(' ')[0]));
    const startFrame = Math.max(last, offset + Math.round(from * 30));
    const endFrame = Math.min(frames, offset + Math.round(to * 30));
    if (endFrame <= startFrame) return [];
    last = endFrame;
    return [{ startFrame, endFrame, text: lines.slice(at + 1).join(' ') }];
  });
}

// The image, then the clip, repeated with the narration until `frames` is filled.
function composition({ imageId, clipId, voiceId, voiceFrames, vtt }, repeat) {
  const full = { left: 0, top: 0, width: 1920, height: 1080, objectFit: 'cover' };
  const intro = 90;
  const block = Math.max(voiceFrames + 30, intro + 90);
  const scenes = [];
  const audioTracks = [];
  const texts = [];
  for (let i = 0; i < repeat; i += 1) {
    const cut = { type: 'cut', durationFrames: 0 };
    scenes.push(
      { id: `image-${i}`, durationFrames: intro, backgroundColor: '#172A2A', transition: cut, layers: [
        { ...full, type: 'image', assetId: imageId, startFrame: 0, endFrame: intro },
        { type: 'text', content: 'Anticiper ses dépenses', left: 120, top: 80, width: 1680, height: 160,
          startFrame: 0, endFrame: intro, fontSize: 80, color: '#FFFFFF', align: 'center', zIndex: 1 },
      ] },
      { id: `clip-${i}`, durationFrames: block - intro, backgroundColor: '#172A2A', transition: cut, layers: [
        { ...full, type: 'video', assetId: clipId, startFrame: 0, endFrame: block - intro, shortClip: 'freeze' },
      ] },
    );
    audioTracks.push({ assetId: voiceId, startFrame: i * block, durationFrames: voiceFrames, volume: 2 });
    texts.push(...cues(vtt, (i + 1) * block, i * block));
  }
  return {
    schemaVersion: '1.0.0', width: 1920, height: 1080, fps: 30, scenes, audioTracks,
    subtitles: { fontSize: 48, color: '#FFFFFF', backgroundColor: '#000000CC', cues: texts },
  };
}

async function render(name, document, parameters) {
  const id = await upload(`${name}.json`, 'application/json', Buffer.from(JSON.stringify(document)));
  const { assetId } = await run(name, 'remotion.video', parameters, { composition: id });
  await download(assetId, `${name}.mp4`);
}

async function voice() {
  if (process.env.RENDERHUB_VOICE_PROFILE) return process.env.RENDERHUB_VOICE_PROFILE;
  const { items } = await send('GET', '/voice-profiles');
  assert.ok(items.length, 'the application has no voice profile');
  return items[0].id;
}

const image = (seed) => ({ prompt, seed, width: 1344, height: 768 });
const clip = { prompt: motion, seed: 7, width: 768, height: 448, frames: 97 };

if (trial === 'A') {
  const voiceProfileId = await voice();
  const picture = await run('image', 'comfyui.text-to-image', image(7));
  await download(picture.assetId, 'image.png');
  const video = await run('clip', 'comfyui.ltx-image-to-video', clip, { sourceImage: picture.assetId });
  await download(video.assetId, 'clip.mp4');
  const speech = await run('voice', 'qwen3tts.text-to-speech', { text: narration, voiceProfileId, seed: 7 });
  const wav = await download(speech.assetId, 'voice.wav');
  const subtitles = await run('subtitles', 'whisper.generate-subtitles', {}, { audio: speech.assetId });
  const vttId = subtitles.outputs.find((output) => output.name === 'vtt').assetId;
  const vtt = (await download(vttId, 'voice.vtt')).toString('utf8');
  report.material = {
    imageId: picture.assetId, clipId: video.assetId, voiceId: speech.assetId,
    voiceFrames: Math.floor(wavSeconds(wav) * 30), vtt,
  };
  save();
  await render('final', composition(report.material, 1), { profile: 'standard' });
} else if (trial === 'B') {
  assert.ok(report.material, 'run trial A first');
  const source = { sourceImage: report.material.imageId };
  const wan = await run('clip-wan', 'comfyui.image-to-video', { ...clip, frames: 49 }, source);
  await download(wan.assetId, 'clip-wan.mp4');
  const speech = await run('voice-chatterbox', 'chatterbox.text-to-speech',
    { text: narration, voiceProfileId: await voice(), seed: 7 });
  await download(speech.assetId, 'voice-chatterbox.wav');
  const smooth = await run('interpolated', 'comfyui.video-interpolate', {}, { sourceVideo: wan.assetId });
  await download(smooth.assetId, 'clip-interpolated.mp4');
  const large = await run('upscaled', 'comfyui.video-upscale', {}, { sourceVideo: wan.assetId });
  await download(large.assetId, 'clip-upscaled.mp4');
} else if (trial === 'C') {
  assert.ok(report.material, 'run trial A first');
  const block = Math.max(report.material.voiceFrames + 30, 180);
  const long = composition(report.material, Math.ceil(9000 / block));
  await render('long-preview', long, { profile: 'preview' });
  await render('long-standard', long, { profile: 'standard' });
  await render('long-standard-cached', long, { profile: 'standard' });
  await render('long-high', long, { profile: 'high' });
  await render('long-nvenc', long, { profile: 'standard', encoder: 'auto' });
} else {
  const jobs = [];
  for (const seed of [1, 2, 3]) jobs.push(await submit(`offline-${seed}`, 'comfyui.text-to-image', image(seed)));
  console.log('Three jobs submitted. Start the PC or the agent; this script waits.');
  await Promise.all(jobs.map(finish));
}
console.log(`report: ${reportFile}`);
