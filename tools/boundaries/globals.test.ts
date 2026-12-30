// import を使わない、グローバルを通した違反を ESLint が断ることを確かめる。
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const cwd = fileURLToPath(new URL('../..', import.meta.url));

/** 置いていないファイルを確かめるので、型の情報を使う規則は外す */
const eslint = new ESLint({
  cwd,
  overrideConfig: [
    {
      files: ['**/*.{ts,tsx,mts}'],
      languageOptions: { parserOptions: { projectService: false } },
    },
  ],
  ruleFilter: ({ ruleId }) =>
    [
      'no-restricted-globals',
      'no-restricted-imports',
      'no-restricted-syntax',
      '@typescript-eslint/no-restricted-types',
    ].includes(ruleId),
});

async function brokenRules(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  return result?.messages.map(({ ruleId }) => ruleId);
}

describe('グローバルを通した違反', () => {
  it.each([
    ['packages/domain/src/a.ts', 'crypto.getRandomValues(new Uint8Array(1));'],
    ['packages/domain/src/a.ts', "globalThis['crypto'];"],
    ['packages/crypto/src/a.ts', "fetch('/');"],
    ['apps/web/src/contexts/vault/application/a.ts', "indexedDB.open('a');"],
    ['apps/web/src/contexts/vault/application/a.ts', "localStorage.getItem('a');"],
    ['apps/web/src/contexts/vault/application/a.tsx', "indexedDB.open('a');"],
    ['apps/web/src/contexts/vault/application/a.mts', "indexedDB.open('a');"],
    ['apps/web/src/contexts/vault/application/a.js', "indexedDB.open('a');"],
    ['packages/domain/src/dist/a.ts', "fetch('/');"],
  ])('%s: %s', async (path, code) => {
    await expect(brokenRules(path, code)).resolves.toEqual(['no-restricted-globals']);
  });

  it('application は D1 の型も使えない', async () => {
    await expect(
      brokenRules(
        'apps/worker/src/contexts/vault/application/a.ts',
        'export type A = (db: D1Database) => void;',
      ),
    ).resolves.toEqual(['@typescript-eslint/no-restricted-types']);
  });

  it.each([
    'export const load = (path: string) => import(path);',
    "export const all = import.meta.glob('../**/*.ts');",
    'export const { glob } = import.meta;',
    "export const url = new URL('../contexts/vault/infrastructure/a.ts', import.meta.url);",
  ])('行き先を隠す書き方は使えない: %s', async (code) => {
    await expect(brokenRules('apps/web/src/app/a.ts', code)).resolves.toEqual([
      'no-restricted-syntax',
    ]);
  });
});

// R2 は無料の枠を超えると請求されるので、回数を数えるファイルのほかから呼ばせない
describe('R2 を呼ぶ場所', () => {
  const R2 = 'apps/worker/src/contexts/library/infrastructure/r2.ts';

  it.each([
    'export const a = (env: Env) => env.FILES.get("a");',
    "export const a = (env: Env) => env['FILES'];",
    'export const a = (env: Env) => env[`FILES`];',
    'export const a = ({ FILES }: Env) => FILES;',
    'export const a = ({ FILES: bucket }: Env) => bucket;',
    "import { env } from 'cloudflare:workers'; export const a = env.FILES;",
    "export type A = Env['FILES'];",
    'export type A = R2Bucket;',
    'export const a = (env: Record<string, unknown>) => Object.values(env) as R2Bucket[];',
  ])('ほかのファイルからは使えない: %s', async (code) => {
    for (const path of [
      'apps/worker/src/app/a.ts',
      'apps/worker/src/contexts/library/infrastructure/a.ts',
      'apps/worker/src/contexts/library/http/r2.ts',
    ]) {
      expect((await brokenRules(path, code))?.[0]).toBe('no-restricted-syntax');
    }
  });

  it('数えていない操作は、そのファイルでも使えない', async () => {
    for (const method of ['head', 'createMultipartUpload', 'resumeMultipartUpload']) {
      const code = `export const a = ({ FILES }: Env) => FILES.${method}('a');`;
      await expect(brokenRules(R2, code)).resolves.toEqual(['no-restricted-syntax']);
    }
    await expect(
      brokenRules(R2, "export const a = ({ FILES }: Env) => FILES.get('a');"),
    ).resolves.toEqual([]);
  });
});

