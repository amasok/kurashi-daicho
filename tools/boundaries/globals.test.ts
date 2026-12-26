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
