import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['tests/**/*.mjs', 'prototypes/**/*.mjs', 'scripts/**/*.mjs', 'apps/agent/src/render/*.mjs'],
    languageOptions: { globals: { URL: 'readonly', process: 'readonly', Buffer: 'readonly', fetch: 'readonly', console: 'readonly' } },
  },
];
