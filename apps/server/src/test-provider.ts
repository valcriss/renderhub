// The provider "mock" only exists for tests: a server refuses it unless told otherwise.
import type { FieldError } from './operation-contract.js';

export const TEST_PROVIDER = 'mock';

export function testProviderErrors(manifest: { providerId?: unknown; adapter?: unknown }): FieldError[] {
  if (process.env.ALLOW_TEST_PROVIDER === 'true') return [];
  return (['providerId', 'adapter'] as const)
    .filter((field) => manifest[field] === TEST_PROVIDER)
    .map((field) => ({ path: `/${field}`, message: 'the test provider is not allowed on this server' }));
}
