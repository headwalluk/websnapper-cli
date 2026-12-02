import javascript from '@eslint/js';
import typescript from 'typescript-eslint';
import house from './tools/eslint-plugin-house/index.js';

const HTTP_MODULES_MESSAGE = 'Only src/http/ makes HTTP requests. Call src/http/request.ts.';

export default typescript.config(
  { ignores: ['dist/', 'node_modules/', 'coverage/'] },
  javascript.configs.recommended,
  ...typescript.configs.recommended,
  {
    plugins: { house },
    rules: {
      'id-length': ['error', { min: 2, properties: 'never' }],
      'no-empty': ['error', { allowEmptyCatch: false }],
      'house/no-swallowed-catch': 'error',
      'house/no-return-in-loop': 'error',
      'house/no-foreach-return': 'error',
      'no-restricted-properties': ['error', {
        object: 'process',
        property: 'env',
        message: 'Read settings from the config object. Only src/config/env.ts reads process.env.',
      }],
      'no-restricted-globals': ['error', { name: 'fetch', message: HTTP_MODULES_MESSAGE }],
      'no-restricted-imports': ['error', {
        paths: [
          { name: 'node:http', message: HTTP_MODULES_MESSAGE },
          { name: 'node:https', message: HTTP_MODULES_MESSAGE },
        ],
      }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^unused' }],
    },
  },
  {
    files: ['src/config/env.ts'],
    rules: { 'no-restricted-properties': 'off' },
  },
  {
    // The HTTP layer, and the fake websnapper servers in tests.
    files: ['src/http/**', 'tests/**'],
    rules: { 'no-restricted-imports': 'off' },
  },
);
