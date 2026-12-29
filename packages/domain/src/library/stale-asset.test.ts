// 調べ直す資産の見分け方と、確かめた時刻だけの違いの扱い (docs/assets.md の「エージェント」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import type { CalendarDate } from './calendar-date.ts';
import { setDividends } from './dividend-record.ts';
import { changedItems } from './items.ts';
import { mergeProducts } from './merge.ts';
import type { Asset, Dividend, Product } from './product.ts';
import { needsQuotes, staleItemsOf } from './stale-asset.ts';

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
