// docs/architecture.md の「依存の向き」を確かめる。
// 許すものを並べ、ほかをすべて断る形にしてある。違反の見本は tools/boundaries/ のテスト。

const LAYERS = 'application|infrastructure|ui|http';
const CONTEXT = '^(apps/[^/]+/src/contexts)/([^/]+)';
const SAME_CONTEXT = '$1/$2';
const CONTEXT_INDEX = '^apps/[^/]+/src/contexts/[^/]+/index\\.tsx?$';
const TEST = '\\.test\\.tsx?$';
// `*-property-support.ts` は、性質で確かめるテストだけが使う道具 (fast-check を使う)
const PROPERTY_SUPPORT = '-property-support\\.ts$';
const TEST_SUPPORT = '^apps/[^/]+/test/support/';
/** どのコンテキストの言葉も知らない、D1 の文の部品 */
const SHARED = '^apps/worker/src/shared/';
/** どのコンテキストの言葉も知らない、画面の部品 */
const SHARED_PARTS = '^apps/web/src/shared/';
const DOMAIN = '^packages/domain/src/';
const CRYPTO = '^packages/crypto/src/';
const CONTRACT = '^packages/contract/src/';
const PUSH = '^apps/web/src/app/push/';
/** 端末の DB の行の形と、読むだけの部品 */
const PUSH_ROWS = [
  '^apps/web/src/contexts/identity/infrastructure/device-rows\\.ts$',
  '^apps/web/src/contexts/library/infrastructure/library-rows\\.ts$',
];

/** 層から層への向きを断る規則 */
const layerRule = (name, comment, from, forbidden) => ({
  name,
  comment,
  severity: 'error',
  from: { path: `${CONTEXT}/(?:${from})/` },
  to: { path: `^apps/[^/]+/src/contexts/[^/]+/(?:${forbidden})/` },
});

