// ローンの入力と、重なりの画面を、壊しにいくテスト。名前と金額は架空のもの
import {
  mergeProducts,
  parseCalendarDate,
  type Payment,
  type Product,
} from '@torisetsu/domain/library';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  type LoanInput,
  paymentInput,
  paymentMistake,
  toPayment,
} from '../src/contexts/library/application/entry-input.ts';
import { parseRate } from '../src/contexts/library/application/price.ts';
import { HiddenAmountsProvider } from '../src/contexts/library/ui/amount.tsx';
import { sideText } from '../src/contexts/library/ui/messages.ts';
import { OverlapPicker } from '../src/contexts/library/ui/overlap.tsx';

const date = (text: string) => parseCalendarDate(text) ?? expect.fail(text);
const TODAY = date('2026-12-29');
const ID = '00000000-0000-4000-8000-000000000001';
const full: LoanInput = { balance: '1000', on: '2026-12-29', rate: '1' };
const inputOf = (loan: Partial<LoanInput>, payment?: Payment) => ({
  ...paymentInput(payment),
  name: '架空のローン',
  loan: { ...paymentInput(payment).loan, ...loan },
});

describe('入力', () => {
  it.each([
    '%',
    '1%%',
    '0x10',
    '+1',
    '1 000',
    'Infinity',
    'NaN',
    '9'.repeat(10_000),
    `1.${'0'.repeat(10_000)}`,
    `1${' '.repeat(100_000)}a`,
  ])('金利に読めないもの (%#)', (text) => {
    expect(parseRate(text)).toBeUndefined();
  });

  it.each<[Partial<LoanInput>, string]>([
    [{ balance: '-1' }, 'balance'],
    [{ balance: '1e9' }, 'balance'],
    [{ balance: '1.5' }, 'balance'],
    [{ balance: '9'.repeat(10_000) }, 'balance'],
    [{ on: '1899-12-31' }, 'balanceOn'],
    [{ on: '2026-02-29' }, 'balanceOn'],
    [{ on: '2999-01-01' }, 'balanceOn'],
    [{ rate: '100.001' }, 'rate'],
  ])('%#: その欄を直してもらう', (part, mistake) => {
    const input = inputOf({ ...full, ...part });
    expect(paymentMistake(input, TODAY)).toBe(mistake);
    expect(toPayment(ID, input, TODAY)).toBeNull();
  });

  it('残高 0 と、残高の日が今日と 1900 年は入れられる', () => {
    for (const part of [{ balance: '0', rate: '0' }, { on: '1900-01-01' }]) {
      expect(paymentMistake(inputOf({ ...full, ...part }), TODAY)).toBeNull();
    }
  });

  it('全角の空白だけにしても消える', () => {
    const seen: Payment = {
      ...{ id: ID, name: '架空のローン' },
      loan: { balance: 1, on: TODAY, rate: 1 },
    };
    const input = inputOf({ balance: '　', on: '', rate: ' ' }, seen);
    expect(toPayment(ID, input, TODAY, seen)).not.toHaveProperty('loan');
  });
});

describe('重なり', () => {
  const BASE: Product = {
    ...{ format: 1, name: '架空の家', kind: 'home', warranties: [], documents: [], editedAt: 0 },
    payments: [{ id: ID, name: '架空のローン' }],
  };
  const withBalance = (balance: number): Product => ({
    ...BASE,
    payments: [{ id: ID, name: '架空のローン', loan: { balance, on: TODAY, rate: 1235 } }],
  });
  const [mine, theirs] = [withBalance(12_345_678), withBalance(23_456_789)];
  const merged = mergeProducts({ base: BASE, mine, theirs });
  if (merged.status !== 'conflicted') throw new Error('重なっていない');

  it('残高・日・金利を見せ、金額を隠すと残高は出さない', () => {
    const [conflict = expect.fail('なし')] = merged.conflicts;
    expect(sideText(conflict, 'mine', mine, theirs)).toBe(
      '架空のローン\nローンの残高 12,345,678円（2026年12月29日）、金利 年 1.235%',
    );
    const hidden = sideText(conflict, 'mine', mine, theirs, true);
    expect(hidden).toContain('•••円');
    expect(hidden).not.toMatch(/12,?345,?678/);
  });

  // 不具合: `showsAmount` に `payment` がなく、隠していても、同じに見える 2 つから選べる
  it('金額を隠している間は、残高だけの違いを選ばせない', () => {
    const overlap = {
      ...{ origin: 'device' as const, mine, theirs },
      ...{ conflicts: merged.conflicts, seen: '1' },
    };
    const picker = createElement(OverlapPicker, {
      overlap,
      onBack: () => undefined,
      onChoose: () => Promise.resolve(null),
    });
    const html = renderToStaticMarkup(
      createElement(HiddenAmountsProvider, { value: true }, picker),
    );
    expect(html).not.toMatch(/12,345,678|23,456,789/);
    expect(html).toContain('選ぶ間だけ金額を見る');
  });
});
