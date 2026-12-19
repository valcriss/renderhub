// SP-09: renders the trial composition several ways and measures each run.
// Run from a folder holding this file, src/, node_modules and composition-*.json:
//   node render.mjs [voice.wav] [run name...]
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { Buffer } from 'node:buffer';
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const here = process.cwd();
const tools = path.join(here, 'node_modules/@remotion/compositor-win32-x64-msvc');
const run = (tool, args) => execFileSync(path.join(tools, `${tool}.exe`), args, { cwd: tools, maxBuffer: 1 << 29 });
const [voice, ...only] = process.argv.slice(2);
const FPS = 30;
const RATE = 48000;
mkdirSync('public', { recursive: true });
mkdirSync('out', { recursive: true });

function wav(file, seconds, sample) {
  const data = Buffer.alloc(seconds * RATE * 2);
  for (let i = 0; i < seconds * RATE; i += 1) data.writeInt16LE(Math.round(sample(i / RATE) * 32767), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  writeFileSync(file, Buffer.concat([head, data]));
}

wav('public/clicks.wav', 300, (t) => (t % 5 < 0.03 ? 0.95 * Math.cos(2 * Math.PI * 2000 * (t % 5)) : 0));
wav('public/music.wav', 300, (t) => 0.08 * Math.sin(2 * Math.PI * 220 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.25 * t)));
if (voice) copyFileSync(voice, 'public/voice.wav');
else wav('public/voice.wav', 45, (t) => 0.3 * Math.sin(2 * Math.PI * 330 * t));
writeFileSync('public/image.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="700"><defs><linearGradient id="g"><stop stop-color="#4f8cff"/><stop offset="1" stop-color="#39c08f"/></linearGradient></defs><rect width="1600" height="700" rx="40" fill="url(#g)"/>${Array.from({ length: 12 }, (_, i) => `<circle cx="${100 + i * 125}" cy="${350 + 200 * Math.sin(i)}" r="${30 + i * 4}" fill="#fff" opacity="0.6"/>`).join('')}</svg>`);

const timed = async (work) => { const start = Date.now(); const value = await work(); return [value, (Date.now() - start) / 1000]; };
const makeBundle = () => timed(() => bundle({ entryPoint: path.join(here, 'src/index.jsx'), publicDir: path.join(here, 'public'), rootDir: here }));

async function render(serveUrl, composition, output, options = {}) {
  const inputProps = { composition };
  const selected = await selectComposition({ serveUrl, id: 'declarative', inputProps });
  return renderMedia({ serveUrl, composition: selected, inputProps, codec: 'h264', outputLocation: output, ...options });
}

// The clip used by the video layers is itself a small render.
writeFileSync('public/clip.mp4', '');
rmSync('node_modules/.cache', { recursive: true, force: true });
const [clipBundle, coldBundle] = await makeBundle();
await render(clipBundle, {
  schemaVersion: '1.0.0', width: 1280, height: 720, fps: FPS, audioTracks: [],
  scenes: [{ id: 'clip', durationFrames: 90, backgroundColor: '#2b1055', transition: { type: 'cut', durationFrames: 0 }, layers: [
    { type: 'shape', shape: 'circle', color: '#ffb020', left: 100, top: 210, width: 300, height: 300, startFrame: 0, endFrame: 90, animation: { type: 'slide-out', durationFrames: 90 } },
    { type: 'text', content: 'Clip fictif', fontSize: 96, color: '#ffffff', align: 'center', left: 0, top: 300, width: 1280, height: 200, startFrame: 0, endFrame: 90 },
  ] }],
}, path.join(here, 'public/clip.mp4'));

const [serveUrl, warmBundle] = await makeBundle();

function monitor() {
  const base = os.totalmem() - os.freemem();
  let ram = 0;
  const gpu = { memoryMiB: 0, utilization: 0, temperature: 0 };
  const timer = setInterval(() => { ram = Math.max(ram, os.totalmem() - os.freemem() - base); }, 500);
  const smi = spawn('nvidia-smi', ['--query-gpu=memory.used,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits', '-l', '1']);
  smi.on('error', () => {});
  smi.stdout.on('data', (chunk) => {
    for (const line of String(chunk).trim().split('\n')) {
      const [memory, use, heat] = line.split(',').map(Number);
      gpu.memoryMiB = Math.max(gpu.memoryMiB, memory || 0);
      gpu.utilization = Math.max(gpu.utilization, use || 0);
      gpu.temperature = Math.max(gpu.temperature, heat || 0);
    }
  });
  return () => { clearInterval(timer); smi.kill(); return { extraRamGiB: +(ram / 2 ** 30).toFixed(1), gpu }; };
}

// Frame of each white square against the time of each click, both read back from the file.
function sync(file) {
  // The bundled FFmpeg only writes a few formats: a WAV file, and one raw file per frame.
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'renderhub-sp09-'));
  run('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(RATE), '-c:a', 'pcm_s16le', path.join(scratch, 'audio.wav')]);
  const whole = readFileSync(path.join(scratch, 'audio.wav'));
  const pcm = whole.subarray(whole.indexOf('data') + 8);
  const clicks = [];
  for (let i = 0; i < pcm.length / 2; i += 1) {
    if (Math.abs(pcm.readInt16LE(i * 2)) > 0.75 * 32767) { clicks.push(i / RATE); i += RATE; }
  }
  run('ffmpeg', ['-v', 'error', '-i', file, '-an', '-vf', 'crop=16:16:4:4', '-pix_fmt', 'gray', '-c:v', 'rawvideo', '-f', 'image2', path.join(scratch, '%05d.raw')]);
  const flashes = readdirSync(scratch).filter((n) => n.endsWith('.raw')).sort()
    .flatMap((n, frame) => (readFileSync(path.join(scratch, n))[136] > 200 ? [frame] : []));
  rmSync(scratch, { recursive: true });
  const offsets = flashes.map((frame) => {
    const at = frame / FPS;
    const nearest = clicks.reduce((best, c) => (Math.abs(c - at) < Math.abs(best - at) ? c : best), Infinity);
    return +((nearest - at) * 1000).toFixed(1);
  });
  return { flashes: flashes.length, clicks: clicks.length, firstOffsetMs: offsets[0], lastOffsetMs: offsets.at(-1), worstOffsetMs: Math.max(...offsets.map(Math.abs)) };
}

