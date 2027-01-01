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
  'R2Object',
  'R2ObjectBody',
  'R2Objects',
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

// 行き先が文字列でない import は、依存の向きの lint から見えない
const HIDDEN_IMPORTS = [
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
];
// R2 は無料の枠を超えると請求される。呼ぶのは 1 つのファイルだけにし、そこで回数の枠を取る (docs/cost.md)
const R2_MODULE = 'apps/worker/src/contexts/library/infrastructure/r2.ts';
const R2_OUTSIDE = [
  {
    selector:
      'Identifier[name="FILES"], Literal[value="FILES"], TemplateElement[value.raw="FILES"]',
    message: `R2 の binding は ${R2_MODULE} だけが使う`,
  },
  {
    selector:
      'Identifier[name=/^R2(?:Bucket|Object|Objects|ObjectBody|MultipartUpload|(?:Put|Get|List|Multipart)Options)$/]',
    message: `R2 の型は ${R2_MODULE} だけが使う`,
  },
];
const R2_INSIDE = [
  {
    selector:
      'MemberExpression[object.name="FILES"]:not([property.name=/^(?:put|get|delete|list)$/])',
    message: '回数を数えていない R2 の操作は使わない',
  },
];
// 人やエージェントが渡した URL へ行くのは 1 つのファイルだけにし、そこで行き先を確かめる (docs/stage-4.md)
const OUTSIDE_MODULE = 'apps/worker/src/contexts/library/infrastructure/outside.ts';
/** 決まった宛先 (Resend) にだけ送る。Cloudflare で送るときは binding を使い、`fetch` は使わない */
const MAIL_MODULE = 'apps/worker/src/contexts/identity/infrastructure/mailer.ts';
/** 決まったホスト (通知のサービス) にだけ送る。行き先は、送る直前にも確かめる (docs/stage-7.md) */
const PUSH_MODULE = 'apps/worker/src/contexts/reminder/infrastructure/push-sender.ts';
/** 通知を受けた Service Worker が文を作るところと、そこで使う行の部品。端末の DB を読むだけにする (docs/stage-8.md) */
const READ_ONLY_MODULES = [
  `apps/web/src/app/push/**/${SOURCE}`,
  'apps/web/src/contexts/identity/infrastructure/device-rows.ts',
  'apps/web/src/contexts/library/infrastructure/library-rows.ts',
];
const READ_ONLY = [
  {
    selector:
      'Literal[value=/^(?:readwrite|versionchange)/], TemplateElement[value.raw=/readwrite|versionchange/]',
    message: 'ここでは端末の DB に書かない',
  },
  {
    selector:
      'MemberExpression[property.name=/^(?:put|add|clear|delete|createObjectStore|deleteObjectStore|createIndex|deleteDatabase|update)$/]',
    message: 'ここでは端末の DB に書かない',
  },
  {
    selector: 'CallExpression[callee.property.name="open"][arguments.length>1]',
    message: '端末の DB の版を決めない。上げると、画面が開けなくなる',
  },
];

/** 性質で確かめるテスト。種を固定する設定 (vitest.config.ts) は、この名前のファイルだけに効く */
const PROPERTY_TESTS = '**/*-property.test.ts';
const PROPERTY_SUPPORT = '**/*-property-support.ts';
// `fc.assert` は Promise を返す。待たないと、落ちるはずのテストが通る。`void` を付けた形は、型の規則では止まらない
const UNAWAITED_PROPERTIES = [
  {
    selector:
      ':not(AwaitExpression) > CallExpression[callee.object.name="fc"][callee.property.name="assert"]',
    message: 'fc.assert は、その場で await する (待たないと、落ちるはずのテストが通る)',
  },
  {
    selector:
      ':matches(MemberExpression[object.name="fc"][property.name="check"], MemberExpression[object.name="fc"][computed=true], VariableDeclarator[init.name="fc"])',
    message:
      'await fc.assert(…) の形で使う (fc.check は落ちても投げず、別の書き方では付け忘れを見つけられない)',
  },
  {
    selector:
      'ImportDeclaration[source.value="fast-check"] > :matches(ImportSpecifier, ImportDefaultSpecifier, ImportNamespaceSpecifier[local.name!="fc"])',
    message: "import * as fc from 'fast-check' と書く (await の付け忘れを見つけるため)",
  },
];

/** 決まった 1 つの URL (欧州中央銀行の参照レート) だけを読む (docs/assets.md) */
const RATES_MODULE = 'apps/worker/src/contexts/rates/infrastructure/ecb.ts';

export default defineConfig(
  globalIgnores([
    'apps/*/dist/',
    'apps/*/.wrangler/',
    '.worktrees/',
    '.stryker-tmp/',
    'reports/',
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
      'no-restricted-syntax': ['error', ...HIDDEN_IMPORTS],
    },
  },
  {
    files: [`apps/worker/src/**/${SOURCE}`],
    ignores: [R2_MODULE],
    rules: { 'no-restricted-syntax': ['error', ...HIDDEN_IMPORTS, ...R2_OUTSIDE] },
  },
  {
    files: [R2_MODULE],
    rules: { 'no-restricted-syntax': ['error', ...HIDDEN_IMPORTS, ...R2_INSIDE] },
  },
  {
    files: [`apps/worker/src/**/${SOURCE}`],
    ignores: [OUTSIDE_MODULE, MAIL_MODULE, PUSH_MODULE, RATES_MODULE],
    rules: {
      'no-restricted-globals': ['error', 'fetch', 'WebSocket', 'globalThis', 'self'],
      'no-restricted-imports': ['error', 'cloudflare:sockets'],
    },
  },
  {
    files: READ_ONLY_MODULES,
    rules: {
      'no-restricted-syntax': ['error', ...HIDDEN_IMPORTS, ...READ_ONLY],
      'no-restricted-globals': [
        'error',
        ...['localStorage', 'sessionStorage', 'caches', 'cookieStore', 'BroadcastChannel'],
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
  {
    files: [PROPERTY_TESTS, PROPERTY_SUPPORT],
    rules: { 'no-restricted-syntax': ['error', ...HIDDEN_IMPORTS, ...UNAWAITED_PROPERTIES] },
  },
  {
    files: ['**/*.test.{ts,tsx}'],
    ignores: ['{tools,packages,apps/web}/' + PROPERTY_TESTS],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          name: 'fast-check',
          message: `fast-check は ${PROPERTY_TESTS} だけで使う (ほかでは種が固定されず、CI がたまに落ちる)`,
        },
      ],
    },
  },
);
