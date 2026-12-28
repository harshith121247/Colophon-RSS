// ESLint flat config. Besides code quality, it enforces the architecture rules in
// CLAUDE.md §4–§6; tooling/src/lint-rules.test.ts proves each rule fires.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';
import importX from 'eslint-plugin-import-x';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/** Low-level packages that must not depend on persistence or domain logic. */
const LOW_LEVEL_PACKAGES = ['fetcher', 'feed-normalizer', 'content', 'query-lang', 'rate-limit'];
const APP_PACKAGES = ['@colophon/api', '@colophon/web', '@colophon/worker', '@colophon/scheduler'];

const OUTBOUND_HTTP_MESSAGE =
  'All outbound HTTP must go through @colophon/fetcher (SSRF guard, limits). See CLAUDE.md §5.';

/** Outbound-HTTP bans: clients only. Creating servers with node:http stays allowed. */
const outboundHttpPaths = [
  ...['undici', 'node-fetch', 'axios', 'got', 'https', 'node:https'].map((name) => ({
    name,
    message: OUTBOUND_HTTP_MESSAGE,
  })),
  ...['http', 'node:http'].map((name) => ({
    name,
    importNames: ['request', 'get', 'Agent'],
    message: OUTBOUND_HTTP_MESSAGE,
  })),
];

const forbid = (names, message) => names.map((name) => ({ name, message }));
const appImports = forbid(APP_PACKAGES, 'Packages must never import from apps (CLAUDE.md §4).');
const lowLevelImports = forbid(
  ['@colophon/db', '@colophon/core'],
  'Low-level packages must not import @colophon/db or @colophon/core (CLAUDE.md §4).',
);
// Test helpers, including the fetcher's loopback-allowing address policy, never reach
// production code.
const testingImports = forbid(
  ['@colophon/testing', '@colophon/fetcher/testing', '@colophon/db/testing'],
  'Test helpers are for tests only.',
);

/** Builds a no-restricted-imports rule; later config blocks replace earlier ones per file. */
const restrictImports = (...groups) => ['error', { paths: groups.flat() }];

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/coverage/**',
      '**/.turbo/**',
      '**/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { 'import-x': importX },
    rules: {
      'import-x/no-cycle': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: false }],
      'no-restricted-globals': ['error', { name: 'fetch', message: OUTBOUND_HTTP_MESSAGE }],
      'no-restricted-imports': restrictImports(outboundHttpPaths, testingImports),
    },
  },

  // --- Dependency direction (CLAUDE.md §4) ---
  {
    files: ['packages/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': restrictImports(outboundHttpPaths, testingImports, appImports),
    },
  },
  {
    files: LOW_LEVEL_PACKAGES.map((p) => `packages/${p}/**/*.{ts,tsx}`),
    rules: {
      'no-restricted-imports': restrictImports(
        outboundHttpPaths,
        testingImports,
        appImports,
        lowLevelImports,
      ),
    },
  },

  // --- Places allowed to make outbound HTTP calls ---
  // fetcher implements the guarded client; testing hosts the fixture server; the web app's
  // browser code calls only our own API (its server-side code is re-reviewed in Phase 8).
  // Each block restates the import rules it keeps, because a later block replaces
  // `no-restricted-imports` entirely for matching files.
  {
    files: ['packages/fetcher/**/*.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-imports': restrictImports(testingImports, appImports, lowLevelImports),
    },
  },
  {
    files: ['packages/testing/**/*.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-imports': restrictImports(appImports),
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-imports': restrictImports(testingImports),
    },
  },

  // The service worker runs in the reader's browser and only ever asks our own site.
  {
    files: ['apps/web/public/sw.js'],
    languageOptions: { globals: { self: 'readonly', caches: 'readonly' } },
    rules: { 'no-restricted-globals': 'off' },
  },

  // --- Time must be injected in domain logic (CLAUDE.md §6) ---
  {
    files: ['packages/core/src/**/*.ts'],
    ignores: ['**/*.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'Inject a Clock instead of calling new Date() in domain logic.',
        },
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'Inject a Clock instead of calling Date.now() in domain logic.',
        },
        {
          selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
          message: 'Inject a Random instead of calling Math.random() in domain logic.',
        },
      ],
    },
  },

  // --- Tests and test-support code (e.g. packages/db/src/testing) ---
  {
    files: [
      '**/*.test.ts',
      '**/*.test.tsx',
      'packages/*/src/testing/**/*.ts',
      'apps/*/src/testing/**/*.ts',
    ],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-imports': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },

  // --- Plain JavaScript files (configs, build scripts) are not type-checked ---
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
  },

  prettier,
);
