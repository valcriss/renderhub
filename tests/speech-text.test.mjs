import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeFrench, segment } from '../apps/server/src/speech-text.ts';
import { checkSpeech } from '../apps/server/src/operation-contract.ts';

test('amounts, signs, percentages and dates are written as they are said', () => {
  for (const [written, said] of [
    ['2\u202f850 euros', '2850 euros'], ['1\u00a0250\u00a0000 €', '1250000 euros'], ['2 850 €', '2850 euros'],
    ['12,50 €', '12 euros 50'], ['12,05 €', '12 euros et 5 centimes'], ['0,50 €', '50 centimes'], ['1 €', '1 euro'], ['150€', '150 euros'],
    ['-75 €', 'moins 75 euros'], ['solde : −3 %', 'solde : moins 3 pour cent'], ['près de 8 %.', 'près de 8 pour cent.'],
    ['le 15/03/2026', 'le 15 mars 2026'], ['le 01/04/2026', 'le 1er avril 2026'],
  ]) assert.equal(normalizeFrench(written), said, written);
});

test('what is not an amount or a real date is left alone', () => {
  for (const text of ['en 2020-2021', 'la page 10 - 20', 'le 31/02/2026', 'version 3.14', 'Vous gagnez, 850 fois.', 'le 12 mars 2026']) {
    assert.equal(normalizeFrench(text), text);
  }
});

test('a long text is cut between sentences without losing a word', () => {
  const text = Array.from({ length: 30 }, (_, index) => `Voici la phrase numéro ${index}, assez courte.`).join(' ');
  const segments = segment(text);
  assert.ok(segments.length > 1 && segments.every((part) => part.length <= 300 && part.endsWith('.')));
  assert.equal(segments.join(' '), text);
  const endless = `${'mot '.repeat(200)}fin`;
  assert.ok(segment(endless).every((part) => part.length <= 300));
  assert.equal(segment(endless).join(' '), endless);
  assert.deepEqual(segment('  \n '), []);
});

for (const providerId of ['qwen3tts', 'chatterbox']) test(`${providerId} gets its recording from the profile only`, () => {
  const definition = {
    providerId, inputs: [], outputs: [{ name: 'audio', mimeTypes: ['audio/wav'], required: true }],
    parameterSchema: { properties: { text: { type: 'string' }, voiceProfileId: { type: 'string' } }, required: ['text', 'voiceProfileId'] },
  };
  assert.deepEqual(checkSpeech(definition), []);
  const wrong = { ...definition, inputs: [{ name: 'reference' }], parameterSchema: { properties: {} } };
  assert.equal(checkSpeech(wrong).length, 3);
});
