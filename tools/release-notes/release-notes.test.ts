import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { releaseText } from './text.ts';

const NOTES = [
  { version: 'v0.4.0', date: null, added: ['次のもの'] },
  { version: 'v0.3.0', date: '2026-01-03', added: ['足した 1', '足した 2'], notes: ['気をつける'] },
  { version: 'v0.2.0', date: '2026-01-02', fixed: ['直した'] },
  { version: 'v0.1.0', date: '2026-01-01', added: [] },
];
const run = (...args: string[]) =>
  spawnSync(process.execPath, [fileURLToPath(new URL('main.ts', import.meta.url)), ...args], {
    encoding: 'utf8',
  });

it('GitHub の Release の文を、中身のある節だけで作る', () => {
  expect(releaseText(NOTES, 'v0.3.0')).toBe(
    '**できるようになったこと**\n- 足した 1\n- 足した 2\n\n**知っておいてほしいこと**\n- 気をつける',
  );
  expect(releaseText(NOTES, 'v0.2.0')).toBe('**直したこと**\n- 直した');
});

it.each([
  ['その版の分がない', 'v0.5.0', '分がありません'],
  ['出した日がない', 'v0.4.0', '出した日'],
  ['中身が空', 'v0.1.0', '中身がありません'],
  ['版の形でない', 'v0.3', 'vX.Y.Z'],
  ['版の後に、ほかの文字がある', 'v0.3.0; echo', 'vX.Y.Z'],
])('%sなら、止める', (_name, version, message) => {
  expect(() => releaseText(NOTES, version)).toThrow(message);
});

it('コマンドは、文を出すか、失敗で終わる', () => {
  const found = run('v0.8.0');
  expect([found.status, found.stderr]).toEqual([0, '']);
  expect(found.stdout).toContain('**できるようになったこと**\n- ');
  for (const args of [['v99.0.0'], ['dev'], []]) {
    const missing = run(...args);
    expect([missing.status, missing.stdout]).toEqual([1, '']);
  }
});

it('本番に出すときは、build より前の、秘密の値のないジョブで確かめる', () => {
  const workflow = readFileSync(
    new URL('../../.github/workflows/release.yml', import.meta.url),
    'utf8',
  );
  const target = workflow.slice(workflow.indexOf('\n  target:'), workflow.indexOf('\n  build:'));
  expect(target).toContain('run: node tools/release-notes/main.ts "$VERSION"');
  expect(target).toContain('VERSION: ${{ steps.target.outputs.version }}');
  expect(target).not.toMatch(/secrets\.|permissions:/);
  expect(workflow).toMatch(/\n {2}build:\n {4}needs: \[tested, ci, target\]/);
});
