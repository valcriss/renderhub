// Renders one composition: node runner.mjs <request.json>. Written by the agent
// next to the packages it installed. Exit 3: out of memory. Exit 4: the
// composition or one of its media cannot be rendered.
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

  const serveUrl = await bundle({
    entryPoint: path.join(here, 'index.jsx'), rootDir: root, publicDir: request.publicDir, outDir: request.bundle,
  });
  const inputProps = { composition, media };
  const browserExecutable = request.browser;
  const selected = await selectComposition({ serveUrl, id: 'declarative', inputProps, browserExecutable });
  let reported = -1;
  await renderMedia({
    serveUrl, composition: selected, inputProps, browserExecutable, codec: 'h264', outputLocation: request.output,
    onProgress: ({ progress }) => {
      const percent = Math.floor(progress * 100);
      if (percent !== reported) process.stdout.write(`progress ${(reported = percent)}\n`);
    },
  });
} catch (error) {
  process.stderr.write(`${error.stack ?? error}\n`);
  const message = String(error.message);
  if (/out of memory|allocation failed|Target closed|crashed/i.test(message)) process.exit(3);
  // What the media components say of a file they cannot decode.
  process.exit(error instanceof Unusable || /Cannot decode|could not be decoded|unsupported or unrecognizable format|No (video|audio) track found|Could not load image|Error loading image/i.test(message) ? 4 : 1);
}
process.exit(0);