export default {
  forbidden: [
    {
      name: 'domain-imports-nothing',
      comment: '1. packages/domain は何も import しない',
      severity: 'error',
      from: { path: DOMAIN, pathNot: [TEST, PROPERTY_SUPPORT] },
      to: { pathNot: DOMAIN },
    },
    {
      name: 'crypto-imports-nothing',
      comment: '2. packages/crypto は Web 標準の WebCrypto だけを使う',
      severity: 'error',
      from: { path: CRYPTO, pathNot: TEST },
      to: { pathNot: CRYPTO },
    },
    {
      name: 'application-uses-ports',
      comment:
        '3. application が使えるのは、自分の application・ほかのコンテキストの index.ts・domain・crypto だけ',
      severity: 'error',
      from: { path: `${CONTEXT}/application/`, pathNot: TEST },
      to: { pathNot: [`^${SAME_CONTEXT}/application/`, CONTEXT_INDEX, DOMAIN, CRYPTO] },
    },
    layerRule(
      'only-app-wires-infrastructure',
      '4. 実装をポートにつなぐのは app/ だけ。ui と http から infrastructure を使わない',
      'ui|http',
      'infrastructure',
    ),
    layerRule(
      'infrastructure-below-ui',
      '4. infrastructure は ui と http を知らない',
      'infrastructure',
      'ui|http',
    ),
    {
      name: 'contexts-do-not-know-app',
      comment: '4. 組み立てる側 (app/) を、コンテキストから使わない',
      severity: 'error',
      from: { path: CONTEXT },
      to: { path: '^apps/[^/]+/src/app/' },
    },
    {
      name: 'context-index-exposes-application-only',
      comment: '5. index.ts から出せるのは application と domain だけ。実装を外に漏らさない',
      severity: 'error',
      from: { path: `${CONTEXT}/index\\.tsx?$` },
      to: { pathNot: [`^${SAME_CONTEXT}/application/`, DOMAIN] },
    },
    {
      name: 'other-context-through-index',
      comment: '5. ほかのコンテキストは index.ts を通して使う',
      severity: 'error',
      from: { path: CONTEXT },
      to: {
        path: '^apps/[^/]+/src/contexts/',
        pathNot: [`^${SAME_CONTEXT}/`, CONTEXT_INDEX],
      },
    },
    {
      name: 'package-context-through-index',
      comment: '5. domain と contract の中でも、ほかのまとまりは index.ts を通して使う',
      severity: 'error',
      from: { path: '^packages/(domain|contract)/src/([^/]+)/' },
      to: {
        path: '^packages/(?:domain|contract)/src/[^/]+/',
        pathNot: ['^packages/$1/src/$2/', '^packages/[^/]+/src/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'packages-through-index',
      comment: '5. packages の中のファイルを、外から直接使わない',
      severity: 'error',
      from: { pathNot: '^packages/' },
      to: {
        path: '^packages/',
        pathNot: ['^packages/[^/]+/src/index\\.ts$', '^packages/[^/]+/src/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'contract-stays-a-shape',
      comment: 'packages/contract は API の形だけを持つ',
      severity: 'error',
      from: { path: CONTRACT, pathNot: TEST },
      to: { pathNot: [CONTRACT, DOMAIN, '(?:^|/)node_modules/zod/'] },
    },
    {
      name: 'apps-do-not-know-each-other',
      comment: '6. apps/web と apps/worker は互いを import しない',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'packages-do-not-know-apps',
      comment: '6. packages から apps を使わない',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'pdfjs-in-room-only',
      comment: 'PDF.js は、鍵のない部屋の中だけで動かす (docs/file-security.md)',
      severity: 'error',
      from: { pathNot: '^apps/web/src/app/pdf/room/' },
      to: { path: '(?:^|/)node_modules/pdfjs-dist/' },
    },
    {
      name: 'push-reads-only',
      comment:
        '通知の文を作るところ (app/push/) は、読むだけの部品と、計算と、開く所だけを使う (docs/stage-8.md)',
      severity: 'error',
      from: { path: PUSH },
      to: {
        pathNot: [
          PUSH,
          DOMAIN,
          CRYPTO,
          CONTRACT,
          ...PUSH_ROWS,
          '^apps/web/src/contexts/identity/application/idle\\.ts$',
          '^apps/web/src/contexts/library/application/(?:ports|records)\\.ts$',
          '^apps/web/src/contexts/reminder/application/progress\\.ts$',
          '^apps/web/src/contexts/(?:reminder|vault)/index\\.ts$',
        ],
      },
    },
    {
      name: 'push-never-reaches-writers',
      comment: '間に何を挟んでも、端末やサーバーに書く実装には届かない',
      severity: 'error',
      from: { path: PUSH },
      to: {
        path: '^apps/web/src/(?:contexts/[^/]+/(?:infrastructure|ui)/|app/)',
        pathNot: [PUSH, ...PUSH_ROWS],
        reachable: true,
      },
    },
    {
      name: 'shared-knows-no-context',
      comment: 'shared/ は、npm のパッケージだけを使う。業務の言葉を知らない',
      severity: 'error',
      from: { path: SHARED },
      to: { pathNot: [SHARED, '(?:^|/)node_modules/'] },
    },
    {
      name: 'shared-for-infrastructure-only',
      comment: 'shared/ は D1 の文の部品なので、infrastructure と、つなぐ app/ からだけ使う',
      severity: 'error',
      from: { path: `${CONTEXT}/(?:application|http|ui|index)` },
      to: { path: SHARED },
    },
    {
      name: 'shared-parts-know-no-context',
      comment: '画面の shared/ は、React だけを使う。業務の言葉を知らない',
      severity: 'error',
      from: { path: SHARED_PARTS },
      to: { pathNot: [SHARED_PARTS, '(?:^|/)node_modules/(?:@types/)?react/'] },
    },
    {
      name: 'shared-parts-for-ui-only',
      comment: '画面の shared/ は、ui と app/ からだけ使う',
      severity: 'error',
      from: { pathNot: [SHARED_PARTS, '^apps/web/src/contexts/[^/]+/ui/', '^apps/web/src/app/'] },
      to: { path: SHARED_PARTS },
    },
    {
      name: 'known-places-only',
      comment:
        'src の下は app/ と contexts/<名前>/<層>/ と shared/ だけ。src の外も含め、ほかの場所は規則が効かないので使わない',
      severity: 'error',
      from: {},
      to: {
        path: '\\.(?:[cm]?[jt]sx?|json|css)$',
        pathNot: [
          '^apps/[^/]+/src/app/',
          `^apps/[^/]+/src/contexts/[^/]+/(?:${LAYERS})/`,
          CONTEXT_INDEX,
          SHARED,
          SHARED_PARTS,
          TEST_SUPPORT,
          '^packages/',
          '(?:^|/)node_modules/',
        ],
      },
    },
    {
      name: 'test-support-for-tests-only',
      comment: 'テストの補助ファイルは、同じアプリの test/ からだけ使う',
      severity: 'error',
      from: { pathNot: '^apps/[^/]+/test/' },
      to: { path: TEST_SUPPORT },
    },
    {
      name: 'not-to-test',
      comment: 'テストのファイルを、ほかから使わない (テストには上の規則の一部が効かないため)',
      severity: 'error',
      from: {},
      to: { path: TEST },
    },
    {
      name: 'not-to-property-support',
      comment:
        '性質で確かめるテストの道具を、本番のコードから使わない (開発用の fast-check が入るため)',
      severity: 'error',
      from: { pathNot: [TEST, PROPERTY_SUPPORT] },
      to: { path: PROPERTY_SUPPORT },
    },
    {
      name: 'not-to-unresolvable',
      comment: '行き先の分からない import は、規則をすり抜けるので断る',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true, pathNot: '^cloudflare:' },
    },
  ],
  options: {
    // 型だけの import も数える
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    // 自分の成果物だけを外す。node_modules や src の中の dist は見る
    exclude: { path: '^apps/[^/]+/(?:dist|\\.wrangler)/|worker-configuration\\.d\\.ts$' },
    extraExtensionsToScan: ['.css'],
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'default'],
      extensions: ['.ts', '.tsx', '.js', '.mjs', '.css', '.d.ts'],
    },
  },
};
