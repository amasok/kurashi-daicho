// 依存の向きの lint (.dependency-cruiser.mjs) に、違反の見本を与えて落ちることを確かめる。
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cruise, type ICruiseOptions } from 'dependency-cruiser';
import { afterEach, describe, expect, it } from 'vitest';
import config from '../../.dependency-cruiser.mjs';

type Files = Record<string, string>;

let root: string | undefined;

afterEach(async () => {
  if (root) await rm(root, { recursive: true });
  root = undefined;
});

/** 見本のファイルを置き、破った規則の名前を返す */
async function violations(files: Files): Promise<string[]> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'boundaries-')));
  const all: Files = {
    'node_modules/zod/package.json': '{"name":"zod","main":"index.js"}',
    'node_modules/zod/index.js': '',
    'node_modules/react/package.json': '{"name":"react","main":"index.js"}',
    'node_modules/react/index.js': '',
    'node_modules/pdfjs-dist/package.json': '{"name":"pdfjs-dist","main":"index.js"}',
    'node_modules/pdfjs-dist/index.js': '',
    // 入口が dist/ にあるパッケージ
    'node_modules/hono/package.json': '{"name":"hono","main":"dist/index.js"}',
    'node_modules/hono/dist/index.js': '',
    'package.json': '{"dependencies":{"zod":"*","react":"*","hono":"*","pdfjs-dist":"*"}}',
    'apps/.keep': '',
    'packages/.keep': '',
    ...files,
  };
  for (const [path, content] of Object.entries(all)) {
    await mkdir(join(root, dirname(path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  const { options, forbidden } = config;
  const result = await cruise(['apps', 'packages'], {
    ...(options as ICruiseOptions),
    baseDir: root,
    validate: true,
    ruleSet: { forbidden: forbidden as never },
  });
  if (typeof result.output === 'string') throw new Error('結果の形が違います');
  return [...new Set(result.output.summary.violations.map(({ rule }) => rule.name))].sort();
}

const WEB = 'apps/web/src/contexts';
const WORKER = 'apps/worker/src/contexts';
const EMPTY = 'export {};';
const imports = (path: string) => `import '${path}';`;

describe('守っている構成', () => {
  it('決めた向きの import は通る', async () => {
    await expect(
      violations({
        'packages/domain/src/vault/index.ts': "export * from './rule.ts';",
        'packages/domain/src/vault/rule.ts': EMPTY,
        'packages/crypto/src/index.ts': EMPTY,
        'packages/contract/src/vault/index.ts': imports('zod'),
        [`${WORKER}/vault/application/open.ts`]:
          imports('../../../../../../packages/domain/src/vault/index.ts') +
          imports('../../../../../../packages/crypto/src/index.ts') +
          imports('../../identity/index.ts') +
          imports('./port.ts'),
        [`${WORKER}/vault/application/port.ts`]: EMPTY,
        [`${WORKER}/vault/infrastructure/d1.ts`]:
          imports('../application/port.ts') + imports('../../../shared/statements.ts'),
        'apps/worker/src/shared/statements.ts': imports('hono'),
        [`${WORKER}/vault/http/routes.ts`]:
          imports('../application/open.ts') +
          imports('../../../../../../packages/contract/src/vault/index.ts'),
        [`${WORKER}/identity/index.ts`]: imports('./application/who.ts'),
        [`${WORKER}/identity/application/who.ts`]: EMPTY,
        'apps/worker/src/app/index.ts':
          imports('../contexts/vault/infrastructure/d1.ts') +
          imports('../contexts/vault/http/routes.ts'),
        [`${WEB}/vault/ui/list.tsx`]:
          imports('react') + imports('./list.css') + imports('../../../shared/parts.tsx'),
        'apps/web/src/shared/parts.tsx': imports('react'),
        'apps/web/src/app/main.tsx': imports('../shared/parts.tsx'),
        [`${WEB}/vault/ui/list.css`]: '',
        'apps/web/src/app/pdf/room/worker.ts': imports('pdfjs-dist'),
        'apps/worker/test/vault.test.ts':
          imports('./support/client.ts') + imports('../src/app/index.ts'),
        'apps/worker/test/support/client.ts': EMPTY,
      }),
    ).resolves.toEqual([]);
  });
});

describe('違反', () => {
  const cases: [name: string, rule: string, files: Files][] = [
    [
      '鍵のある画面で PDF.js を使う',
      'pdfjs-in-room-only',
      { 'apps/web/src/app/pdf/pdf-view.tsx': imports('pdfjs-dist') },
    ],
    [
      '通知の文を作るところが、ほかの application を使う',
      'push-reads-only',
      {
        'apps/web/src/app/push/main.ts': imports('../../contexts/library/application/library.ts'),
        [`${WEB}/library/application/library.ts`]: EMPTY,
      },
    ],
    [
      '通知の文を作るところが、npm のパッケージを使う',
      'push-reads-only',
      { 'apps/web/src/app/push/main.ts': imports('zod') },
    ],
    [
      '通知の文を作るところから、間を挟んで、書く実装に届く',
      'push-never-reaches-writers',
      {
        'apps/web/src/app/push/main.ts': imports(
          '../../contexts/identity/infrastructure/device-rows.ts',
        ),
        [`${WEB}/identity/infrastructure/device-rows.ts`]: imports('./device-store.ts'),
        [`${WEB}/identity/infrastructure/device-store.ts`]: EMPTY,
      },
    ],
    [
      '1. domain が npm のパッケージを使う',
      'domain-imports-nothing',
      { 'packages/domain/src/index.ts': imports('zod') },
    ],
    [
      '1. domain が、入口が dist/ にあるパッケージを使う',
      'domain-imports-nothing',
      { 'packages/domain/src/index.ts': imports('hono') },
    ],
    [
      '1. domain が型だけを使う',
      'domain-imports-nothing',
      { 'packages/domain/src/index.ts': "import type { FC } from 'react'; export type A = FC;" },
    ],
    [
      '1. domain が import() の型を使う',
      'domain-imports-nothing',
      { 'packages/domain/src/index.ts': "export type A = import('react').FC;" },
    ],
    [
      '1. domain が crypto を使う',
      'domain-imports-nothing',
      {
        'packages/domain/src/index.ts': imports('../../crypto/src/index.ts'),
        'packages/crypto/src/index.ts': EMPTY,
      },
    ],
    [
      '1. domain が Node の機能を使う',
      'domain-imports-nothing',
      { 'packages/domain/src/index.ts': imports('node:crypto') },
    ],
    [
      '2. crypto が domain を使う',
      'crypto-imports-nothing',
      {
        'packages/crypto/src/index.ts': imports('../../domain/src/index.ts'),
        'packages/domain/src/index.ts': EMPTY,
      },
    ],
    [
      '3. application が infrastructure を使う',
      'application-uses-ports',
      {
        [`${WORKER}/vault/application/open.ts`]: imports('../infrastructure/d1.ts'),
        [`${WORKER}/vault/infrastructure/d1.ts`]: EMPTY,
      },
    ],
    [
      '3. application が Cloudflare を使う',
      'application-uses-ports',
      { [`${WORKER}/vault/application/open.ts`]: imports('cloudflare:workers') },
    ],
    [
      '3. application が npm のパッケージを import() で使う',
      'application-uses-ports',
      { [`${WEB}/vault/application/open.ts`]: "export const a = () => import('react');" },
    ],
    [
      '4. ui が infrastructure を使う',
      'only-app-wires-infrastructure',
      {
        [`${WEB}/vault/ui/list.tsx`]: imports('../infrastructure/idb.ts'),
        [`${WEB}/vault/infrastructure/idb.ts`]: EMPTY,
      },
    ],
    [
      '4. http が infrastructure を使う',
      'only-app-wires-infrastructure',
      {
        [`${WORKER}/vault/http/routes.ts`]: imports('../infrastructure/d1.ts'),
        [`${WORKER}/vault/infrastructure/d1.ts`]: EMPTY,
      },
    ],
    [
      '4. infrastructure が http を使う',
      'infrastructure-below-ui',
      {
        [`${WORKER}/vault/infrastructure/d1.ts`]: imports('../http/routes.ts'),
        [`${WORKER}/vault/http/routes.ts`]: EMPTY,
      },
    ],
    [
      '4. コンテキストが app/ を使う',
      'contexts-do-not-know-app',
      {
        [`${WEB}/vault/ui/list.tsx`]: imports('../../../app/wiring.ts'),
        'apps/web/src/app/wiring.ts': EMPTY,
      },
    ],
    [
      '5. ほかのコンテキストの中を直接使う',
      'other-context-through-index',
      {
        [`${WEB}/vault/application/open.ts`]: imports('../../identity/application/who.ts'),
        [`${WEB}/identity/application/who.ts`]: EMPTY,
      },
    ],
    [
      '5. index.ts が infrastructure を外に出す',
      'context-index-exposes-application-only',
      {
        [`${WEB}/identity/index.ts`]: "export * from './infrastructure/idb.ts';",
        [`${WEB}/identity/infrastructure/idb.ts`]: EMPTY,
      },
    ],
    [
      '5. domain の中で、ほかのまとまりの中を直接使う',
      'package-context-through-index',
      {
        'packages/domain/src/library/index.ts': imports('../vault/rule.ts'),
        'packages/domain/src/vault/rule.ts': EMPTY,
      },
    ],
    [
      '5. packages の中のファイルを、外から直接使う',
      'packages-through-index',
      {
        'apps/web/src/app/main.tsx': imports('../../../../packages/domain/src/vault/rule.ts'),
        'packages/domain/src/vault/rule.ts': EMPTY,
      },
    ],
    [
      '6. web が worker を使う',
      'apps-do-not-know-each-other',
      {
        'apps/web/src/app/main.tsx': "import type { A } from '../../../worker/src/app/index.ts';",
        'apps/worker/src/app/index.ts': 'export type A = 1;',
      },
    ],
    [
      '6. worker が web を使う',
      'apps-do-not-know-each-other',
      {
        'apps/worker/src/app/index.ts': imports('../../../web/src/app/main.tsx'),
        'apps/web/src/app/main.tsx': EMPTY,
      },
    ],
    [
      '6. packages が apps を使う',
      'packages-do-not-know-apps',
      {
        'packages/contract/src/vault/index.ts': imports('../../../../apps/worker/src/app/index.ts'),
        'apps/worker/src/app/index.ts': EMPTY,
      },
    ],
    [
      'shared/ が、コンテキストの中を使う',
      'shared-knows-no-context',
      {
        'apps/worker/src/shared/statements.ts': imports('../contexts/vault/infrastructure/d1.ts'),
        [`${WORKER}/vault/infrastructure/d1.ts`]: EMPTY,
      },
    ],
    [
      'application が、D1 の文の部品を使う',
      'shared-for-infrastructure-only',
      {
        [`${WORKER}/vault/application/open.ts`]: imports('../../../shared/statements.ts'),
        'apps/worker/src/shared/statements.ts': EMPTY,
      },
    ],
    [
      '画面の shared/ が、コンテキストの中を使う',
      'shared-parts-know-no-context',
      {
        'apps/web/src/shared/parts.tsx': imports('../contexts/vault/ui/list.tsx'),
        [`${WEB}/vault/ui/list.tsx`]: EMPTY,
      },
    ],
    [
      '画面の shared/ が、業務のルールを使う',
      'shared-parts-know-no-context',
      {
        'apps/web/src/shared/parts.tsx': imports('../../../../packages/domain/src/index.ts'),
        'packages/domain/src/index.ts': EMPTY,
      },
    ],
    [
      'application が、画面の部品を使う',
      'shared-parts-for-ui-only',
      {
        [`${WEB}/vault/application/open.ts`]: imports('../../../shared/parts.tsx'),
        'apps/web/src/shared/parts.tsx': EMPTY,
      },
    ],
    [
      'infrastructure が、画面の部品を使う',
      'shared-parts-for-ui-only',
      {
        [`${WEB}/vault/infrastructure/idb.ts`]: imports('../../../shared/parts.tsx'),
        'apps/web/src/shared/parts.tsx': EMPTY,
      },
    ],
    [
      '決めた場所の外に置いて、規則をすり抜ける',
      'known-places-only',
      {
        [`${WEB}/vault/application/open.ts`]: imports('../helpers.ts'),
        [`${WEB}/vault/helpers.ts`]: EMPTY,
      },
    ],
    [
      'src の外を経由して、規則をすり抜ける',
      'known-places-only',
      {
        [`${WEB}/vault/ui/list.tsx`]: imports('../../../../lib/helpers.ts'),
        'apps/web/lib/helpers.ts': imports('../src/contexts/vault/infrastructure/idb.ts'),
        [`${WEB}/vault/infrastructure/idb.ts`]: EMPTY,
      },
    ],
    [
      'dist という名前のフォルダを通して、規則をすり抜ける',
      'application-uses-ports',
      {
        [`${WEB}/vault/application/open.ts`]: imports('../infrastructure/dist/idb.ts'),
        [`${WEB}/vault/infrastructure/dist/idb.ts`]: EMPTY,
      },
    ],
    [
      '性質で確かめるテストの道具を、本番のコードから使う',
      'not-to-property-support',
      {
        [`${WEB}/vault/application/open.ts`]: imports('./a-property-support.ts'),
        [`${WEB}/vault/application/a-property-support.ts`]: EMPTY,
      },
    ],
    [
      'テストのファイルを通して、規則をすり抜ける',
      'not-to-test',
      {
        'packages/domain/src/index.ts': imports('./a.test.ts'),
        'packages/domain/src/a.test.ts': EMPTY,
      },
    ],
    [
      'テストの補助ファイルを、テストの外から使う',
      'test-support-for-tests-only',
      {
        'apps/worker/src/app/index.ts': imports('../../test/support/client.ts'),
        'apps/worker/test/support/client.ts': EMPTY,
      },
    ],
    [
      'テストの補助ファイルを、support/ の外に置く',
      'known-places-only',
      {
        'apps/worker/test/vault.test.ts': imports('./helpers.ts'),
        'apps/worker/test/helpers.ts': EMPTY,
      },
    ],
    [
      '行き先が分からない import',
      'not-to-unresolvable',
      { 'apps/web/src/app/main.tsx': imports('./missing.ts') },
    ],
  ];

  it.each(cases)('%s → %s', async (_name, rule, files) => {
    await expect(violations(files)).resolves.toContain(rule);
  });
});
