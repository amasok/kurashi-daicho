// 支払いの内訳の入力・重なりの画面・書き出し。名前は架空のもの
import type { Conflict, Payment, PaymentItem, Product } from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  enteredTotal,
  itemField,
  paymentInput,
  paymentMistake,
  toPayment,
  toPriceEntry,
} from '../src/contexts/library/application/entry-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { shorteningText, showsAmount, sideText } from '../src/contexts/library/ui/messages.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  input,
  newAccount,
  only,
} from './support/library.ts';

const TODAY = '2026-12-27';
const [A, B] = ['00000000000a', '00000000000b'];
const PAYMENT = '11111111-1111-4111-8111-111111111111';
const swim: PaymentItem = { id: A, name: '水泳教室', amount: 6000 };
const plan: PaymentItem = { id: B, name: '追加プラン' };
const payment: Payment = { id: PAYMENT, name: '月額', items: [swim, plan] };
const row = (id: string, name: string, amount = '') => ({ id, name, amount });
const entered = (...items: ReturnType<typeof row>[]) => ({ ...paymentInput(payment), items });

describe('入力', () => {
  it('入れて、直して、空にできる。空の行は、ないものとする', () => {
    expect(toPayment(PAYMENT, paymentInput(payment), payment)).toEqual(payment);
    const made = toPayment(PAYMENT, entered(row(A, ' 水泳教室 ', '６,０００円'), row(B, ' ', '')));
    expect(made).toEqual({ ...payment, items: [swim] });
    expect(toPayment(PAYMENT, entered(row(A, '')), payment)).toEqual({ id: PAYMENT, name: '月額' });
  });

  it('知らない項目と、前から入っている長い名前・範囲の外の金額は、触らなければ残す', () => {
    const odd = { id: A, name: '長'.repeat(60), amount: -5, later: 1 };
    const seen = { ...payment, items: [odd, plan] };
    expect(toPayment(PAYMENT, paymentInput(seen), seen)).toEqual(seen);
    const renamed = entered(row(A, '短い', '-5'));
    expect(toPayment(PAYMENT, renamed, seen)?.items).toEqual([{ ...odd, name: '短い' }]);
    const emptied = entered(row(A, '短い', ''));
    expect(toPayment(PAYMENT, emptied, seen)?.items).toEqual([{ id: A, name: '短い', later: 1 }]);
    const priced = entered(row(A, '短い', '-6'));
    expect(paymentMistake(priced, seen)).toBe(itemField('amount', A));
  });

  it.each([
    ['名前がない', row(B, '', '100'), 'name'],
    ['名前が長い', row(B, 'あ'.repeat(41)), 'name'],
    ['金額が数でない', row(B, 'a', '百円'), 'amount'],
    ['金額が大きすぎる', row(B, 'a', '1000000000'), 'amount'],
    ['金額が負', row(B, 'a', '-1'), 'amount'],
  ] as const)('%s ものは断り、その欄を指す', (_name, wrong, part) => {
    const all = entered(row(A, 'a'), wrong);
    expect(paymentMistake(all)).toBe(itemField(part, B));
    expect(toPayment(PAYMENT, all)).toBeNull();
  });

  it('10 個まで', () => {
    const rows = (count: number) =>
      Array.from({ length: count }, (_, index) => row(`${A}${String(index)}`, 'a'));
    expect(toPayment(PAYMENT, entered(...rows(10)))?.items).toHaveLength(10);
    expect(toPayment(PAYMENT, entered(...rows(11)))).toBeNull();
  });

  it('合計は、全部に金額があって、金額の欄に入れられるときだけ', () => {
    expect(enteredTotal([row(A, 'a', '6000'), row(B, 'b', '2,000円'), row('c', '')])).toBe(8000);
    expect(enteredTotal([])).toBeUndefined();
    expect(enteredTotal([row(A, 'a', '6000'), row(B, 'b')])).toBeUndefined();
    expect(enteredTotal([row(A, 'a', '6000'), row(B, 'b', 'x')])).toBeUndefined();
    expect(enteredTotal([row(A, 'a', '999999999'), row(B, 'b', '1')])).toBeUndefined();
  });
});

it('重なりの画面に、内訳の名前と金額を出し、金額を隠せる', () => {
  const conflict = {
    ...{ item: 'payment', key: `payment:${PAYMENT}` },
    ...{ mine: payment, theirs: { ...payment, items: [plan] } },
  } as unknown as Conflict;
  expect(sideText(conflict, 'mine')).toBe('月額\n内訳 水泳教室 6,000円\n内訳 追加プラン');
  expect(sideText(conflict, 'mine', {}, {}, true)).toBe(
    '月額\n内訳 水泳教室 •••円\n内訳 追加プラン',
  );
  expect(showsAmount(conflict)).toBe(true);
  expect(showsAmount({ ...conflict, mine: undefined } as Conflict)).toBe(false);
});

it('大きすぎるとき、内訳がいちばん場所を取っていれば、それを示す', () => {
  const items = Array.from({ length: 10 }, () => ({ ...swim, name: '長'.repeat(40) }));
  const large = { warranties: [], payments: [{ items }] };
  expect(shorteningText(large)).toContain('内訳');
  expect(shorteningText({ ...large, note: 'あ'.repeat(2000) })).toContain('メモ');
});

describe('端末', () => {
  let server: FakeLibraryServer;
  let hanako: LibraryAccount;
  let library: Library;
  beforeEach(async () => {
    server = new FakeLibraryServer();
    hanako = await newAccount('hanako');
    library = await new FakeDevice(server, ['hanako']).open(hanako);
  });

  it('足して、直して、ほかの端末に届き、書き出しにも入る', async () => {
    const editor = library.edit();
    await editor.save(input({ kind: 'contract', name: '架空のスポーツクラブ', warranties: [] }));
    const { id } = only(library);
    const price = toPriceEntry('22222222-2222-4222-8222-222222222222', PAYMENT, {
      ...{ amount: '9000', every: 1, on: TODAY },
    });
    if (!price) throw new Error('金額がない');
    expect(await library.entries.addPayment(id, payment, price)).toBeNull();
    const edited = { ...payment, items: [{ ...swim, amount: 6500 }, plan] };
    expect(await library.entries.editPayment(id, payment, edited)).toBeNull();
    // 見せていた内訳が古ければ、上書きしない
    expect(await library.entries.editPayment(id, payment, payment)).toBe('changed');
    await flush(library);
    const other = await new FakeDevice(server, ['hanako']).open(hanako);
    await flush(other);
    const product = only(other).product as Product;
    expect(product.payments).toEqual([edited]);
    const { csv, json } = await exportedBy(library.exportAll());
    expect(csv).toContain('月額 9000 円 (1 か月ごと) 内訳: 水泳教室 6500 円、追加プラン');
    expect(JSON.stringify(json)).toContain('追加プラン');
  });
});
