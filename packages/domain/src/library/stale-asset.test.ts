// 調べ直す資産の見分け方と、確かめた時刻だけの違いの扱い (docs/assets.md の「エージェント」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import type { CalendarDate } from './calendar-date.ts';
import { setDividends } from './dividend-record.ts';
import { changedItems } from './items.ts';
import { mergeProducts } from './merge.ts';
import type { Asset, Dividend, Product } from './product.ts';
import { lastHoldBefore, monthsWithoutHold, needsQuotes, staleItemsOf } from './stale-asset.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 26, 3);
const TODAY = '2026-12-26' as CalendarDate;
const day = (text: string) => text as CalendarDate;
const STOCK: Asset = { type: 'stock-jp', profile: { text: '車', on: TODAY } };
const dividend = (fields: Partial<Dividend> = {}): Dividend => ({
  ...{ id: '000000000002', amount: 45, month: 6, checkedAt: NOW },
  ...fields,
});
const product = (fields: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: STOCK, lots: [{ id: '000000000001', quantity: 100 }] },
  ...{ quotes: [{ on: TODAY, price: 100, checkedAt: NOW }], dividends: [dividend()] },
  ...fields,
});
const staleOf = (fields: Partial<Product>) => staleItemsOf(product(fields), NOW, TODAY);

describe('調べ直すもの', () => {
  it('配当と会社のことは、30 日たつまで新しい', () => {
    expect(staleOf({})).toEqual([]);
    const old = (days: number) => ({ dividends: [dividend({ checkedAt: NOW - days * DAY })] });
    expect([staleOf(old(29)), staleOf(old(30))]).toEqual([[], ['dividends']]);
    const written = (on: string) => ({ asset: { ...STOCK, profile: { text: '車', on: day(on) } } });
    expect(staleOf(written('2026-11-27'))).toEqual([]);
    expect(staleOf(written('2026-11-26'))).toEqual(['profile']);
  });

  it('30 日より先の時刻は、進んだ時計で入れたものとして、古いとみなす', () => {
    expect(staleOf({ dividends: [dividend({ checkedAt: NOW + 30 * DAY })] })).toEqual([
      'dividends',
    ]);
  });

  it('「いつまで持つか」の日が過ぎたら、30 日を待たずに 1 度だけ古くなる', () => {
    const DAY_END = Date.UTC(2026, 11, 20, 15);
    const on = (today: string, checkedAt: number, now = NOW) =>
      staleItemsOf(
        product({ dividends: [dividend({ month: 3, holdUntil: '12-20', checkedAt })] }),
        now,
        day(today),
      ).includes('dividends');
    // その日のうちは、まだもらえるかが決まらない
    expect(on('2026-12-20', DAY_END - DAY)).toBe(false);
    expect(on('2026-12-21', DAY_END - DAY)).toBe(true);
    // 日本の日付で決める。その日に確かめても、過ぎたらもう一度確かめる
    expect([on('2026-12-26', DAY_END - 1), on('2026-12-26', DAY_END)]).toEqual([true, false]);
    const later = Date.UTC(2027, 11, 20, 3);
    expect(on('2027-12-20', later - DAY, later)).toBe(false);
    expect(on('2027-12-21', later - DAY, later + DAY)).toBe(true);
  });

  it('前の「いつまで持つか」を、年をまたいで求める。2 月 29 日は、うるう年でなければ 28 日', () => {
    const before = (holdUntil: string | undefined, on: string) =>
      lastHoldBefore({ ...(holdUntil !== undefined && { holdUntil }) }, day(on));
    expect(before('12-28', '2026-03-01')).toBe('2025-12-28');
    expect([before('03-29', '2026-03-29'), before('03-29', '2026-03-30')]).toEqual([
      ...['2025-03-29', '2026-03-29'],
    ]);
    expect([before('02-29', '2026-03-01'), before('02-29', '2028-03-01')]).toEqual([
      ...['2026-02-28', '2028-02-29'],
    ]);
    expect([before(undefined, '2026-03-01'), before('13-40', '2026-03-01')]).toEqual([
      ...[undefined, undefined],
    ]);
  });

  it('「いつまで持つか」が空いている月は、株と ETF だけで数え、それだけでは古くしない', () => {
    const dividends = [dividend({ month: 12 }), dividend({ month: 6, holdUntil: '03-29' })];
    const of = (type: string) => monthsWithoutHold({ asset: { ...STOCK, type }, dividends });
    expect([of('stock-jp'), of('stock-foreign'), of('etf'), of('fund')]).toEqual([
      ...[[12], [12], [12], []],
    ]);
    expect(staleOf({ dividends })).toEqual([]);
  });

  it('配当がないものは、ないと確かめた時刻で決める', () => {
    const none = (dividendsCheckedAt?: number) =>
      staleOf({
        dividends: [],
        asset: { ...STOCK, ...(dividendsCheckedAt !== undefined && { dividendsCheckedAt }) },
      });
    expect([none(), none(NOW - 29 * DAY), none(NOW - 30 * DAY)]).toEqual([
      ...[['dividends'], [], ['dividends']],
    ]);
  });

  it('金は値段だけ。手放したもの・消したもの・持ち分のないもの・資産でないものにはない', () => {
    const bare = { quotes: [], dividends: [] };
    const lots = [{ id: '000000000001', quantity: 1, weight: 100 }];
    expect(staleOf({ ...bare, asset: { type: 'gold' }, lots })).toEqual(['price']);
    for (const fields of [
      { disposedOn: TODAY },
      { deletedAt: 1 },
      { lots: [] },
      { lots: [{ id: '000000000001', quantity: 0 }] },
      { kind: 'car' },
    ] as Partial<Product>[]) {
      expect([fields, staleOf({ ...bare, ...fields })]).toEqual([fields, []]);
    }
    expect([needsQuotes({}, TODAY), needsQuotes(product(), TODAY)]).toEqual([false, true]);
  });
});

