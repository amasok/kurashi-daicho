// ドルの支払いの、入力と一覧と書き出しと重なり (docs/usd-contracts.md)。中身は架空のもの
import type { CalendarDate, HistoryEntry, Payment, Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  historyInput,
  historyMistake,
  paymentInput,
  priceMistake,
  toHistory,
  toPriceEntry,
  toRenewal,
} from '../src/contexts/library/application/entry-input.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  dollarPayments,
  listMoney,
  listProducts,
} from '../src/contexts/library/application/lists.ts';
import {
  currencyPart,
  parsePayment,
  paymentText,
} from '../src/contexts/library/application/price.ts';
import {
  applyInput,
  firstMistake,
  newInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import type { ProductEntry } from '../src/contexts/library/application/state.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { sideText } from '../src/contexts/library/ui/messages.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  newAccount,
  only,
  personalOnly,
} from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-27');
const uuid = (digit: number) => `${String(digit).repeat(8)}-1111-4111-8111-111111111111`;
const usd = { currency: 'usd' } as const;
const PAY: Payment = { id: uuid(1), name: '月額' };
const price = (digit: number, on: string, amount: number, part: object = {}): HistoryEntry => ({
  ...{ id: uuid(digit), on: day(on), paymentId: PAY.id, amount, every: 1, ...part },
});
const contract = (name: string, history: readonly HistoryEntry[], part: object = {}): Product => ({
  ...{ format: 4, kind: 'contract', name, warranties: [], documents: [], editedAt: 1 },
  ...{ payments: [PAY], history, ...part },
});
const entry = (product: Product): ProductEntry => ({
  ...{ id: product.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
  ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});

describe('入力', () => {
  it('ドルは小数 2 桁まで読み、円の印や 3 桁の小数は読まない', () => {
    for (const [text, expected] of [
      ['20', 20],
      ['12.5', 12.5],
      ['＄１，２３４．５６', 1234.56],
      ['9.99 ドル', 9.99],
      ['1.005', undefined],
      ['980円', undefined],
      ['¥980', undefined],
      ['12,80', undefined],
      ['', undefined],
    ] as const) {
      expect([text, parsePayment(text, 'usd')]).toEqual([text, expected]);
    }
    expect([parsePayment('980円'), parsePayment('9.99'), parsePayment('$20')]).toEqual([
      ...[980, undefined, undefined],
    ]);
    expect([20, 12.5].map(paymentText)).toEqual(['20', '12.50']);
  });

  it('通貨を付けて記録し、円なら項目を作らない', () => {
    const input = { amount: '12.50', every: 1, on: '2026-12-01' };
    expect(priceMistake(input)).toBe('amount');
    expect(toPriceEntry('h', 'p', { ...input, ...usd })).toEqual({
      ...{ id: 'h', on: '2026-12-01', paymentId: 'p', amount: 12.5, currency: 'usd', every: 1 },
    });
    expect(toPriceEntry('h', 'p', { ...input, amount: '980', currency: 'jpy' })).not.toHaveProperty(
      'currency',
    );
    expect(currencyPart('jpy')).toEqual({});
  });

  it('記録を直しても通貨が残り、選び直せば替わる', () => {
    const seen = price(2, '2026-01-01', 12.5, usd);
    const input = historyInput(seen);
    expect(input).toMatchObject({ amount: '12.50', currency: 'usd' });
    expect(toHistory(seen, input)).toEqual(seen);
    const yen = toHistory(seen, { ...input, amount: '1900', currency: 'jpy' });
    expect(yen).toMatchObject({ amount: 1900 });
    expect(yen).not.toHaveProperty('currency');
    expect(historyMistake({ ...input, currency: 'jpy' }, seen)).toBe('amount');
  });

  it('更新と一緒に払う額も、ドルで記録する', () => {
    const input = { dueOn: '2028-01-01', on: '2026-12-27', amount: '99.99', note: '', ...usd };
    expect(toRenewal('h', 'd', input, { paymentId: 'p', every: 12 })).toMatchObject({
      ...{ paymentId: 'p', amount: 99.99, currency: 'usd', every: 12 },
    });
  });

  it('登録のときにドルを選べ、後で名前を直しても、ドルと format が残る', () => {
    const blank = newInput('contract', TODAY);
    if (!blank.first) throw new Error('ない');
    const first = { ...blank.first, amount: '12.50' };
    expect(firstMistake({ ...blank, name: 'あ', first })).toMatchObject({ item: 'amount' });
    const input = { ...blank, name: 'あ', first: { ...first, ...usd } };
    expect(firstMistake(input)).toBeNull();
    const made = applyInput(null, input, 5);
    expect(made).toMatchObject({ format: 4, history: [{ amount: 12.5, currency: 'usd' }] });
    const renamed = applyInput(made, { ...toInput(made), name: 'い' }, 6);
    expect(renamed).toMatchObject({ format: 4, name: 'い', history: [{ currency: 'usd' }] });
  });
});

describe('「お金」', () => {
  const both = [
    contract('文書', [price(2, '2026-01-01', 20, usd), price(3, '2026-06-01', 22, usd)]),
    contract('動画', [price(4, '2026-01-01', 3200)], { format: 1 }),
  ];
  const items = listProducts(both.map(entry), TODAY);

  it('ドルを円にして足し、多い順に並べる。値上げはドルの差で出す', () => {
    expect(dollarPayments(items, TODAY)).toBe(1);
    const { monthly, yearly, paying, changes, dollars } = listMoney(items, TODAY, 15_000);
    expect([monthly, yearly, dollars]).toEqual([6500, 78_000, 1]);
    expect(paying.map(({ entry: { id }, monthly, share }) => [id, monthly, share])).toEqual([
      ['文書', 3300, 1],
      ['動画', 3200, 3200 / 3300],
    ]);
    expect(paying[0]?.price).toEqual({ amount: 22, currency: 'usd', every: 1 });
    expect(changes).toMatchObject([{ difference: 2, currency: 'usd' }]);
  });

  it('レートがなければ、円の分だけを合計として返さない。0 円ともしない', () => {
    const { monthly, yearly, paying, dollars } = listMoney(items, TODAY);
    expect([monthly, yearly, dollars]).toEqual([undefined, undefined, 1]);
    expect(paying.map(({ entry: { id }, monthly, share }) => [id, monthly, share])).toEqual([
      ['動画', 3200, 1],
      ['文書', undefined, undefined],
    ]);
  });

  it('解約したドルの契約は、レートも要らず、合計にも入らない', () => {
    const gone = listProducts(
      [entry(contract('前の', [price(2, '2026-01-01', 20, usd)], { disposedOn: '2026-02-01' }))],
      TODAY,
    );
    expect(dollarPayments(gone, TODAY)).toBe(0);
    expect(listMoney(gone, TODAY)).toMatchObject({ monthly: 0, dollars: 0 });
  });
});

it('書き出しの表は、ドルと書く', async () => {
  const product = contract('文書', [price(2, '2026-01-01', 12.5, usd)]);
  const { csv, json } = await exportedBy(
    exportProducts(personalOnly([{ id: 'r1', product }]), Date.parse(TODAY), () => {
      throw new Error('ファイルはない');
    }),
  );
  expect(csv).toContain('月額 12.5 ドル (1 か月ごと)');
  expect(csv).not.toContain('アプリを新しくしてから');
  expect(JSON.parse(json)).toMatchObject({ products: [{ format: 4, history: [usd] }] });
});

it('重なりの画面は、その記録の通貨で出し、隠すと額を出さない', () => {
  const conflict = {
    ...({ key: 'h', item: 'history' } as const),
    ...{ mine: price(2, '2026-01-01', 12.5, usd), theirs: price(2, '2026-01-01', 1900) },
  } as const;
  const own = contract('文書', []);
  const texts = (hidden: boolean) =>
    (['mine', 'theirs'] as const).map((side) => sideText(conflict, side, own, own, hidden));
  expect(texts(false)).toEqual([
    expect.stringContaining('12.50ドル'),
    expect.stringContaining('1,900円'),
  ]);
  expect(texts(true).join()).not.toMatch(/12\.5|1,900/);
});

describe('保存', () => {
  let library: Library;
  let hanako: LibraryAccount;
  let id: string;
  beforeEach(async () => {
    hanako = await newAccount('hanako');
    library = await new FakeDevice(new FakeLibraryServer(), ['hanako']).open(hanako);
    await library.edit().save({ ...newInput('contract', TODAY), name: '文書' });
    await flush(library);
    id = only(library).id;
  });

  it('ドルの金額とローンは、どちらを後から入れても断る', async () => {
    const loan = { balance: 1000, on: TODAY, rate: 1000 };
    const { entries } = library;
    expect(await entries.addPayment(id, { ...PAY, loan }, price(2, '2026-01-01', 20, usd))).toBe(
      'dollar-loan',
    );
    expect(await entries.addPayment(id, PAY, price(2, '2026-01-01', 20, usd))).toBeNull();
    expect(only(library).product.format).toBe(4);
    expect(await entries.editPayment(id, PAY, { ...PAY, loan })).toBe('dollar-loan');
    expect(paymentInput(only(library).product.payments?.[0]).loan.balance).toBe('');
    // 契約でないものには、画面の欄がなくても、保存で断る
    await library.edit().save({ ...newInput('car', TODAY), name: '架空の車' });
    await flush(library);
    const car = library.state().entries.find(({ product }) => product.name === '架空の車');
    expect(await entries.addPayment(car?.id ?? '', PAY, price(3, '2026-01-01', 20, usd))).toBe(
      'invalid',
    );
  });
});
