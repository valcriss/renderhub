import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createApp } from '../apps/server/src/app.ts';
import { loggerOptions, redact, retentionDays } from '../apps/server/src/logging.ts';
import { logsPath, NO_LOG_FILTER } from '../apps/web/src/log-data.ts';

const SECRETS = [
  'https://files.example/a?X-Amz-Credential=AKIAFICTIONAL&X-Amz-Signature=deadbeefcafe',
  'authorization: Bearer abcdefgh.ijklmnop',
  'key rhk_abcdef123456_fictionalfictional',
  'secret whsec_fictionalfictional',
  'postgresql://renderhub:fictional-pass@postgres:5432/renderhub',
  '{"password":"fictional-pass","leaseToken":"fictional-lease"}',
];
const LEAKED = /AKIAFICTIONAL|deadbeefcafe|ijklmnop|fictionalfictional|fictional-pass|fictional-lease/;

test('secrets are removed from a text, what names them stays', () => {
  for (const text of SECRETS) assert.doesNotMatch(redact(text), LEAKED, text);
  assert.match(redact(SECRETS[4]), /postgresql:\/\/renderhub:\[redacted\]@postgres/);
  assert.equal(redact('job 42 completed'), 'job 42 completed');
});

test('the lines of the server are JSON, without query strings or secrets', async () => {
  const lines = [];
  const app = createApp(async () => {}, loggerOptions('info', { write: (line) => lines.push(line) }));
  app.get('/fail', async (request) => {
    request.log.error({ err: new Error(SECRETS.join(' ')) }, `call to ${SECRETS[0]}`);
    return {};
  });
  await app.inject('/health');
  assert.equal(lines.length, 0);
  await app.inject({ url: '/fail?name=private-name.png', headers: { authorization: 'Bearer abcdefgh.ijklmnop' } });
  await app.inject('/missing?token=fictional-pass');
  await app.close();
  const output = lines.join('');
  assert.doesNotMatch(output, LEAKED);
  assert.doesNotMatch(output, /private-name/);
  const entries = lines.map((line) => JSON.parse(line));
  const failure = entries.find((entry) => entry.err);
  assert.match(failure.reqId, /^[0-9a-f-]{36}$/);
  assert.match(failure.err.message, /\[redacted\]/);
});

test('retention is a number of days, 30 by default', () => {
  assert.equal(retentionDays(undefined), 30);
  assert.equal(retentionDays('7'), 7);
  for (const wrong of ['0', '1.5', 'x', '4000']) assert.throws(() => retentionDays(wrong));
});

test('an identifier half typed is not sent', () => {
  assert.equal(logsPath({ ...NO_LOG_FILTER, level: 'error', jobId: '1234' }), '/logs?level=error');
  const id = '00000000-0000-4000-8000-000000000000';
  assert.equal(logsPath({ ...NO_LOG_FILTER, jobId: ` ${id} ` }, '7'), `/logs?jobId=${id}&cursor=7`);
});

test('no Sentry package in the server, the console or the agent', () => {
  for (const file of ['package-lock.json', 'Cargo.lock']) {
    assert.ok(existsSync(file));
    assert.doesNotMatch(readFileSync(file, 'utf8'), /@sentry\/|name = "sentry/);
  }
});
