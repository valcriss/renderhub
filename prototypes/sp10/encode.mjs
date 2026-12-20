// SP-10: CPU against NVENC, through Remotion and through FFmpeg alone.
// The absence of a usable GPU is tried apart, by fallback.mjs.
// Run from a folder set up for SP-09 (node_modules, src/, public/, composition-30.json):
//   node encode.mjs <filmed clip.mp4>
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const here = process.cwd();
const tools = path.join(here, 'node_modules/@remotion/compositor-win32-x64-msvc');
const tool = (name, args, env = {}) => execFileSync(path.join(tools, `${name}.exe`), args,
  { cwd: tools, maxBuffer: 1 << 29, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
const out = path.join(here, 'sp10');
mkdirSync(out, { recursive: true });
const report = { gpu: String(execFileSync('nvidia-smi', ['--query-gpu=name,driver_version', '--format=csv,noheader'])).trim(), pipeline: {}, ffmpeg: {} };
const save = () => writeFileSync(path.join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

function probe(file) {
  const { streams } = JSON.parse(tool('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file]));
  const video = streams.find((stream) => stream.codec_type === 'video');
  return {
    video: `${video.codec_name} ${video.profile} ${video.pix_fmt} ${video.width}x${video.height} ${video.nb_frames} frames`,
    videoKbps: Math.round(video.bit_rate / 1000), megabytes: +(statSync(file).size / 1e6).toFixed(1),
  };
}

// Luma of three frames per second.
function frames(file) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'renderhub-sp10-'));
  tool('ffmpeg', ['-v', 'error', '-i', file, '-an', '-r', '3', '-pix_fmt', 'gray', '-c:v', 'rawvideo', '-f', 'image2', path.join(scratch, '%05d.raw')]);
  const read = readdirSync(scratch).sort().map((name) => readFileSync(path.join(scratch, name)));
  rmSync(scratch, { recursive: true });
  return read;
}

// PSNR, and the mean SSIM of 8x8 blocks, against the near lossless reference.
function quality(reference, file, width) {
  const other = frames(file);
  if (other.length !== reference.length) throw new Error(`${other.length} frames against ${reference.length}`);
  let squares = 0, pixels = 0, ssim = 0, blocks = 0, worst = 1;
  reference.forEach((a, index) => {
    const b = other[index];
    const height = a.length / width;
    let sum = 0, count = 0;
    for (let top = 0; top + 8 <= height; top += 8) {
      for (let left = 0; left + 8 <= width; left += 8) {
        let ma = 0, mb = 0, va = 0, vb = 0, cov = 0;
        for (let y = top; y < top + 8; y += 1) {
          for (let x = left; x < left + 8; x += 1) {
            const p = a[y * width + x], q = b[y * width + x];
            ma += p; mb += q; va += p * p; vb += q * q; cov += p * q;
            squares += (p - q) ** 2; pixels += 1;
          }
        }
        ma /= 64; mb /= 64;
        va = va / 64 - ma * ma; vb = vb / 64 - mb * mb; cov = cov / 64 - ma * mb;
        sum += ((2 * ma * mb + 6.5025) * (2 * cov + 58.5225)) / ((ma * ma + mb * mb + 6.5025) * (va + vb + 58.5225));
        count += 1;
      }
    }
    ssim += sum; blocks += count; worst = Math.min(worst, sum / count);
  });
  return { psnrDb: +(10 * Math.log10((255 ** 2 * pixels) / squares)).toFixed(2), ssim: +(ssim / blocks).toFixed(5), worstFrameSsim: +worst.toFixed(5) };
}

copyFileSync(process.argv[2], 'public/filmed.mp4');
const serveUrl = await bundle({ entryPoint: path.join(here, 'src/index.jsx'), publicDir: path.join(here, 'public'), rootDir: here });
const filmed = {
  schemaVersion: '1.0.0', width: 1920, height: 1080, fps: 30, audioTracks: [],
  scenes: [{ id: 'filmed', durationFrames: 900, transition: { type: 'cut', durationFrames: 0 }, layers: [
    { type: 'video', assetId: 'filmed.mp4', left: 0, top: 0, width: 1920, height: 1080, startFrame: 0, endFrame: 900, shortClip: 'loop' },
  ] }],
};
const contents = { budget: JSON.parse(readFileSync('composition-30.json', 'utf8')), filmed };

async function render(composition, output, options) {
  const inputProps = { composition };
  const selected = await selectComposition({ serveUrl, id: 'declarative', inputProps });
  const started = Date.now();
  await renderMedia({ serveUrl, composition: selected, inputProps, codec: 'h264', outputLocation: output, ...options });
  return +((Date.now() - started) / 1000).toFixed(1);
}

const references = {};
for (const [content, composition] of Object.entries(contents)) {
  const lossless = path.join(out, `${content}-reference.mp4`);
  await render(composition, lossless, { crf: 1, x264Preset: 'veryfast' });
  references[content] = { file: lossless, frames: frames(lossless) };
  const runs = report.pipeline[content] = {};
  const run = async (name, options) => {
    const file = path.join(out, `${content}-${name}.mp4`);
    try {
      const seconds = await render(composition, file, options);
      runs[name] = { seconds, ...probe(file), ...quality(references[content].frames, file, composition.width) };
    } catch (error) {
      runs[name] = { error: String(error.message).slice(0, 300) };
    }
    console.log(content, name, JSON.stringify(runs[name]));
    save();
  };
  await run('cpu', {});
  await run('nvenc', { hardwareAcceleration: 'required' });
  await run('nvenc-cpu-bitrate', { hardwareAcceleration: 'required', videoBitrate: `${runs.cpu.videoKbps}k` });
  await run('nvenc-8M', { hardwareAcceleration: 'required', videoBitrate: '8M' });
}

// The encoders alone, on the same source: what typed FFmpeg operations will run.
const long = path.join(out, 'long-source.mp4');
tool('ffmpeg', ['-v', 'error', '-y', '-stream_loop', '3', '-i', references.filmed.file, '-c', 'copy', long]);
const ENCODERS = {
  'libx264-medium-crf23': ['-c:v', 'libx264', '-preset', 'medium', '-crf', '23'],
  'libx264-veryfast-crf23': ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'],
  'nvenc-p5-cq23': ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '23', '-b:v', '0'],
  'nvenc-p5-cq28': ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', '28', '-b:v', '0'],
};
for (const [name, args] of Object.entries(ENCODERS)) {
  const file = path.join(out, `direct-${name}.mp4`);
  const encode = (source, target) => tool('ffmpeg', ['-v', 'error', '-y', '-i', source, ...args, '-pix_fmt', 'yuv420p', '-an', target]);
  const started = Date.now();
  encode(long, file);
  const seconds = +((Date.now() - started) / 1000).toFixed(1);
  const short = path.join(out, `direct-${name}-30s.mp4`);
  encode(references.filmed.file, short);
  report.ffmpeg[name] = { secondsFor120s: seconds, ...probe(short), ...quality(references.filmed.frames, short, 1920) };
  console.log('ffmpeg', name, JSON.stringify(report.ffmpeg[name]));
  save();
}

