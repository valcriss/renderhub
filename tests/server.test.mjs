import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../apps/server/src/app.ts';

test('health is independent from dependency readiness', async () => {
  const app = createApp(async () => { throw new Error('dependency unavailable'); });
  try {
    const health = await app.inject('/health');
    const ready = await app.inject('/ready');
    assert.equal(health.statusCode, 200);
    assert.deepEqual(health.json(), { status: 'alive' });
    assert.equal(ready.statusCode, 503);
    assert.deepEqual(ready.json(), { status: 'unavailable' });
  } finally {
    await app.close();
  }
});

test('ready succeeds when dependencies respond', async () => {
  const app = createApp(async () => {});
  try {
    const ready = await app.inject('/ready');
    assert.equal(ready.statusCode, 200);
    assert.deepEqual(ready.json(), { status: 'ready' });
  } finally {
    await app.close();
  }
});
