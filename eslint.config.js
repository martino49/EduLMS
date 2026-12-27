const js = require('@eslint/js');
const globals = require('globals');

// Pragmatic ESLint flat config for this CommonJS Node/Express codebase.
// Errors = real bugs (undefined vars, etc.); unused vars are warnings so the
// gate is meaningful without a big-bang cleanup of pre-existing code.
module.exports = [
  {
    ignores: ['node_modules/', 'public/', 'views/', 'coverage/', 'storage/', 'dist/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      'no-unused-vars': 'warn',
      // New ESLint 10 rule (attach `cause` when re-throwing); the codebase
      // predates it. Tracked as a future improvement, not a gate blocker.
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['tests/**/*.test.js'],
    languageOptions: {
      globals: {
        describe: 'readonly',
        it: 'readonly',
        expect: 'readonly',
        test: 'readonly',
        jest: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
        beforeAll: 'readonly',
        afterAll: 'readonly',
      },
    },
  },
];