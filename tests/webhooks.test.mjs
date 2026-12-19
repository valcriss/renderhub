import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret, readSecretKey } from '../apps/server/src/secrets.ts';
import { addressAllowed, BlockedTarget, guardedLookup, readNamedHosts, urlProblem } from '../apps/server/src/webhook-target.ts';
import { verifyWebhook } from '../examples/verify-webhook.mjs';

test('secrets are encrypted with a key, bound to their owner, and tamper evident', () => {
  const key = randomBytes(32);
  const stored = encryptSecret(key, 'whsec_fictional', 'webhook:a');
  assert.ok(!stored.includes('whsec_fictional'));
  assert.notEqual(stored, encryptSecret(key, 'whsec_fictional', 'webhook:a'));
  assert.equal(decryptSecret(key, stored, 'webhook:a'), 'whsec_fictional');
  assert.throws(() => decryptSecret(key, stored, 'webhook:b'));
  assert.throws(() => decryptSecret(randomBytes(32), stored, 'webhook:a'));
  const [version, iv, tag, data] = stored.split(':');
  assert.throws(() => decryptSecret(key, [version, iv, tag.slice(0, 4), data].join(':'), 'webhook:a'));
  assert.equal(readSecretKey(undefined), null);
  assert.equal(readSecretKey(''), null);
  assert.deepEqual(readSecretKey(key.toString('base64')), key);
  assert.throws(() => readSecretKey('short'));
});

test('only public addresses are reachable, unless the operator named the host', () => {
  for (const address of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) assert.ok(addressAllowed(address, false), address);
  const internal = [
    '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '100.64.0.1', '198.18.0.1',
    '::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::1',
  ];
  for (const address of internal) {
    assert.ok(!addressAllowed(address, false), address);
    assert.ok(addressAllowed(address, true), `named: ${address}`);
  }
  // Metadata, link-local, unspecified and multicast are refused even for a named host.
  for (const address of ['169.254.169.254', '0.0.0.0', '224.0.0.1', '255.255.255.255', 'fe80::1', '::', 'ff02::1', 'fd00:ec2::254', 'not-an-address']) {
    assert.ok(!addressAllowed(address, true), address);
  }
});

test('a webhook address is HTTPS, public and without credentials', () => {
  const named = readNamedHosts(' Hooks.internal , 127.0.0.1');
  assert.equal(urlProblem('https://hooks.example/renderhub', named), null);
  assert.equal(urlProblem('http://hooks.internal/x', named), null);
  assert.equal(urlProblem('http://127.0.0.1:8080/x', named), null);
  for (const url of [
    'http://hooks.example/x', 'ftp://hooks.example', 'https://user:pass@hooks.example', 'https://hooks.example/#a', 'nonsense',
    'https://10.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://169.254.169.254/latest', 'https://localhost/', 'https://a.localhost/',
  ]) assert.ok(urlProblem(url, readNamedHosts('')), url);
});

const resolveWith = (answers) => (host, options, done) => done(null, answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })));
const lookupWith = (answers, named, host, options = {}) => new Promise((resolve) => {
  guardedLookup(named, resolveWith(answers))(host, options, (error, address) => resolve(error ?? address));
});

test('the resolution of a name is refused if any of its addresses is private', async () => {
  const open = readNamedHosts('');
  assert.equal(await lookupWith(['93.184.216.34'], open, 'hooks.example'), '93.184.216.34');
  assert.deepEqual((await lookupWith(['93.184.216.34'], open, 'hooks.example', { all: true })).map((item) => item.address), ['93.184.216.34']);
  for (const answers of [['93.184.216.34', '10.0.0.1'], ['::1'], []]) {
    assert.ok(await lookupWith(answers, open, 'rebind.example') instanceof BlockedTarget, answers.join());
  }
  assert.equal(await lookupWith(['10.0.0.1'], readNamedHosts('hooks.internal'), 'hooks.internal'), '10.0.0.1');
  assert.ok(await lookupWith(['169.254.169.254'], readNamedHosts('hooks.internal'), 'hooks.internal') instanceof BlockedTarget);
});

test('a receiver checks the signature, the age and the identifier', () => {
  const secret = 'whsec_fictional';
  const body = JSON.stringify({ eventId: 'e1', type: 'job.completed' });
  const headers = (timestamp, change = {}) => ({
    'rh-event-id': 'e1', 'rh-timestamp': String(timestamp),
    'rh-signature': `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`, ...change,
  });
  const seen = new Set();
  assert.equal(verifyWebhook(secret, headers(1000), body, seen, 1010).eventId, 'e1');
  assert.equal(verifyWebhook(secret, headers(1100), body, seen, 1110), 'duplicate', 'a retry is signed anew but has the same id');
  const fresh = () => new Set();
  assert.equal(verifyWebhook(secret, headers(1000), body, fresh(), 1301), null, 'too old');
  assert.equal(verifyWebhook('other', headers(1000), body, fresh(), 1010), null);
  assert.equal(verifyWebhook(secret, headers(1000), `${body} `, fresh(), 1010), null);
  assert.equal(verifyWebhook(secret, headers(1000, { 'rh-signature': 'v1=00' }), body, fresh(), 1010), null);
  assert.equal(verifyWebhook(secret, headers(1000, { 'rh-event-id': 'e2' }), body, fresh(), 1010), null);
  assert.equal(verifyWebhook(secret, {}, body, fresh(), 1010), null);
});
