import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createApiKey } from '../../apps/server/src/api-keys.ts';
import { clientApi } from '../../apps/server/src/client-api.ts';
import { clientJobs } from '../../apps/server/src/client-jobs.ts';

const server = createRequire(new URL('../../apps/server/package.json', import.meta.url));
const { PrismaClient } = server('@prisma/client');
const Fastify = server('fastify');
const Ajv = server('ajv/dist/2020.js');
const addFormats = createRequire(import.meta.url)('ajv-formats');
const prisma = new PrismaClient();
const ajv = new Ajv({ strict: false });
addFormats(ajv);
const matchesContract = ajv.compile(JSON.parse(readFileSync(new URL('../../contracts/job-status.schema.json', import.meta.url))));
let app;
let operationId;

before(async () => {
  app = Fastify();
  await app.register(clientApi, {
    prefix: '/api', prisma,
    routes: async (scope) => { await scope.register(clientJobs, { prisma }); },
  });
  operationId = `mock.${randomUUID()}`;
  await prisma.operation.create({ data: { id: operationId, providerId: 'mock' } });
  const definition = {
    parameterSchema: {
      type: 'object', additionalProperties: false,
      properties: {
        steps: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
        prompt: { type: 'string', maxLength: 100 },
      },
    },
    inputs: [{ name: 'source', mimeTypes: ['image/png'], required: false }],
  };
  await prisma.operationVersion.create({ data: { operationId, version: '1.0.0', definition, status: 'published' } });
  await prisma.operation.update({ where: { id: operationId }, data: { defaultVersion: '1.0.0' } });
});
after(async () => {
  await app.close();
  await prisma.$disconnect();
});

async function createClient() {
  const application = await prisma.application.create({ data: { name: randomUUID() } });
  const { key, prefix, secretHash } = createApiKey();
  await prisma.apiKey.create({ data: { applicationId: application.id, prefix, secretHash } });
  const headers = { authorization: `Bearer ${key}` };
  return {
    id: application.id,
    get: (url) => app.inject({ url: `/api${url}`, headers }),
    submit: (payload, idempotencyKey) => app.inject({
      method: 'POST', url: '/api/jobs', payload,
      headers: { ...headers, 'content-type': 'application/json', ...(idempotencyKey !== undefined && { 'idempotency-key': idempotencyKey }) },
    }),
  };
}
const request = (change = {}) => ({ operationId, parameters: {}, ...change });
const count = (applicationId) => prisma.job.count({ where: { applicationId } });

test('a job is accepted without any worker, with its inputs and its event', async () => {
  const client = await createClient();
  const asset = await prisma.asset.create({
    data: {
      applicationId: client.id, objectKey: randomUUID(), name: 'a.png', contentType: 'image/png',
      sizeBytes: 1n, sha256: 'a'.repeat(64), state: 'ready',
    },
  });
  const answer = await client.submit(request({ externalId: 'scene-3', inputs: { source: asset.id } }));
  assert.equal(answer.statusCode, 202);
  const job = answer.json();
  assert.ok(matchesContract(job), ajv.errorsText(matchesContract.errors));
  assert.equal(answer.headers.location, `/api/jobs/${job.id}`);
  assert.deepEqual([job.status, job.version, job.externalId, job.attempt, job.progress], ['queued', '1.0.0', 'scene-3', 0, null]);
  const stored = await prisma.job.findUniqueOrThrow({ where: { id: job.id }, include: { inputs: true, events: true } });
  assert.deepEqual(stored.parameters, { steps: 20 });
  assert.deepEqual(stored.inputs.map((input) => input.assetId), [asset.id]);
  assert.deepEqual(stored.events.map((event) => [event.type, event.publishedAt]), [['job.queued', null]]);
  assert.deepEqual((await client.get(`/jobs/${job.id}`)).json(), job);

  const next = (await client.submit(request())).json();
  assert.equal(next.queuePosition, job.queuePosition + 1);
});

