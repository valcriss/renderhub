/* global setTimeout, URLSearchParams, window */
// The console in a real browser, and an assistant connected through OAuth and MCP, against
// the stack built by test-compose-e2e.mjs. Uses the Chrome already installed: no download.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';

const CALLBACK = 'https://client.example.invalid/callback';
// A one pixel PNG: the browser must be able to draw the result.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const sha256 = (content) => createHash('sha256').update(content).digest('hex');

export async function consoleScenario({ base, password, asAdmin, client, send, asWorker, sync }) {
  /** The simulated worker takes the next job and publishes one image. */
  async function compute(jobId, operations) {
    await sync(operations);
    const claim = (await asWorker('/claim')).body;
    assert.equal(claim.jobId, jobId);
    const proof = { leaseToken: claim.leaseToken };
    const attempt = `/attempts/${claim.attemptId}`;
    await asWorker(`${attempt}/renew`, { ...proof, phase: 'running', progress: 50 });
    const upload = (await asWorker(`${attempt}/uploads`,
      { ...proof, outputName: 'image', name: 'result.png', contentType: 'image/png', sizeBytes: PNG.length, sha256: sha256(PNG) })).body;
    for (const part of upload.parts) {
      assert.ok((await fetch(part.url, { method: 'PUT', headers: part.headers, body: PNG })).ok);
    }
    await asWorker(`${attempt}/uploads/${upload.uploadId}/complete`, proof);
    await asWorker(`${attempt}/complete`, proof);
  }
  const getJob = async (id) => (await send('GET', `/api/v1/jobs/${id}`, { headers: client })).body;
  const newJob = async () => (await send('POST', '/api/v1/jobs', {
    body: { operationId: 'mock.echo', parameters: { text: 'fictional' } }, headers: { ...client, 'idempotency-key': randomUUID() },
  })).body;
  const until = async (label, check) => {
    for (let tries = 0; tries < 60; tries += 1) {
      const found = await check();
      if (found) return found;
      await new Promise((done) => setTimeout(done, 500));
    }
    throw new Error(`timeout: ${label}`);
  };

  await asAdmin('POST', '/operations', {
    id: 'mock.echo', providerId: 'mock', version: '1.0.0', displayName: 'Fictional echo', status: 'draft',
    parameterSchema: {
      type: 'object', additionalProperties: false, required: ['text'],
      properties: { text: { type: 'string', minLength: 1, maxLength: 200 } },
    },
    inputs: [{ name: 'source', mimeTypes: ['image/png'], required: false }],
    outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
    dependencies: [], requirements: { gpuRequired: false }, timeoutSeconds: 60,
  });
  await asAdmin('POST', '/operations/mock.echo/versions/1.0.0/publish');
  await asAdmin('PATCH', '/operations/mock.echo', { defaultVersion: '1.0.0' });
  const worker = { operations: ['mock.render@1.0.0', 'mock.echo@1.0.0'] };
  await sync(worker.operations);

  // A name written like markup, to see that the console shows it and runs nothing.
  const hostile = '<img src=x onerror="window.pwned=1">';
  await asAdmin('POST', '/applications', { name: hostile });

  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await (await browser.newContext({ locale: 'fr-FR' })).newPage();
    page.setDefaultTimeout(20_000);
    const faults = [];
    page.on('pageerror', (error) => faults.push(error.message));
    page.on('console', (message) => { if (/Content Security Policy/.test(message.text())) faults.push(message.text()); });
    const button = (name) => page.getByRole('button', { name, exact: true });
    const screen = async (path, title) => {
      await page.goto(`${base}/#/${path}`);
      await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
    };
    // The lists of the design system are not native: open, then press the option.
    const list = (label) => page.getByRole('combobox', { name: label, exact: true });
    const choose = async (label, option) => {
      await page.getByRole('button', { name: `Ouvrir la liste : ${label}` }).click();
      await page.getByRole('option', { name: option, exact: true }).click();
    };
    const confirmed = async (label) => {
      await button(label).first().click();
      await button('Confirmer').click();
    };

    console.log('  console: sign in');
    await page.goto(base);
    await page.getByLabel('Email').waitFor();
    await page.getByLabel('Email').fill('admin@example.invalid');
    await page.getByLabel('Mot de passe').fill('not the password of anyone');
    await button('Se connecter').click();
    await page.getByRole('alert').getByText('Email ou mot de passe incorrect.').waitFor();
    await page.getByLabel('Mot de passe').fill(password);
    await button('Se connecter').click();
    await page.getByRole('heading', { level: 1, name: 'Tableau de bord' }).waitFor();

    console.log('  console: every screen opens');
    for (const [path, title] of [
      ['queue', 'File d’attente'], ['history', 'Historique'], ['workers', 'Workers'], ['releases', 'Versions de l’agent'],
      ['catalog', 'Catalogue'], ['operations', 'Opérations'], ['playground', 'Playground'], ['assets', 'Assets'],
      ['voices', 'Voix'], ['applications', 'Applications'], ['logs', 'Journaux'],
    ]) {
      await screen(path, title);
      await page.getByText('Mis à jour à').first().waitFor();
      assert.ok((await page.locator('.shell-title p').innerText()).length > 20, `${title} says what it is for`);
    }
    await screen('', 'Tableau de bord');
    await page.getByText('Mis à jour à').first().waitFor();
    // Help of a technical notion: it opens on focus, without breaking the security policy.
    await page.getByRole('button', { name: 'Aide : Stockage', exact: true }).focus();
    await page.getByRole('tooltip').getByText('les fichiers importés ou produits').waitFor();

    console.log('  console: a record is created and renamed in a dialog');
    await screen('applications', 'Applications');
    await button('Nouvelle application').click();
    await page.getByRole('dialog').getByRole('textbox').fill('fictional studio');
    await button('Créer').click();
    await page.getByRole('heading', { name: 'fictional studio', exact: true }).waitFor();
    await button('Renommer').click();
    await page.getByRole('dialog').getByRole('textbox').fill('fictional workshop');
    await page.getByRole('dialog').getByRole('button', { name: 'Enregistrer', exact: true }).click();
    await page.getByRole('heading', { name: 'fictional workshop', exact: true }).waitFor();

    console.log('  console: the settings of a worker are saved, a manifest is edited');
    await screen('workers', 'Workers');
    await page.getByRole('link', { name: 'simulated', exact: true }).click();
    await page.getByRole('spinbutton', { name: 'RAM maximale (%)', exact: true }).fill('90');
    await confirmed('Enregistrer la politique');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    await until('policy saved', async () => (await page.getByRole('spinbutton', { name: 'RAM maximale (%)', exact: true }).inputValue()) === '90');
    await screen('operations', 'Opérations');
    await button('Manifeste').first().click();
    await page.getByRole('dialog').getByRole('textbox').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Annuler', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 800 });
    await screen('queue', 'File d’attente');
    await button('Ouvrir le menu').click();
    await page.getByRole('link', { name: 'Historique', exact: true }).click();
    await page.getByRole('heading', { level: 1, name: 'Historique' }).waitFor();
    await page.getByRole('navigation', { name: 'RenderHub' }).waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1280, height: 720 });

    console.log('  console: playground, from the form to the preview');
    await screen('playground', 'Playground');
    await choose('Opération', 'Fictional echo (mock.echo)');
    await page.locator('input[type=file]').setInputFiles({ name: 'source.png', mimeType: 'image/png', buffer: PNG });
    await until('uploaded', async () => (await list('Fichier pour source').inputValue()).includes('source.png'));
    await page.getByRole('textbox', { name: /\(text\)/ }).fill('fictional');
    const submitted = page.waitForResponse((answer) => answer.url().endsWith('/playground/jobs') && answer.request().method() === 'POST');
    await button('Soumettre dans la file').click();
    const played = (await (await submitted).json()).id;
    await compute(played);
    await page.getByText('Terminé').first().waitFor();
    await until('preview drawn', () => page.getByRole('img', { name: 'Résultat image' }).evaluate((image) => image.naturalWidth > 0));

    console.log('  console: a draft is tried, refused while no computer can take it');
    await asAdmin('POST', '/operations', {
      id: 'mock.echo', providerId: 'mock', version: '2.0.0', displayName: 'Fictional draft', status: 'draft',
      parameterSchema: { type: 'object', additionalProperties: false, properties: {} },
      inputs: [], outputs: [{ name: 'image', mimeTypes: ['image/png'], required: true }],
      dependencies: [], requirements: { gpuRequired: false }, timeoutSeconds: 60,
    });
    await page.reload();
    await choose('Opération', 'Fictional echo (mock.echo)');
    // The published version stays the one shown: a draft is chosen on purpose.
    await until('the published version is shown', async () => (await list('Version').inputValue()) === '1.0.0 (par défaut)');
    await choose('Version', '2.0.0 (brouillon)');
    await page.getByText('Essai d’un brouillon').waitFor();
    await button('Essayer le brouillon').click();
    await page.getByRole('alert').getByText('Essai refusé').waitFor();
    const announced = ['mock.render@1.0.0', 'mock.echo@1.0.0', 'mock.echo@2.0.0'];
    await sync(announced);
    const trial = page.waitForResponse((answer) => answer.url().endsWith('/playground/jobs') && answer.status() === 202);
    await button('Essayer le brouillon').click();
    const tried = (await (await trial).json()).id;
    assert.equal((await send('GET', '/api/v1/operations/mock.echo?version=2.0.0', { headers: client, expect: [404] })).status, 404);
    await compute(tried, announced);
    await until('the trial is shown done', async () => (await page.getByRole('heading', { name: `Job` }).locator('..').innerText()).includes('Terminé'));

    console.log('  console: a paused queue gives nothing');
    await screen('queue', 'File d’attente');
    await confirmed('Mettre en pause');
    await page.getByText('File en pause', { exact: true }).waitFor();
    const waiting = await newJob();
    await sync();
    assert.equal((await asWorker('/claim', undefined, [200, 204])).status, 204);
    await confirmed('Reprendre la file');
    await page.getByText('File active', { exact: true }).waitFor();

    console.log('  console: a failure, retried then cancelled, then run again');
    await sync();
    const claim = (await asWorker('/claim')).body;
    assert.equal(claim.jobId, waiting.id);
    await asWorker(`/attempts/${claim.attemptId}/fail`,
      { leaseToken: claim.leaseToken, code: 'PROVIDER_CRASH', message: 'C:\\fictional\\path', retryable: true });
    assert.equal((await getJob(waiting.id)).status, 'retrying');
    assert.doesNotMatch(JSON.stringify(await getJob(waiting.id)), /fictional\\\\path/);
    await screen(`history/${waiting.id}`, 'Historique');
    await page.getByText('PROVIDER_CRASH').first().waitFor();
    await confirmed('Annuler le job');
    await until('cancelled', async () => (await getJob(waiting.id)).status === 'cancelled');
    await confirmed('Relancer');
    const retried = await until('a new job', async () => (await send('GET', '/api/v1/jobs?status=queued', { headers: client })).body.items[0]);
    await compute(retried.id);

    console.log('  assistant: registration, consent in the console, tools');
    const registered = (await send('POST', '/oauth/register', {
      body: { client_name: hostile, redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' },
    })).body;
    const verifier = randomBytes(32).toString('base64url');
    const authorization = (state) => `${base}/oauth/authorize?${new URLSearchParams({
      client_id: registered.client_id, redirect_uri: CALLBACK, response_type: 'code', state, resource: `${base}/mcp`,
      scope: 'renderhub.production', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })}`;
    const consent = async (state) => {
      await page.goto(authorization(state));
      await page.getByText('Nom annoncé par le client').waitFor();
    };
    // The return to the client is a redirect towards a name that does not exist: only the request is read.
    const returned = async (label) => {
      const [request] = await Promise.all([
        page.waitForRequest((sent) => sent.url().startsWith(`${CALLBACK}?`)), button(label).click(),
      ]);
      return new URL(request.url()).searchParams;
    };
    await consent('refused');
    assert.equal((await returned('Refuser')).get('error'), 'access_denied');

    await consent('allowed');
    assert.ok((await page.locator('dd').allInnerTexts()).includes(hostile), 'the announced name is shown as text');
    await choose('Application', hostile);
    const granted = await returned('Autoriser');
    const token = async (form, status) => {
      const answer = await fetch(`${base}/oauth/token`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: registered.client_id, ...form }),
      });
      assert.equal(answer.status, status, `token: ${answer.status}`);
      return answer.json();
    };
    const tokens = await token({
      grant_type: 'authorization_code', code: granted.get('code'), code_verifier: verifier,
      redirect_uri: CALLBACK, resource: `${base}/mcp`,
    }, 200);

    const rpc = async (name, args, status = 200) => {
      const answer = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      assert.equal(answer.status, status, `${name}: ${answer.status}`);
      if (status !== 200) return null;
      return JSON.parse((await answer.json()).result.content[0].text);
    };
    const asked = await rpc('submit_job', { operationId: 'mock.echo', parameters: { text: 'from an assistant' }, idempotencyKey: randomUUID() });
    await compute(asked.id);
    const done = await rpc('get_job', { jobId: asked.id });
    assert.equal(done.status, 'completed');
    const asset = await rpc('get_asset', { assetId: done.outputs[0].assetId });
    assert.equal(sha256(Buffer.from(await (await fetch(asset.download.url)).arrayBuffer())), sha256(PNG));
    assert.equal((await rpc('get_job', { jobId: played })).code, 'not_found');
    // A token of the assistant opens neither the client API nor the administration.
    for (const path of ['/api/v1/jobs', '/api/v1/admin/applications']) {
      await send('GET', path, { headers: { authorization: `Bearer ${tokens.access_token}` }, expect: [401] });
    }

    console.log('  console: the access is revoked');
    await screen('applications', 'Applications');
    await page.getByRole('link', { name: hostile, exact: true }).click();
    await confirmed('Révoquer');
    await page.getByText('Révoqué le').waitFor();
    await rpc('list_jobs', {}, 401);
    await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }, 400);

    assert.equal(await page.evaluate(() => window.pwned), undefined, 'a name must never run');
    await page.getByRole('button', { name: /^Compte/ }).click();
    await page.getByRole('menuitem', { name: 'Se déconnecter' }).click();
    await button('Se connecter').waitFor();
    assert.deepEqual(faults, []);
  } finally {
    await browser.close();
  }
}
