// 重なりの画面が、だれの値かを伝えること。操作は e2e で確かめる。製品と名前は架空のもの
import { mergeProducts, type Product } from '@torisetsu/domain/library';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Overlap } from '../src/contexts/library/application/state.ts';
import { OverlapPicker } from '../src/contexts/library/ui/overlap.tsx';

const AT = Date.UTC(2026, 11, 20);
const BASE: Product = {
  format: 1,
  name: '架空のケトル',
  warranties: [],
  documents: [],
  editedAt: AT,
};
const MINE: Product = { ...BASE, model: 'KT-2' };
const agent = (unchecked: string[]) =>
  ({ name: '架空のお手伝いさん', at: AT, action: 'edited', unchecked }) as const;

function screen(theirs: Product, origin: Overlap['origin'], mine = MINE): string {
  const merged = mergeProducts({ base: BASE, mine, theirs });
  if (merged.status !== 'conflicted') throw new Error('重なっていない');
  const overlap = { origin, mine, theirs, conflicts: merged.conflicts, seen: '1' };
  return renderToStaticMarkup(
    createElement(OverlapPicker, {
      overlap,
      onBack: () => undefined,
      onChoose: () => Promise.resolve(null),
    }),
  );
}

it('エージェントが入れた値なら、その名前を出す', () => {
  const theirs = { ...BASE, model: 'KT-3', agent: agent(['model']) };
  const html = screen(theirs, 'device');
  expect(html).toContain('つながっていない間に、架空のお手伝いさん も同じ所を直していました。');
  expect(html).toContain('架空のお手伝いさん、');
  expect(html).not.toContain('ほかの端末');
  expect(screen(theirs, 'screen')).toContain('入力している間に、架空のお手伝いさん も');
  // サーバーが前に戻ったときは、理由だけは変えない
  expect(screen(theirs, 'server')).toContain('サーバーの内容が、この端末で知っていたものと違');
});

it('人が確かめたか、ほかの項目だけに印があるなら、いままでどおり', () => {
  for (const unchecked of [[], ['name']]) {
    const html = screen({ ...BASE, model: 'KT-3', agent: agent(unchecked) }, 'device');
    expect(html).toContain('ほかの端末、');
    expect(html).not.toContain('お手伝いさん');
  }
});

it('消したほうは、エージェントが入れた項目があっても、名前を出さない', () => {
  const theirs = { ...BASE, model: 'KT-3', deletedAt: AT, agent: agent(['model']) };
  const html = screen(theirs, 'device', { ...BASE, note: 'メモ' });
  expect(html).toContain('ほかの端末で消していました');
  expect(html).not.toContain('お手伝いさん');
});
