import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from '../apps/server/src/password.ts';

test('passwords are stored as salted Argon2id and verified', async () => {
  const [first, second] = [await hashPassword('fictional passphrase'), await hashPassword('fictional passphrase')];
  assert.match(first, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('fictional passphrase', first), true);
  assert.equal(await verifyPassword('fictional passphrasf', first), false);
  assert.equal(await verifyPassword('fictional passphrase', 'scrypt$16384$8$1$aa$bb'), false);
});
