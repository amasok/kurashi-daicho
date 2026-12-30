// 値段の記録と、銘柄の記録との合わせ方 (docs/assets.md の「値段の記録」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import { canChangeCurrency } from './asset-record.ts';
import { latestQuote } from './asset.ts';
import { parseProduct as parsePrevious } from './before-place.fixture.ts';
import { addDays, addMonths, type CalendarDate } from './calendar-date.ts';
import { mergeProducts } from './merge.ts';
import {
  countPrices,
  goneWithin,
  newPriceSheet,
  type PriceSheet,
  priceUnit,
  readPriceSheet,
  removeShownQuote,
  setShownQuote,
  sheetCheckedAt,
  type SheetPrice,
  withSheetPrices,
  withSheets,
  withShownQuotes,
} from './price-sheet.ts';
import { MAX_LIVE_RECORD_BYTES, parseProduct, type Product, type Quote } from './product.ts';
import { sealedBytes } from './record-input.ts';
import { date, dollar, fund, gold, id, stock, without } from './test-support.ts';

const ID = 'a0000000-0000-4000-8000-000000000001';
const TODAY = date('2026-12-30');
const NOW = Date.UTC(2026, 11, 30, 3);
const HOUR = 60 * 60_000;
const AGENT = { name: '架空のエージェント' };

const plain: Product = without(stock, 'quotes');
const quoteOf = (price: number, on: CalendarDate = TODAY, checkedAt = NOW): Quote => ({
  ...{ on, price, checkedAt },
});
const unitOf = (product: Product): string => priceUnit(product.asset) ?? '';
function put(
  sheet: PriceSheet,
  quote: Quote,
  { id = ID, unit = unitOf(plain), agent = AGENT }: Partial<SheetPrice> & { agent?: object } = {},
): PriceSheet {
  const next = withSheetPrices(sheet, [{ id, unit, quote }], agent as typeof AGENT, NOW);
  if (!next) throw new Error('収まらない');
  expect(readPriceSheet(JSON.parse(JSON.stringify(next)))).toEqual(next);
  return next;
}
const sheetOf = (...quotes: Quote[]): PriceSheet =>
  quotes.reduce((sheet, quote) => put(sheet, quote), newPriceSheet(2026, NOW));
const show = (product: Product, ...sheets: PriceSheet[]) => withSheets(product, [ID], sheets);
function done(changed: Product | string): Product {
  if (typeof changed === 'string') throw new Error(changed);
  expect(parseProduct(JSON.stringify(changed)).status).toBe('editable');
  return changed;
}

