// 重なりの画面が、だれの値かを伝えること。操作は e2e で確かめる。製品と名前は架空のもの
import {
  deletedByAgent,
  editedByAgent,
  mergeProducts,
  parseCalendarDate,
  type Product,
} from '@torisetsu/domain/library';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { Overlap } from '../src/contexts/library/application/state.ts';
import { itemName, sideText, uncheckedText } from '../src/contexts/library/ui/messages.ts';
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

it('人が消したのなら、エージェントが入れた項目があっても、名前を出さない', () => {
  const theirs = { ...BASE, model: 'KT-3', deletedAt: AT + 1, agent: agent(['model']) };
  const html = screen(theirs, 'device', { ...BASE, note: 'メモ' });
  expect(html).toContain('ほかの端末で消していました');
  expect(html).not.toContain('お手伝いさん');
});

it('エージェントが消したか、消した後に直していたら、その名前を出す', () => {
  const [name, edited] = ['架空のお手伝いさん', { ...BASE, model: 'KT-3' }];
  const removed = screen(deletedByAgent(BASE, name, AT + 5), 'device', { ...BASE, note: 'メモ' });
  expect(removed).toContain('架空のお手伝いさん が消していました');
  expect(removed).not.toContain('ほかの端末');
  const mine = { ...BASE, deletedAt: AT + 9 };
  const html = screen(editedByAgent(BASE, edited, name, AT + 5), 'device', mine);
  expect(html).toContain('この端末で消しましたが、架空のお手伝いさん が直していました。');
  // その後に人が直していれば、人のもの
  const later = { ...editedByAgent(BASE, edited, name, AT + 5), editedAt: AT + 6 };
  expect(screen(later, 'device', mine)).toContain('ほかの端末で直していました');
});

it('期限・支払い・記録・解約・手放した記録の、両方の値を言葉で出す', () => {
  const D = '00000000-0000-4000-8000-000000000001';
  const P = '00000000-0000-4000-8000-000000000002';
  const H = '00000000-0000-4000-8000-000000000003';
  const day = (text: string) => parseCalendarDate(text) ?? expect.fail(text);
  const record = (mine: boolean): Product => ({
    ...BASE,
    deadlines: [
      {
        ...{ id: D, name: '車検\n偽の行', action: 'renew', months: 24, notice: [30, 7] },
        dueOn: day(mine ? '2028-12-20' : '2028-12-21'),
      },
    ],
    payments: [{ id: P, name: '車検代', ...(mine && { deadlineId: D }) }],
    history: [
      {
        ...{ id: H, on: day('2026-12-01'), deadlineId: D, paymentId: P, every: 24 },
        amount: mine ? 90_000 : 80_000,
      },
    ],
    cancellation: { web: mine, phone: '000-0000' },
    disposal: { how: mine ? 'sold' : 'given', amount: 1000, to: '架空商店' },
  });
  const [mine, theirs] = [record(true), record(false)];
  const merged = mergeProducts({ base: BASE, mine, theirs });
  if (merged.status !== 'conflicted') throw new Error('重なっていない');
  expect(merged.conflicts.map((conflict) => sideText(conflict, 'mine', mine))).toEqual([
    'Web でできる\n電話 000-0000',
    '売った\n1,000円\n相手 架空商店',
    '車検 偽の行 2028年12月20日\n手続きして更新する、24 か月ごと\n30・7 日前に知らせる',
    '車検代\n「車検 偽の行」の更新と一緒に払う',
    '2026年12月1日\n「車検 偽の行」を更新\n車検代 90,000円 24 か月ごと',
  ]);
  const html = screen(theirs, 'device', mine);
  expect(html).toContain('「解約のしかた」は');
  expect(html).toContain('Web ではできない');
});

it('契約の解約は、手放したと書かない', () => {
  const day = parseCalendarDate('2026-03-14') ?? expect.fail();
  const base: Product = { ...BASE, kind: 'contract' };
  const mine: Product = { ...base, disposedOn: day, disposal: { note: '高いので\n乗り換え' } };
  const conflict = { key: 'disposedOn', item: 'disposedOn', mine: day, theirs: undefined };
  const text = (side: 'mine' | 'theirs') =>
    sideText(conflict as Parameters<typeof sideText>[0], side, base, base);
  expect([text('mine'), text('theirs')]).toEqual(['2026年3月14日に解約', '解約していない']);
  expect(itemName('disposedOn', 'contract')).toBe('解約した日');
  expect(itemName('disposedOn', 'car')).toBe('手放した日');
  const html = screen({ ...mine, disposal: { note: '別のメモ' } }, 'device', mine);
  expect(html).toContain('「解約したときのメモ」は');
  expect(html).toContain('高いので\n乗り換え');
  expect(html).toContain('別のメモ');
  expect(uncheckedText(editedByAgent(base, mine, '手伝い', AT))).toBe(
    '解約した日、解約したときのメモ',
  );
});
