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
  'D1PreparedStatement',
  'D1Result',
  'Cloudflare',
  'Cloudflare.Env',
  'IDBDatabase',
  'IDBFactory',
  'cookieStore',
  'BroadcastChannel',
  'Worker',
  'SharedWorker',
  'postMessage',
  'addEventListener',
  'parent',
  'top',
  'eval',
  'Function',
];
const SOURCE = '*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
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
    'apps/*/dist/',
    'apps/*/.wrangler/',
    '.worktrees/',
    'playwright-report/',
    'test-results/',
    '**/worker-configuration.d.ts',
  ]),
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  { plugins: { '@typescript-eslint': tseslint.plugin } },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: [`{apps,packages}/*/src/**/${SOURCE}`],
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
            ':not(MemberExpression) > MetaProperty, MemberExpression[object.type="MetaProperty"]:not([computed=false][property.name="env"])',
          message:
            'import.meta は import.meta.env だけを使う (glob や url を通すと、依存の向きが見えないため)',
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
    files: [`packages/domain/src/**/${SOURCE}`],
    rules: restrictGlobals([...OUTSIDE_WORLD, ...CRYPTO]),
  },
  {
    files: [`packages/crypto/src/**/${SOURCE}`, `apps/*/src/contexts/*/application/**/${SOURCE}`],
    rules: restrictGlobals(OUTSIDE_WORLD),
  },
);