// 人やエージェントが渡した URL は、行き先を確かめるファイルからだけ取りに行く (docs/stage-4.md)
describe('外の URL を取りに行く場所', () => {
  const OUTSIDE = 'apps/worker/src/contexts/library/infrastructure/outside.ts';

  it.each(['fetch(url)', "globalThis['fetch'](url)", 'self.fetch(url)', 'new WebSocket(url)'])(
    'ほかのファイルからは使えない: %s',
    async (call) => {
      const code = `export const a = (url: string) => ${call};`;
      for (const path of [
        'apps/worker/src/app/a.ts',
        'apps/worker/src/contexts/library/application/a.ts',
        'apps/worker/src/contexts/library/http/outside.ts',
        'apps/worker/src/contexts/library/infrastructure/site-source.ts',
      ]) {
        await expect(brokenRules(path, code)).resolves.toEqual(['no-restricted-globals']);
      }
      await expect(brokenRules(OUTSIDE, code)).resolves.toEqual([]);
    },
  );

  it('通知を送れるのは、送る部品だけ', async () => {
    const code = 'export const a = (url: string) => fetch(url);';
    const folder = 'apps/worker/src/contexts/reminder';
    await expect(brokenRules(`${folder}/infrastructure/push-sender.ts`, code)).resolves.toEqual([]);
    for (const file of ['infrastructure/vapid.ts', 'application/push-sender.ts']) {
      await expect(brokenRules(`${folder}/${file}`, code)).resolves.toEqual([
        'no-restricted-globals',
      ]);
    }
  });

  it('レートを取りに行けるのは、決まった URL を読む部品だけ', async () => {
    const code = 'export const a = (url: string) => fetch(url);';
    const folder = 'apps/worker/src/contexts/rates';
    await expect(brokenRules(`${folder}/infrastructure/ecb.ts`, code)).resolves.toEqual([]);
    for (const file of ['infrastructure/rate-store.ts', 'application/ecb.ts', 'http/routes.ts']) {
      await expect(brokenRules(`${folder}/${file}`, code)).resolves.toEqual([
        'no-restricted-globals',
      ]);
    }
  });

  it('ソケットも、ほかのファイルからは開けない', async () => {
    const code = "import { connect } from 'cloudflare:sockets';\nexport const a = connect;";
    const path = 'apps/worker/src/contexts/library/infrastructure/site-source.ts';
    await expect(brokenRules(path, code)).resolves.toEqual(['no-restricted-imports']);
  });
});

describe('通知を受けた Service Worker の、文を作るところ', () => {
  const PUSH = 'apps/web/src/app/push/a.ts';
  const ROWS = 'apps/web/src/contexts/identity/infrastructure/device-rows.ts';

  it.each([
    "export const a = (db: IDBDatabase) => db.transaction('a', 'readwrite');",
    'export const a = (store: IDBObjectStore) => store.put(1);',
    'export const a = (store: IDBObjectStore) => store.delete(1);',
    'export const a = (db: IDBDatabase) => db.createObjectStore("a");',
    "indexedDB.deleteDatabase('a');",
    "indexedDB.open('a', 2);",
    'export const a = (cursor: IDBCursor) => cursor.update(1);',
  ])('端末の DB に書けない: %s', async (code) => {
    for (const path of [PUSH, ROWS]) {
      await expect(brokenRules(path, code)).resolves.toEqual(['no-restricted-syntax']);
    }
  });

  it('ほかの置き場所も使えない。読むことはできる', async () => {
    for (const code of ["localStorage.getItem('a');", "void caches.open('a');"]) {
      await expect(brokenRules(PUSH, code)).resolves.toEqual(['no-restricted-globals']);
    }
    const code = "export const a = (db: IDBDatabase) => db.transaction('a', 'readonly');";
    await expect(brokenRules(PUSH, code)).resolves.toEqual([]);
  });
});

describe('性質で確かめるテスト', () => {
  const TEST = 'packages/domain/src/library/a-property.test.ts';
  const FC = "import * as fc from 'fast-check';";

  it.each([
    `${FC} it('a', () => { fc.assert(rule); });`,
    `${FC} it('a', () => { void fc.assert(rule); });`,
    `${FC} it('a', () => { fc.assert(rule).catch(() => undefined); });`,
    `${FC} it('a', async () => { const done = fc.assert(rule); await other; });`,
    `${FC} it('a', async () => { await fc.check(rule); });`,
    "import { assert } from 'fast-check'; it('a', () => { void assert(rule); });",
    "import * as check from 'fast-check'; it('a', () => { void check.assert(rule); });",
    `${FC} const { assert } = fc; it('a', () => { void assert(rule); });`,
    `${FC} it('a', () => { void fc['assert'](rule); });`,
  ])('結果を待たないか、見ない書き方は使えない: %s', async (code) => {
    for (const path of [
      TEST,
      'apps/web/test/a-property.test.ts',
      'packages/domain/src/library/a-property-support.ts',
    ]) {
      await expect(brokenRules(path, code)).resolves.toEqual(['no-restricted-syntax']);
    }
  });

  it('その場で待てば使える。種を固定しないテストでは使えない', async () => {
    const code = `${FC} it('a', async () => { await fc.assert(rule); });`;
    await expect(brokenRules(TEST, code)).resolves.toEqual([]);
    for (const path of [
      'packages/domain/src/library/a.test.ts',
      'apps/worker/test/a-property.test.ts',
    ]) {
      await expect(brokenRules(path, code)).resolves.toEqual(['no-restricted-imports']);
    }
  });
});

describe('守っている書き方', () => {
  it('crypto は WebCrypto を使える', async () => {
    await expect(
      brokenRules('packages/crypto/src/a.ts', 'crypto.getRandomValues(new Uint8Array(1));'),
    ).resolves.toEqual([]);
  });

  it('infrastructure は外とやりとりできる', async () => {
    await expect(
      brokenRules('apps/web/src/contexts/vault/infrastructure/a.ts', "indexedDB.open('a');"),
    ).resolves.toEqual([]);
  });
});