describe('確かめた時刻', () => {
  it('予定を空にすると残し、入れると外す', () => {
    const none = setDividends(product(), { dividends: [], payoutRatio: undefined }, NOW);
    expect(none).toMatchObject({ asset: { dividendsCheckedAt: NOW } });
    if (typeof none === 'string') throw new Error(none);
    const again = setDividends(
      none,
      { dividends: [{ amount: 10, month: 3 }], payoutRatio: undefined },
      NOW + 1,
    );
    expect(again).toMatchObject({ dividends: [{ amount: 10 }], asset: STOCK });
    expect(again).not.toHaveProperty('asset.dividendsCheckedAt');
  });

  it('時刻だけの違いは、変わった項目に数えない', () => {
    const before = product();
    const checkedAt = NOW + DAY;
    const after = product({
      quotes: [{ on: TODAY, price: 100, checkedAt }],
      dividends: [dividend({ checkedAt })],
      asset: { ...STOCK, dividendsCheckedAt: checkedAt },
    });
    expect(changedItems(before, after)).toEqual([]);
    const dearer = product({ quotes: [{ on: TODAY, price: 101, checkedAt }] });
    expect(changedItems(before, dearer)).toEqual([`quote:${TODAY}`]);
  });

  it('片方が確かめただけなら、もう片方が直した中身を残し、人に聞かない', () => {
    const base = product();
    const checked = product({ asset: { ...STOCK, dividendsCheckedAt: NOW } });
    const edited = product({ asset: { ...STOCK, sector: '輸送用機器' } });
    for (const [mine, theirs] of [
      [checked, edited],
      [edited, checked],
    ] as const) {
      expect(mergeProducts({ base, mine, theirs })).toMatchObject({
        status: 'merged',
        product: { asset: { sector: '輸送用機器' } },
      });
    }
    const later = product({ asset: { ...STOCK, dividendsCheckedAt: NOW + 1 } });
    for (const [mine, theirs] of [
      [checked, later],
      [later, checked],
    ] as const) {
      expect(mergeProducts({ base, mine, theirs })).toMatchObject({
        product: { asset: { dividendsCheckedAt: NOW + 1 } },
      });
    }
  });
});
