import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

// import の lint (.dependency-cruiser.mjs) から見えない、グローバルを通した外とのやりとり。
// packages/domain は暗号も知らない。packages/crypto は WebCrypto だけを使える。
const OUTSIDE_WORLD = [
  'globalThis',
  'self',
  'window',
  'document',
  'navigator',
  'location',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'indexedDB',
  'localStorage',
  'sessionStorage',
  'caches',
  'process',
  'D1Database',
  'R2Bucket',
  'KVNamespace',
  'Env',
];
const CRYPTO = ['crypto', 'Crypto', 'CryptoKey', 'SubtleCrypto'];
const restrictGlobals = (names) => ({
  '@typescript-eslint/no-restricted-types': [
    'error',
    { types: Object.fromEntries(names.map((name) => [name, true])) },
  ],
  'no-restricted-globals': ['error', ...names],
});

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/.wrangler/',
    '.worktrees/',
    'playwright-report/',
    'test-results/',
    '**/worker-configuration.d.ts',
  ]),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['{apps,packages}/**/*.{ts,tsx}'],
    rules: {
      'no-console': 'error',
      // 行き先が文字列でない import は、依存の向きの lint から見えない
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression[source.type!="Literal"]',
          message: 'import() の行き先は文字列で書く (依存の向きを確かめるため)',
        },
        {
          selector:
            'MemberExpression[object.type="MetaProperty"][property.name=/^glob/], MemberExpression[object.type="MetaProperty"][computed=true]',
          message: 'import.meta.glob は使わない (依存の向きを確かめるため)',
        },
        {
          selector: 'TSImportEqualsDeclaration',
          message: 'import = ではなく import を使う',
        },
      ],
    },
  },
  {
    files: ['apps/web/**/*.tsx'],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: ['packages/domain/src/**/*.ts'],
    rules: restrictGlobals([...OUTSIDE_WORLD, ...CRYPTO]),
  },
  {
    files: ['packages/crypto/src/**/*.ts', 'apps/*/src/contexts/*/application/**/*.ts'],
    rules: restrictGlobals(OUTSIDE_WORLD),
  },
);
