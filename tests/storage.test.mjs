import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureBucket } from '../apps/server/src/storage.ts';

function fakeClient(...outcomes) {
  const calls = [];
  return {
    calls,
    async send(command) {
      calls.push([command.constructor.name, command.input.Bucket]);
      const outcome = outcomes.shift();
      if (outcome) throw outcome;
      return {};
    },
  };
}

const s3Error = (name, httpStatusCode) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode } });

test('an existing bucket is left untouched', async () => {
  const s3 = fakeClient();
  await ensureBucket(s3, 'assets');
  assert.deepEqual(s3.calls, [['HeadBucketCommand', 'assets']]);
});

test('a missing bucket is created', async () => {
  const s3 = fakeClient(s3Error('NotFound', 404));
  await ensureBucket(s3, 'assets');
  assert.deepEqual(s3.calls, [['HeadBucketCommand', 'assets'], ['CreateBucketCommand', 'assets']]);
});

test('a concurrent creation is accepted', async () => {
  const s3 = fakeClient(s3Error('NotFound', 404), s3Error('BucketAlreadyOwnedByYou', 409));
  await ensureBucket(s3, 'assets');
});

test('access errors and foreign buckets are not hidden', async () => {
  const denied = fakeClient(s3Error('Forbidden', 403));
  await assert.rejects(ensureBucket(denied, 'assets'), { name: 'Forbidden' });
  assert.equal(denied.calls.length, 1);
  const taken = fakeClient(s3Error('NotFound', 404), s3Error('BucketAlreadyExists', 409));
  await assert.rejects(ensureBucket(taken, 'assets'), { name: 'BucketAlreadyExists' });
});