describe('値段の記録の形', () => {
  it('前の画面でも、いまの画面でも、製品としては直せない', () => {
    const json = JSON.stringify(sheetOf(quoteOf(2700)));
    for (const parse of [parsePrevious, parseProduct]) {
      expect(parse(json)).toMatchObject({ status: 'newer', product: { kind: 'prices' } });
    }
  });

  it('形の合わないものと、もっと新しい形は読まない', () => {
    const sheet = sheetOf(quoteOf(2700));
    for (const part of [
      { format: 4 },
      { kind: 'asset' },
      { agents: [{}] },
      { prices: { [ID]: { unit: 'jpy 1', quotes: [[1, '2']] } } },
      { prices: [] },
      { year: -1 },
    ]) {
      expect(readPriceSheet({ ...sheet, ...part })).toBeUndefined();
    }
  });

  it('細工した日付・値段・時刻は、その 1 つだけを使わない', () => {
    const sheet = {
      ...sheetOf(),
      prices: {
        [ID]: {
          unit: 'jpy 1',
          quotes: [
            [261399, 1, 0],
            [261228, 1.23456, 0],
            [261229, 5, 1e300],
            [261230, 2700, 5],
          ] as [number, number, number][],
        },
      },
    };
    expect(readPriceSheet(sheet)).toBeDefined();
    expect(show(plain, sheet).quotes).toEqual([
      { on: TODAY, price: 2700, checkedAt: Date.parse('2026-12-29T15:00:05Z') },
    ]);
  });

  it('いちばん長い値段が 50 銘柄 1 年分並んでも、上限に収まり、新しいほうが残る', () => {
    let sheet = newPriceSheet(2026, NOW);
    const ids = Array.from({ length: 50 }, (_, index) => id(index));
    const days = Array.from({ length: 22 }, (_, index) => addDays(TODAY, index - 21));
    const months = Array.from({ length: 24 }, (_, index) => addMonths(TODAY, index - 25));
    for (const [index, on] of [...months, ...days].entries()) {
      const agent = { name: '長'.repeat(50), by: `${ID.slice(0, 34)}${String(10 + (index % 12))}` };
      const next = withSheetPrices(
        sheet,
        ids.map((id) => ({ id, unit: 'jpy 10000', quote: quoteOf(999_999_998.1234 - index, on) })),
        agent,
        NOW,
      );
      if (!next) throw new Error('収まらない');
      sheet = next;
    }
    expect(countPrices(sheet)).toBe(50);
    expect(sealedBytes(sheet)).toBeLessThanOrEqual(MAX_LIVE_RECORD_BYTES);
    const { quotes = [] } = withSheets({ ...plain, asset: { type: 'fund' } }, ids.slice(0, 1), [
      sheet,
    ]);
    expect(quotes.at(-1)?.on).toBe(TODAY);
    expect(quotes.length).toBeGreaterThanOrEqual(12);
  });

  it('同じ日は置き換え、エージェントは 8 まで覚え、使わなくなったものは外す', () => {
    let sheet = sheetOf(quoteOf(1), quoteOf(2));
    expect(show(plain, sheet).quotes).toHaveLength(1);
    for (let index = 0; index < 10; index += 1) {
      sheet = put(sheet, quoteOf(3), {
        id: `id-${String(index)}`,
        agent: { name: `名${String(index)}` },
      });
    }
    expect(sheet.agents).toHaveLength(8);
    expect(withSheets(plain, ['id-9'], [sheet]).agent?.name).toBe('AI のエージェント');
    expect(withSheets(plain, ['id-3'], [sheet]).agent?.name).toBe('名3');
    sheet = put(sheet, quoteOf(4), { id: 'id-3', agent: { name: '名0' } });
    expect(sheet.agents.map(({ name }) => name)).not.toContain('名3');
    expect(withSheets(plain, ['id-6'], [sheet]).agent?.name).toBe('名6');
  });
});

describe('withSheets', () => {
  it('前からの値段と合わせ、エージェントの入れた値段に印を付ける', () => {
    const old = { ...plain, quotes: [quoteOf(2650, date('2026-12-28'), NOW - 48 * HOUR)] };
    const shown = show(old, sheetOf(quoteOf(2700)));
    expect(shown.quotes?.map(({ on, price }) => [on, price])).toEqual([
      ['2026-12-28', 2650],
      [TODAY, 2700],
    ]);
    expect(shown.agent).toEqual({
      ...{ ...AGENT, at: NOW, action: 'edited', unchecked: [`quote:${TODAY}`] },
    });
    expect(old.quotes).toHaveLength(1);
  });

  it('合わせるものがなければ、同じ記録を返す', () => {
    expect(show(plain)).toBe(plain);
    expect(show(plain, put(newPriceSheet(2026, NOW), quoteOf(1), { id: 'ほか' }))).toBe(plain);
    const later = { ...plain, quotes: [quoteOf(9, TODAY, NOW + 1)] };
    expect(show(later, sheetOf(quoteOf(8)))).toBe(later);
  });

  it('同じ日は、後で確かめたほう。値段が同じなら、時刻だけが進み、印は付かない', () => {
    const own = { ...plain, quotes: [quoteOf(2700, TODAY, NOW - HOUR)] };
    const shown = show(own, sheetOf(quoteOf(2700)));
    expect(shown.quotes).toEqual([quoteOf(2700)]);
    expect(shown.agent).toBeUndefined();
    expect(show(own, sheetOf(quoteOf(2800))).agent?.unchecked).toEqual([`quote:${TODAY}`]);
  });

  it('通貨か単位が違うものは使わず、次に書くと入れ替わる', () => {
    const sheet = sheetOf(quoteOf(2700));
    const usd: Product = { ...without(dollar, 'quotes') };
    for (const product of [usd, { ...without(fund, 'quotes') }, { ...without(gold, 'quotes') }]) {
      expect(show(product, sheet)).toBe(product);
    }
    const replaced = put(sheet, quoteOf(18.5), { unit: unitOf(usd) });
    expect(show(usd, replaced).quotes).toEqual([quoteOf(18.5)]);
    expect(show(plain, replaced)).toBe(plain);
  });

  it('個人向け国債と、知らない通貨には使わない', () => {
    const bond = { rate: 1, months: [6], maturesOn: TODAY, retail: true };
    expect(priceUnit({ type: 'bond', bond })).toBeUndefined();
    expect(priceUnit({ type: 'stock-foreign', currency: 'eur' as 'usd' })).toBeUndefined();
    expect(priceUnit(undefined)).toBeUndefined();
  });

  it('年の違う記録も合わせ、並びによらず同じものになる', () => {
    const sheets = [
      sheetOf(quoteOf(1, date('2025-12-29')), quoteOf(2)),
      sheetOf(quoteOf(3, TODAY, NOW + 1000)),
    ] as const;
    const shown = show(plain, ...sheets);
    expect(shown.quotes?.map(({ price }) => price)).toEqual([1, 3]);
    expect(show(plain, sheets[1], sheets[0])).toEqual(shown);
  });

  it('値段が見えていれば、通貨は替えられない', () => {
    const product: Product = { ...plain, lots: [{ id: '000000000001', quantity: 1 }] };
    expect(canChangeCurrency(product, 'usd')).toBe(true);
    expect(canChangeCurrency(show(product, sheetOf(quoteOf(1))), 'usd')).toBe(false);
  });
});