function probe(file) {
  const { streams, format } = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  return {
    video: `${video.codec_name} ${video.width}x${video.height} ${video.r_frame_rate} ${video.nb_frames} frames`,
    audio: audio && `${audio.codec_name} ${audio.sample_rate} Hz`,
    seconds: +Number(format.duration).toFixed(3), megabytes: +(statSync(file).size / 1e6).toFixed(1),
  };
}

const RUNS = [
  ['30s', 30, {}],
  ['30s-concurrency-1', 30, { concurrency: 1 }],
  ['30s-concurrency-8', 30, { concurrency: 8 }],
  ['30s-angle', 30, { chromiumOptions: { gl: 'angle' } }],
  ['30s-cache-240mb', 30, { mediaCacheSizeInBytes: 240 * 1024 * 1024 }],
  ['30s-nvenc', 30, { hardwareAcceleration: 'if-possible' }],
  ['30s-preview', 30, { scale: 1 / 3 }],
  ['5min-preview', 300, { scale: 1 / 3 }],
  ['5min', 300, {}],
  ['5min-nvenc', 300, { hardwareAcceleration: 'if-possible' }],
];

const report = { bundleSeconds: { cold: coldBundle, warm: warmBundle }, cpus: os.cpus().length, runs: {} };
for (const [name, seconds, options] of RUNS.filter(([n]) => only.length === 0 || only.includes(n))) {
  const output = path.join(here, `out/${name}.mp4`);
  const composition = JSON.parse(readFileSync(`composition-${seconds}.json`, 'utf8'));
  const stop = monitor();
  let renderedAt;
  let last = Date.now();
  const start = last;
  try {
    const result = await render(serveUrl, composition, output, {
      ...options,
      onProgress: ({ renderedFrames }) => { if (!renderedAt && renderedFrames === seconds * FPS) renderedAt = Date.now(); },
    });
    last = Date.now();
    const total = (last - start) / 1000;
    report.runs[name] = {
      totalSeconds: +total.toFixed(1), framesPerSecond: +((seconds * FPS) / total).toFixed(1),
      afterLastFrameSeconds: renderedAt ? +((last - renderedAt) / 1000).toFixed(1) : null,
      slowestFrameMs: result?.slowestFrames?.[0]?.time, ...stop(), ...probe(output), sync: sync(output),
    };
  } catch (error) {
    stop();
    report.runs[name] = { error: String(error).slice(0, 400) };
  }
  console.log(name, JSON.stringify(report.runs[name]));
  writeFileSync('out/report.json', JSON.stringify(report, null, 2));
}
console.log('bundle', JSON.stringify(report.bundleSeconds));