test('a replay gives the same job and another request with the key is refused', async () => {
  const client = await createClient();
  const first = await client.submit(request({ parameters: { steps: 5, prompt: 'a' } }), 'scene-1');
  // Same request, keys written in another order.
  const replay = await client.submit(`{"parameters":{"prompt":"a","steps":5},"operationId":"${operationId}"}`, 'scene-1');
  assert.deepEqual([first.statusCode, replay.statusCode], [202, 202]);
  assert.equal(replay.json().id, first.json().id);
  const conflict = await client.submit(request({ parameters: { steps: 6, prompt: 'a' } }), 'scene-1');
  assert.deepEqual([conflict.statusCode, conflict.json().code], [409, 'idempotency_conflict']);
  assert.equal(await count(client.id), 1);
  assert.equal(await prisma.outboxEvent.count({ where: { applicationId: client.id } }), 1);

  // The same key belongs to each application separately.
  const other = await createClient();
  assert.notEqual((await other.submit(request({ parameters: { steps: 5, prompt: 'a' } }), 'scene-1')).json().id, first.json().id);

  // A replay still answers once the operation is disabled, a new request does not.
  await prisma.operation.update({ where: { id: operationId }, data: { enabled: false } });
  try {
    assert.equal((await client.submit(request({ parameters: { steps: 5, prompt: 'a' } }), 'scene-1')).json().id, first.json().id);
    assert.equal((await client.submit(request(), 'scene-2')).statusCode, 422);
  } finally {
    await prisma.operation.update({ where: { id: operationId }, data: { enabled: true } });
  }
});

test('simultaneous submissions with one key create one job', async () => {
  const client = await createClient();
  const answers = await Promise.all(Array.from({ length: 8 }, () => client.submit(request(), 'burst')));
  assert.deepEqual([...new Set(answers.map((answer) => answer.statusCode))], [202]);
  assert.equal(new Set(answers.map((answer) => answer.json().id)).size, 1);
  assert.equal(await count(client.id), 1);
});

test('invalid requests create nothing', async () => {
  const client = await createClient();
  let deep = {};
  for (let level = 0; level < 40; level += 1) deep = { deep };
  const refused = [
    request({ parameters: { steps: '5' } }),
    request({ parameters: { extra: 1 } }),
    request({ workflow: {} }),
    request({ parameters: { prompt: 'a\u0000b' } }),
    request({ parameters: { prompt: '\ud800' } }),
    request({ externalId: 'a\u0000b' }),
    request({ parameters: deep }),
    request({ operationId: 'mock.unknown' }),
    request({ inputs: { source: randomUUID() } }),
  ];
  for (const body of refused) {
    const answer = await client.submit(JSON.stringify(body));
    assert.equal(answer.statusCode, 422, answer.body);
  }
  assert.equal((await client.submit('{')).statusCode, 400);
  assert.equal((await client.submit(request(), 'with space')).statusCode, 400);
  assert.equal((await client.submit(request(), 'k'.repeat(256))).statusCode, 400);
  assert.equal(await count(client.id), 0);
});

test('jobs are listed by their own application only, newest first', async () => {
  const [client, other] = [await createClient(), await createClient()];
  const ids = [];
  for (let index = 0; index < 3; index += 1) ids.unshift((await client.submit(request())).json().id);
  const foreign = (await other.submit(request())).json().id;

  const seen = [];
  let cursor = '';
  do {
    const page = (await client.get(`/jobs?limit=2${cursor}`)).json();
    seen.push(...page.items.map((job) => job.id));
    cursor = page.nextCursor && `&cursor=${page.nextCursor}`;
  } while (cursor);
  assert.deepEqual(seen, ids);
  assert.equal((await client.get('/jobs?status=completed')).json().items.length, 0);
  assert.equal((await client.get('/jobs?status=other')).statusCode, 400);
  assert.equal((await client.get(`/jobs?cursor=${foreign}`)).statusCode, 400);
  const [hidden, missing] = [await client.get(`/jobs/${foreign}`), await client.get(`/jobs/${randomUUID()}`)];
  assert.deepEqual([hidden.statusCode, missing.statusCode], [404, 404]);
  assert.equal((await app.inject({ method: 'POST', url: '/api/jobs', payload: request() })).statusCode, 401);
});
