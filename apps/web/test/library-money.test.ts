// お金の画面の並びと、重なりの画面で隠す金額。中身は架空のもの
import type { CalendarDate, Conflict, Disposal, HistoryEntry } from '@torisetsu/domain/library';
import { expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { listMoney, listProducts } from '../src/contexts/library/application/lists.ts';
import { hasMoney, type ProductEntry } from '../src/contexts/library/index.ts';
import { showsAmount, sideText } from '../src/contexts/library/ui/messages.ts';
import { routeOf } from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');

/** 支払いごとの、いつから・いくら・何か月ごと */
type Prices = Record<string, readonly (readonly [on: string, amount: number, every: number])[]>;
const entry = (name: string, prices: Prices, part: object = {}): ProductEntry => ({
  ...{
    id: name,
    vaultId: 'mine',
    createdBy: null,
    version: 1,
    generation: 1,
    locked: null,
    waiting: null,
  },
  ...{ unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, name, warranties: [], documents: [], editedAt: 1 },
    payments: Object.keys(prices).map((payment) => ({ id: payment, name: payment })),
    history: Object.entries(prices).flatMap(([paymentId, list]) =>
      list.map(([on, amount, every], index) => ({
        ...{ id: `${paymentId} ${String(index)}`, on: day(on), paymentId, amount, every },
      })),
    ),
    ...part,
  },
});
const moneyOf = (...entries: ProductEntry[]) => listMoney(listProducts(entries, TODAY), TODAY);

it('記録ごとにまとめ、月あたりの多い順に並べ、いちばん多いものとの割合を付ける', () => {
  const { monthly, yearly, paying } = moneyOf(
    entry('動画', { 月額: [['2026-01-01', 1000, 1]] }),
    entry('車', { 任意保険: [['2026-01-01', 60_000, 12]], 自動車税: [['2026-05-01', 12_000, 12]] }),
    entry('音楽', { 月額: [['2026-01-01', 1000, 1]] }),
    entry('手放した', { 月額: [['2026-01-01', 9000, 1]] }, { disposedOn: '2026-02-01' }),
  );
  expect([monthly, yearly]).toEqual([8000, 96_000]);
  expect(paying.map(({ entry: { id }, share }) => [id, share])).toEqual([
    ['車', 1],
    ['音楽', 1000 / 6000],
    ['動画', 1000 / 6000],
  ]);
  expect(paying[0]?.payments.map(({ payment }) => payment.name)).toEqual(['任意保険', '自動車税']);
  expect(moneyOf(entry('無料', { 月額: [['2026-01-01', 0, 1]] })).paying[0]?.share).toBe(0);
});

it('1 つずつは少なくても、合計が多い記録を先に並べる。止めた支払いは入れない', () => {
  const { paying } = moneyOf(
    entry('動画', { 月額: [['2026-01-01', 1500, 1]] }),
    entry(
      '農園',
      {
        東: [['2026-01-01', 900, 1]],
        西: [['2026-01-01', 12_000, 12]],
        やめた分: [['2026-01-01', 9000, 1]],
      },
      {
        payments: [
          { id: '東', name: '東' },
          { id: '西', name: '西' },
          { id: 'やめた分', name: 'やめた分', stoppedOn: '2026-02-01' },
        ],
      },
    ),
  );
  expect(paying.map(({ entry: { id }, share }) => [id, share])).toEqual([
    ['農園', 1],
    ['動画', 1500 / 1900],
  ]);
  // 内訳は、払う額ではなく、月あたりの多い順
  expect(paying[0]?.payments.map(({ payment }) => payment.name)).toEqual(['西', '東']);
});

it('合計が同じなら、割り切れない額を足していても、名前の順に並べる', () => {
  const third = [['2026-01-01', 100, 3]] as const;
  const seventh = [['2026-01-01', 100, 7]] as const;
  const sevenths = Object.fromEntries(Array.from('abcdefg').map((name) => [name, seventh]));
  const { paying } = moneyOf(
    entry('う', { 月額: [['2026-01-01', 100, 1]] }),
    entry('い', { a: third, b: third, c: third }),
    entry('あ', sevenths),
  );
  expect(paying.map(({ entry: { id }, share }) => [id, share])).toEqual([
    ['あ', 1],
    ['い', 1],
    ['う', 1],
  ]);
});

