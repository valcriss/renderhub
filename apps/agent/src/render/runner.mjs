// Renders one composition: node runner.mjs <request.json>. Written by the agent
// next to the packages it installed. Exit 3: out of memory. Exit 4: the
// composition or one of its media cannot be rendered. Exit 5: the video card
// failed to encode, the agent may ask again for the processor.
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, statSync, readdirSync, writeFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const request = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const here = import.meta.dirname;
const root = path.dirname(here);
const tools = path.join(root, 'node_modules/@remotion/compositor-win32-x64-msvc');

// Local files only: a media file can never make ffprobe reach the network.
const seconds = (file) => Number(execFileSync(path.join(tools, 'ffprobe.exe'),
  ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
  { cwd: tools, encoding: 'utf8' }).trim());

class Unusable extends Error {}

// What a profile changes. The composition keeps its frames, so its duration.
const PREVIEW_SIDE = 640;
const MEDIA_CACHE_BYTES = 1024 ** 3;
const BUNDLE_CACHE_BYTES = 1024 ** 3;

function settings(profile, { width, height }) {
  if (profile === 'preview') return { scale: Math.min(1, PREVIEW_SIDE / Math.max(width, height)), crf: 28, x264Preset: 'veryfast', bits: 1 };
  if (profile === 'high') return { scale: 1, crf: 15, x264Preset: 'slow', jpegQuality: 95, bits: 2 };
  return { scale: 1, bits: 1 };
}

// One black frame: whether the card encodes on this computer, asked beforehand
// because Remotion chooses it from the system alone, then dies on failure (SP-10).
function cardEncodes(folder) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const edges = Buffer.alloc(8);
    edges.writeUInt32BE(data.length, 0);
    edges.writeUInt32BE(crc32(body), 4);
    return Buffer.concat([edges.subarray(0, 4), body, edges.subarray(4)]);
  };
  const header = Buffer.from([0, 0, 1, 0, 0, 0, 1, 0, 8, 2, 0, 0, 0]);
  const frame = path.join(folder, 'probe.png');
  writeFileSync(frame, Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(256 * (1 + 256 * 3)))), chunk('IEND', Buffer.alloc(0))]));
  try {
    execFileSync(path.join(tools, 'ffmpeg.exe'), ['-v', 'error', '-y', '-i', frame, '-c:v', 'h264_nvenc',
      '-pix_fmt', 'yuv420p', path.join(folder, 'probe.mp4')], { cwd: tools, stdio: 'ignore', timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

// The bundler keeps its own cache and never empties it.
function bound(folder, limit) {
  const size = (entry) => {
    try {
      const found = statSync(entry);
      return found.isDirectory() ? readdirSync(entry).reduce((sum, name) => sum + size(path.join(entry, name)), 0) : found.size;
    } catch {
      return 0;
    }
  };
  if (size(folder) > limit) rmSync(folder, { recursive: true, force: true });
}

let onCard = false;
// A card that stops taking frames raises outside of any promise.
process.on('uncaughtException', (error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(onCard ? 5 : 1);
});

try {
  const composition = JSON.parse(readFileSync(request.composition, 'utf8'));
  const media = {};
  for (const [id, file] of Object.entries(request.media)) media[id] = { file };
  for (const layer of composition.scenes.flatMap((scene) => scene.layers)) {
    if (layer.type !== 'video') continue;
    const entry = media[layer.assetId];
    let length;
    try { length = seconds(path.join(request.publicDir, entry.file)); } catch { throw new Unusable('unreadable video'); }
    entry.frames = Math.floor(length * composition.fps + 0.001);
    if (!(entry.frames > (layer.trimStartFrame ?? 0))) throw new Unusable('the clip ends before its trim');
  }

  bound(path.join(root, '.cache'), BUNDLE_CACHE_BYTES);
  const serveUrl = await bundle({
    entryPoint: path.join(here, 'index.jsx'), rootDir: root, publicDir: request.publicDir, outDir: request.bundle,
  });
  const inputProps = { composition, media };
  const browserExecutable = request.browser;
  // Bounded, whatever the free memory of the computer.
  const caches = { offthreadVideoCacheSizeInBytes: MEDIA_CACHE_BYTES, mediaCacheSizeInBytes: MEDIA_CACHE_BYTES };
  const selected = await selectComposition({ serveUrl, id: 'declarative', inputProps, browserExecutable, ...caches });
  const { scale, crf, x264Preset, jpegQuality, bits } = settings(request.profile, composition);
  onCard = request.encoder === 'auto' && cardEncodes(path.dirname(request.output));
  for (const name of ['probe.png', 'probe.mp4']) rmSync(path.join(path.dirname(request.output), name), { force: true });
  process.stdout.write(`encoder ${onCard ? 'card' : 'processor'}\n`);
  // The card takes a bit rate and no quality level: 8 Mb/s for 1080p30 (SP-10).
  const rate = 8000 * bits * ((composition.width * composition.height * scale ** 2 * composition.fps) / (1920 * 1080 * 30));
  const encoding = onCard
    ? { hardwareAcceleration: 'required', videoBitrate: `${Math.max(1000, Math.round(rate))}k` }
    : { ...(crf && { crf }), ...(x264Preset && { x264Preset }) };
  // Remotion refuses more pages than the computer has threads.
  const concurrency = request.concurrency ? Math.min(request.concurrency, os.availableParallelism()) : null;
  let reported = -1;
  await renderMedia({
    serveUrl, composition: selected, inputProps, browserExecutable, codec: 'h264', outputLocation: request.output,
    ...caches, ...encoding, scale, concurrency, ...(jpegQuality && { jpegQuality }),
    onProgress: ({ progress }) => {
      const percent = Math.floor(progress * 100);
      if (percent !== reported) process.stdout.write(`progress ${(reported = percent)}\n`);
    },
  });
} catch (error) {
  process.stderr.write(`${error.stack ?? error}\n`);
  if (onCard) process.exit(5);
  const message = String(error.message);
  if (/out of memory|allocation failed|Target closed|crashed/i.test(message)) process.exit(3);
  // What the media components say of a file they cannot decode.
  process.exit(error instanceof Unusable || /Cannot decode|could not be decoded|unsupported or unrecognizable format|No (video|audio) track found|Could not load image|Error loading image/i.test(message) ? 4 : 1);
}
process.exit(0);