describe('人が直す', () => {
  const sheet = sheetOf(quoteOf(2700, date('2026-12-29'), NOW - HOUR), quoteOf(2800));
  const shown = show(plain, sheet);

  it('消したものは戻らず、その後にエージェントが入れ直せば見える', () => {
    // 端末の時計が遅れていても、消えたまま
    const removed = done(removeShownQuote(plain, shown, TODAY, NOW - 5 * HOUR));
    expect(show(removed, sheet).quotes?.map(({ price }) => price)).toEqual([2700]);
    const checkedAt = sheetCheckedAt(show(removed, sheet), TODAY, NOW) ?? 0;
    const again = put(sheet, quoteOf(2900, TODAY, checkedAt));
    expect(latestQuote(show(removed, again), TODAY)?.price).toBe(2900);
  });

  it('同じ日を直すと、時計が遅れていても、直したものが見える', () => {
    const changed = done(
      setShownQuote(plain, shown, quoteOf(3000, TODAY, NOW - 5 * HOUR), NOW - 5 * HOUR, TODAY),
    );
    expect(latestQuote(show(changed, sheet), TODAY)?.price).toBe(3000);
    expect(show(changed, sheet).agent?.unchecked).toEqual(['quote:2026-12-29']);
  });

  it('日付を直すと、前の日付のものは消える', () => {
    const day = date('2026-12-27');
    const changed = done(setShownQuote(plain, shown, quoteOf(2800, day, NOW), NOW, TODAY));
    expect(show(changed, sheet).quotes?.map(({ on }) => on)).toEqual([day, '2026-12-29']);
    expect(setShownQuote(plain, shown, quoteOf(1, day), NOW, date('2026-12-01'))).toBe('changed');
  });

  it('値段の記録と同じか、後のものが銘柄の記録にあっても、消したものと日付を直したものは戻らない', () => {
    const day = date('2026-12-27');
    for (const own of [quoteOf(2800), quoteOf(2850, TODAY, NOW + HOUR)]) {
      const product = { ...plain, quotes: [own] };
      const sheet = sheetOf(quoteOf(2800));
      expect(show(product, sheet)).toBe(product);
      const removed = done(removeShownQuote(product, product, TODAY, NOW - HOUR));
      expect(show(removed, sheet).quotes).toBeUndefined();
      const moved = done(setShownQuote(product, product, quoteOf(2800, day), NOW, TODAY));
      expect(show(moved, sheet).quotes?.map(({ on }) => on)).toEqual([day]);
    }
  });

  it('消した日に、遅れた時計で入れ直しても、消した印より後になる', () => {
    const removed = done(removeShownQuote(plain, shown, TODAY, NOW));
    const again = done(setShownQuote(removed, removed, quoteOf(3100, TODAY, 1), 1));
    expect(show(again, sheet).quotes?.at(-1)).toEqual(quoteOf(3100, TODAY, NOW + 1));
  });

  it('写すと、値段も印もそのまま残る', () => {
    const copied = done(withShownQuotes(plain, shown));
    expect(show(copied, sheet)).toEqual(copied);
    expect(copied.quotes).toHaveLength(2);
    expect(copied.agent?.unchecked).toHaveLength(2);
    expect(withShownQuotes(plain, plain)).toBe(plain);
  });

  it('先の時刻のものがあれば、書いても見えないので断る', () => {
    const ahead = { ...plain, quotes: [quoteOf(1, TODAY, NOW + 2 * HOUR)] };
    expect(sheetCheckedAt(ahead, TODAY, NOW)).toBeUndefined();
    expect(
      sheetCheckedAt({ quotesGone: [{ on: TODAY, at: NOW + 2 * HOUR }] }, TODAY, NOW),
    ).toBeUndefined();
    expect(sheetCheckedAt(plain, TODAY, NOW)).toBe(NOW);
  });
});

