// 値段の間引き (docs/assets.md)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { editedByAgent, uncheckedItems } from './agent-mark.ts';
import { setQuote } from './asset-record.ts';
import { addDays, addMonths } from './calendar-date.ts';
import { MAX_QUOTES, type Quote } from './product.ts';
import { quotesWithin } from './quote-limit.ts';
import { date, stock } from './test-support.ts';

const last = date('2026-12-28');
const quoteOn = (on: Quote['on']): Quote => ({ on, price: 100, checkedAt: 1 });
/** 新しいほうから `count` 日分。並びは新しい順 */
const daily = (count: number) =>
  Array.from({ length: count }, (_, index) => quoteOn(addDays(last, -index)));
const daysOf = (quotes: readonly Quote[]) => quotes.map(({ on }) => on);

describe('値段の間引き', () => {
  it('40 までは、そのまま残す', () => {
    expect(quotesWithin(daily(MAX_QUOTES))).toEqual(daily(MAX_QUOTES).reverse());
  });

  it('超えたら、直近の 10 個のほかは、月ごとの最後の 1 個だけを残す', () => {
    const kept = quotesWithin(daily(80));
    expect(daysOf(kept)).toEqual([...['2026-10-31', '2026-11-30'], ...daysOf(daily(10)).reverse()]);
    // 並びの順では変わらず、もう一度間引いても同じ
    expect(quotesWithin(daily(80).reverse())).toEqual(kept);
    expect(quotesWithin(kept)).toEqual(kept);
  });

  it('それでも超えれば、古い月から外す', () => {
    const monthly = Array.from({ length: 60 }, (_, index) => quoteOn(addMonths(last, -index)));
    expect(quotesWithin(monthly)).toEqual(monthly.slice(0, MAX_QUOTES).reverse());
  });

  it('新しい画面がもう 40 を超えていれば、その数までは残す', () => {
    const quotes = daily(50);
    expect(quotesWithin(quotes, { quotes })).toHaveLength(50);
  });

  it('足しても、すぐに外れる古い日付は断る', () => {
    const monthly = Array.from({ length: 40 }, (_, index) => quoteOn(addMonths(last, -index)));
    const full = { ...stock, quotes: monthly };
    expect(setQuote(full, quoteOn(date('2020-01-01')), 5)).toBe('too-old');
    expect(setQuote(full, quoteOn(addDays(last, 1)), 5)).toMatchObject({ kind: 'asset' });
  });

  it('間引いたものは、エージェントが消したことにしない。消したものは、消したことにする', () => {
    const full = { ...stock, quotes: daily(MAX_QUOTES) };
    const added = setQuote(full, quoteOn(addDays(last, 1)), 5);
    if (typeof added === 'string') throw new Error(added);
    expect(uncheckedItems(editedByAgent(full, added, '架空', 5))).toEqual(['quote:2026-12-29']);
    const removed = { ...full, quotes: full.quotes.slice(1) };
    expect(uncheckedItems(editedByAgent(full, removed, '架空', 5))).toEqual([
      'quote:2026-12-28',
      'ask:quote:2026-12-28',
    ]);
  });
});