it('金額が変わった記録を、新しい順に並べる。払っていないものの分は出さない', () => {
  const { changes } = moneyOf(
    entry('動画', {
      月額: [
        ['2025-01-01', 990, 1],
        ['2026-01-01', 1190, 1],
        ['2027-02-01', 9900, 12],
      ],
    }),
    entry('音楽', {
      月額: [
        ['2025-01-01', 980, 1],
        ['2026-06-01', 880, 1],
      ],
    }),
    entry(
      'やめた',
      {
        月額: [
          ['2025-01-01', 100, 1],
          ['2025-06-01', 200, 1],
        ],
      },
      { payments: [{ id: '月額', name: '月額', stoppedOn: '2026-01-01' }] },
    ),
  );
  expect(changes.map((change) => [change.entry.id, change.on, change.difference])).toEqual([
    ['動画', '2027-02-01', undefined],
    ['音楽', '2026-06-01', -100],
    ['動画', '2026-01-01', 200],
  ]);
  // 押すと、変わった後の金額の記録を直す
  expect(changes.map(({ id }) => id)).toEqual(['月額 2', '月額 1', '月額 1']);
});

it('使っているものに続く支払いの金額があるときだけ、メニューに「お金」を出す', () => {
  const paid = { 月額: [['2026-01-01', 100, 1]] } as const;
  expect(hasMoney([entry('動画', paid)])).toBe(true);
  expect(hasMoney([])).toBe(false);
  expect(hasMoney([entry('買ったもの', {}, { price: 5000 })])).toBe(false);
  expect(hasMoney([entry('金額なし', { 月額: [] })])).toBe(false);
  expect(hasMoney([entry('手放した', paid, { disposedOn: '2026-02-01' })])).toBe(false);
  expect(hasMoney([entry('消した', paid, { deletedAt: 1 })])).toBe(false);
  expect(routeOf('/money')).toEqual({ screen: 'money' });
});

it('隠している間は、重なりのどの項目にも金額を出さない', () => {
  const history = { id: 'h', on: TODAY, amount: 73_451, every: 1, note: '値上げ' } as HistoryEntry;
  const disposal: Disposal = { how: 'sold', amount: 73_451, to: '架空の店' };
  const conflicts = [
    { item: 'price', key: 'price', mine: 73_451, theirs: undefined },
    { item: 'history', key: 'history:h', mine: history, theirs: undefined },
    { item: 'disposal', key: 'disposal', mine: disposal, theirs: undefined },
  ] as unknown as Conflict[];
  for (const conflict of conflicts) {
    expect(showsAmount(conflict)).toBe(true);
    expect(sideText(conflict, 'mine')).toContain('73,451円');
    const hidden = sideText(conflict, 'mine', {}, {}, true);
    expect(hidden).toContain('•••円');
    expect(hidden).not.toMatch(/73|451/);
    expect(sideText(conflict, 'theirs', {}, {}, true)).toBe('なし');
  }
  const note = { item: 'note', key: 'note', mine: 'a', theirs: 'b' } as unknown as Conflict;
  expect(showsAmount(note)).toBe(false);
});

it('リマインダーは、支払いが入っていても、お金に数えない', () => {
  const todo = entry('水やり', { 月額: [['2026-01-01', 1000, 1]] }, { kind: 'todo' });
  expect(hasMoney([todo])).toBe(false);
  expect(moneyOf(todo)).toMatchObject({ monthly: 0, paying: [], changes: [] });
});

it('新しい版が書いた契約の額は、合計にも内訳にも値上げにも入れず、数だけを添える', () => {
  const prices: Prices = {
    月額: [
      ['2026-01-01', 10, 1],
      ['2026-06-01', 12, 1],
    ],
  };
  const known = entry('動画', { 月額: [['2026-01-01', 1000, 1]] });
  const newer = entry('海外の動画', prices, { kind: 'contract', format: 3 });
  expect(moneyOf(known).unknown).toBe(0);
  expect(moneyOf(known, newer)).toEqual({ ...moneyOf(known), unknown: 1 });
  expect(moneyOf(entry('国内の動画', prices, { kind: 'contract' })).changes).toHaveLength(1);
  // 額が分からないだけで、払っている。メニューから消さない
  expect(hasMoney([newer])).toBe(true);
});

it('新しい版が書いた契約の額は、書き出しの表で円にしない。JSON には残る', async () => {
  const exportOf = async (format: number, part: object = {}) => {
    const { product } = entry(
      '海外の動画',
      { 月額: [['2026-01-01', 777, 1]] },
      { kind: 'contract', format, ...part },
    );
    return exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), Date.parse(TODAY), () => {
        throw new Error('ファイルはない');
      }),
    );
  };
  const { json, csv } = await exportOf(3);
  expect(csv).toContain('海外の動画');
  expect(csv).toContain('額は、アプリを新しくしてから書き出してください');
  expect(csv).not.toContain('777');
  expect(JSON.parse(json)).toMatchObject({ products: [{ format: 3, history: [{ amount: 777 }] }] });
  const known = await exportOf(1);
  expect(known.csv).toContain('月額 777 円 (1 か月ごと)');
  expect(known.csv).not.toContain('アプリを新しくしてから');
  // もう払っていないものは、いまの金額がない
  const ended = await exportOf(3, { disposedOn: '2026-02-01' });
  expect(ended.csv).not.toMatch(/777|アプリを新しくしてから/);
});
