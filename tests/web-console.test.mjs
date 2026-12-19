import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webConsole } from '../apps/server/src/web-console.ts';
import { activeJobs, blockMessage, formatBytes, formatPercent, formatUse } from '../apps/web/src/dashboard-data.ts';
import { screenOf } from '../apps/web/src/screens.ts';

const Fastify = createRequire(new URL('../apps/server/package.json', import.meta.url))('fastify');

test('the built console is served with a strict policy, and nothing outside of it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'renderhub-web-'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>fictional</title>');
  writeFileSync(join(root, 'assets', 'app-abc.js'), 'export {};');
  const app = Fastify();
  app.get('/health', async () => ({ status: 'alive' }));
  try {
    assert.equal(await webConsole(app, join(root, 'absent')), false);
    assert.equal(await webConsole(app, root), true);
    const page = await app.inject('/');
    assert.equal(page.statusCode, 200);
    assert.match(page.headers['content-security-policy'], /default-src 'self'.*frame-ancestors 'none'/);
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.match((await app.inject('/assets/app-abc.js')).headers['cache-control'], /immutable/);
    assert.equal((await app.inject('/health')).json().status, 'alive');
    for (const url of ['/api/v1/unknown', '/absent.js', '/..%2f..%2fpackage.json']) {
      assert.ok([403, 404].includes((await app.inject(url)).statusCode), url);
    }
  } finally {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('measures are worded, and a missing one is never a zero', () => {
  assert.equal(formatBytes(0), '0 o');
  assert.equal(formatBytes(1536), '1,5 Kio');
  assert.equal(formatBytes(8 * 1024 ** 3), '8 Gio');
  assert.equal(formatBytes(null), '—');
  assert.equal(formatUse(1024, undefined), '1 Kio / —');
  assert.equal(formatPercent(42.6), '43 %');
  assert.equal(formatPercent(undefined), '—');
  assert.equal(activeJobs({ queued: 3, assigned: 1, running: 1, completed: 9 }), 2);
  assert.match(blockMessage('no_worker'), /Aucun worker/);
  assert.equal(blockMessage('a_new_reason'), 'a_new_reason');
});

test('an unknown address shows the dashboard', () => {
  assert.equal(screenOf('').label, 'Tableau de bord');
  assert.equal(screenOf('#/queue').label, 'File d’attente');
  assert.equal(screenOf('#/nowhere').label, 'Tableau de bord');
});