describe('細工した値段の記録', () => {
  const sheet = sheetOf(quoteOf(2800));
  const [day = 0, price = 0] = sheet.prices[ID]?.quotes[0] ?? [];
  const checked = (seconds: number) => ({
    ...sheet,
    prices: { [ID]: { ...sheet.prices[ID], quotes: [[day, price, seconds]] } },
  });

  it.each([
    ['長すぎる名前', { ...sheet, agents: [{ name: 'あ'.repeat(500) }] }, 2800],
    ['空の名前', { ...sheet, agents: [{ name: '', by: '' }] }, 2800],
    ['壊れた文字', { ...sheet, agents: [{ name: '\ud800', by: '\ud800' }] }, 2800],
    ['小数の時刻', checked(5.00001), undefined],
    ['大きすぎる時刻', checked(Infinity), undefined],
  ] as const)('%s を写しても、資産の記録は読めるまま', (_name, broken, expected) => {
    const read = readPriceSheet(broken) ?? expect.fail();
    const shown = show(plain, read);
    expect(shown.quotes?.[0]?.price).toBe(expected);
    const copied = withShownQuotes(plain, shown);
    expect(parseProduct(JSON.stringify(copied)).status).toBe('editable');
    expect(copied.quotes?.[0]?.price).toBe(expected);
  });

  it('記録として読めない形は、写さない', () => {
    const shown = { ...plain, quotes: [{ ...quoteOf(1), checkedAt: 0.5 }] };
    expect(withShownQuotes(plain, shown)).toBe(plain);
  });
});

describe('2 台の分を合わせる', () => {
  it('消した印が 40 あっても、いま消した古い日付の印は残る', () => {
    const quotesGone = Array.from({ length: 40 }, (_, index) => ({
      ...{ on: addDays(TODAY, -index), at: index },
    }));
    const old = date('2026-01-05');
    const product = { ...plain, quotesGone, quotes: [quoteOf(5, old)] };
    const removed = done(removeShownQuote(product, product, old, NOW));
    expect(removed.quotesGone).toHaveLength(40);
    expect(removed.quotesGone?.[0]).toEqual({ on: old, at: NOW });
  });

  it('消したことを知らない側の値段は戻さず、消した後に入れ直したものと、消した側が入れ直したものは残す', () => {
    const gone = { ...plain, quotesGone: [{ on: TODAY, at: NOW }] };
    const merged = (mine: Product, theirs: Product) => {
      const result = mergeProducts({ base: plain, mine, theirs });
      return result.status === 'merged' ? result.product.quotes : result.status;
    };
    const having = (product: Product, at: number) => ({
      ...product,
      quotes: [quoteOf(1, TODAY, at)],
    });
    for (const [side, kept] of [
      [having(plain, NOW), false],
      [having(plain, NOW + 1), true],
    ] as const) {
      expect(merged(gone, side)?.length).toBe(kept ? 1 : undefined);
      expect(merged(side, gone)?.length).toBe(kept ? 1 : undefined);
    }
    // 先の時刻の印があっても、知った上で入れ直したもの
    expect(merged(having(gone, NOW - 1), plain)).toHaveLength(1);
  });

  it('どちらの消した印も残し、同じ日は後のほうを取り、40 で古い日付から外す', () => {
    const gone = (on: string, at: number) => ({ on: date(on), at });
    const merged = mergeProducts({
      base: plain,
      mine: { ...plain, quotesGone: [gone('2026-12-28', 5), gone('2026-12-29', 1)] },
      theirs: { ...plain, quotesGone: [gone('2026-12-28', 3), gone('2026-12-30', 2)] },
    });
    expect(merged).toMatchObject({
      status: 'merged',
      product: {
        quotesGone: [gone('2026-12-28', 5), gone('2026-12-29', 1), gone('2026-12-30', 2)],
      },
    });
    const many = Array.from({ length: 45 }, (_, index) => ({ on: addDays(TODAY, -index), at: 1 }));
    expect(goneWithin(many)).toHaveLength(40);
    expect(goneWithin(many).at(-1)?.on).toBe(TODAY);
  });
});
