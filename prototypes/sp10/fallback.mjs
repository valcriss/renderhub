// SP-10: what happens when NVENC cannot run, and a one frame test that tells it
// beforehand. Run from the same folder as encode.mjs, after it:
//   node fallback.mjs
import { Buffer } from 'node:buffer';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

const here = process.cwd();
const tools = path.join(here, 'node_modules/@remotion/compositor-win32-x64-msvc');
const out = path.join(here, 'sp10');
const self = fileURLToPath(import.meta.url);

function blackPng(size) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 2; // 8 bits, RGB
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(size * (1 + size * 3)))), chunk('IEND', Buffer.alloc(0))]);
}

// One black frame: the cheapest way to know whether NVENC answers on this computer.
function probe(env) {
  const frame = path.join(out, 'black.png');
  writeFileSync(frame, blackPng(256));
  const started = Date.now();
  try {
    execFileSync(path.join(tools, 'ffmpeg.exe'), ['-v', 'error', '-y', '-i', frame,
      '-c:v', 'h264_nvenc', '-pix_fmt', 'yuv420p', path.join(out, 'probe.mp4')], { cwd: tools, env: { ...process.env, ...env }, stdio: 'pipe' });
    return { usable: true, milliseconds: Date.now() - started };
  } catch (error) {
    return { usable: false, milliseconds: Date.now() - started, message: String(error.stderr).trim().split('\n')[0].slice(0, 200) };
  }
}

if (process.argv[2]) {
  const { renderMedia, selectComposition } = await import('@remotion/renderer');
  const { bundle } = await import('@remotion/bundler');
  const serveUrl = await bundle({ entryPoint: path.join(here, 'src/index.jsx'), publicDir: path.join(here, 'public'), rootDir: here });
  const inputProps = { composition: JSON.parse(readFileSync('composition-30.json', 'utf8')) };
  const composition = await selectComposition({ serveUrl, id: 'declarative', inputProps });
  await renderMedia({ serveUrl, composition, inputProps, codec: 'h264', outputLocation: path.join(out, 'hidden.mp4'), hardwareAcceleration: process.argv[2] });
} else {
  // An NVIDIA device hidden from the process stands for a GPU that cannot encode.
  const hidden = { CUDA_VISIBLE_DEVICES: '-1' };
  const result = { probe: probe({}), probeWithoutGpu: probe(hidden), renderWithoutGpu: {} };
  for (const mode of ['if-possible', 'required']) {
    const child = spawnSync(process.execPath, [self, mode], { env: { ...process.env, ...hidden }, encoding: 'utf8', timeout: 300_000 });
    result.renderWithoutGpu[mode] = { exitCode: child.status, error: child.stderr.split('\n').find((line) => /Error/.test(line))?.trim().slice(0, 200) ?? null };
  }
  console.log(JSON.stringify(result));
  writeFileSync(path.join(out, 'fallback.json'), `${JSON.stringify(result, null, 2)}\n`);
}
