// ドル建ての資産の、入力・合計・配当・書き出し (docs/assets.md の A-9 の段 2)。中身もレートも架空のもの
import {
  type Asset,
  type CalendarDate,
  type Lot,
  parseProduct,
  rateGaps,
  type Product,
  type Trade,
  type TradeSum,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it, vi } from 'vitest';
import {
  assetFields,
  currencyFor,
  lotFields,
  lotMistake,
  toLot,
  toQuote,
  withShownRate,
} from '../src/contexts/library/application/asset-input.ts';
import {
  estimatesIn,
  groupAssets,
  listAssets,
} from '../src/contexts/library/application/assets.ts';
import { missingLots } from '../src/contexts/library/application/missing.ts';
import { toDividendRecord } from '../src/contexts/library/application/dividend-input.ts';
import {
  comingMonths,
  dividendRows,
  highChoices,
  listYields,
} from '../src/contexts/library/application/dividends.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  parseUnitPrice,
  parseUsdRate,
  usdRateText,
} from '../src/contexts/library/application/price.ts';
import {
  applyInput,
  firstMistake,
  newInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import { rateTextOf, shownRate } from '../src/contexts/library/application/rate-input.ts';
import { opened } from '../src/contexts/library/application/shelf.ts';
import {
  previewTrade,
  toTrade,
  tradeFields,
  withShownTradeRate,
} from '../src/contexts/library/application/trade-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { dollarText, sideText, signedDollarText } from '../src/contexts/library/ui/messages.ts';
import { showRates } from '../src/contexts/rates/index.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const id = (number: number) => String(number).padStart(12, '0');
const RATES: readonly UsdRate[] = [
  { on: day('2026-01-05'), sen: 15_000 },
  { on: day('2026-01-09'), sen: 15_512 },
  { on: day('2026-12-28'), sen: 16_000 },
];
const DOLLAR: Asset = {
  ...{ type: 'stock-foreign', typeChosen: true, currency: 'usd', region: '日本' },
};
const YEN: Asset = { type: 'etf' };
const asset = (part: Partial<Product> = {}): Product => ({
  ...{ format: part.asset?.currency ? 2 : 1, kind: 'asset', name: 'あおぞら海外', asset: YEN },
  ...{ warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const lot = (number: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: id(number), quantity: 10 },
  ...part,
});
const quotes = (price: number) => [{ on: TODAY, price, checkedAt: 1 }];
const entry = (product: Product) =>
  ({
    ...{ id: product.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
    ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
  }) satisfies ProductEntry;
const trade = (number: number, part: Partial<Trade> = {}): Trade => ({
  ...{ id: id(100 + number), lotId: id(1), on: day('2026-01-09'), kind: 'buy', quantity: 10 },
  ...part,
});

describe('額とレートの読み方', () => {
  it('その通貨の印だけを受け付ける。ほかの通貨の印が付いた数を、取り違えて読まない', () => {
    for (const text of ['150.25', '$150.25', '＄１５０．２５', '$ 150.25', '150.25 ドル']) {
      expect(parseUnitPrice(text, 'usd'), text).toBe(150.25);
    }
    for (const text of ['¥150.25', '150.25円', '$', '$$1', '-1']) {
      expect(parseUnitPrice(text, 'usd'), text).toBeUndefined();
    }
    expect(parseUnitPrice('$150')).toBeUndefined();
    expect(parseUnitPrice('150ドル')).toBeUndefined();
    expect(parseUnitPrice('¥150')).toBe(150);
  });

  it('レートは、小数 2 桁までの円を、銭の整数にする', () => {
    expect(parseUsdRate('162.79')).toBe(16_279);
    expect(parseUsdRate('１６２．７円')).toBe(16_270);
    expect(parseUsdRate('20')).toBe(2000);
    expect(parseUsdRate('1000')).toBe(100_000);
    expect(parseUsdRate('1,000')).toBe(100_000);
    for (const text of ['', '19.99', '1000.01', '162.795', '16279', '-150', '$150', 'なし']) {
      expect(parseUsdRate(text), text).toBeUndefined();
    }
    for (const sen of [2000, 15_005, 16_279, 100_000]) {
      expect(parseUsdRate(usdRateText(sen))).toBe(sen);
    }
  });

  it('ドルは、セントまで出し、単価は 4 桁まで出す', () => {
    expect(dollarText(1500)).toBe('1,500ドル');
    expect(dollarText(150.5)).toBe('150.50ドル');
    expect(dollarText(0.1234)).toBe('0.1234ドル');
    expect(signedDollarText(-20.1)).toBe('-20.10ドル');
    expect(signedDollarText(20)).toBe('+20ドル');
    expect(signedDollarText(0)).toBe('0ドル');
  });
});

describe('買った日のレートの欄', () => {
  const text = (...args: Parameters<typeof shownRate>) => shownRate(...args).text;

  it('日付に合わせて入り、休みの日は前の営業日のもの。日付がないか、前すぎれば空', () => {
    expect(shownRate('kept', '2026-01-10', undefined, RATES)).toEqual({
      ...{ text: '155.12', found: { on: '2026-01-09', sen: 15_512 } },
    });
    expect(text('kept', '', undefined, RATES)).toBe('');
    expect(text('kept', '2026-03-01', undefined, RATES)).toBe('');
    expect(text('kept', '2026-01-09', undefined, [])).toBe('');
  });

  it('人が直したら、日付を替えても上書きしない。戻せば、また日付に合う', () => {
    const typed = { text: '151' };
    expect(text(typed, '2026-01-05', undefined, RATES)).toBe('151');
    expect(text(typed, '2026-01-09', undefined, RATES)).toBe('151');
    expect(text({ text: '' }, '2026-01-09', undefined, RATES)).toBe('');
    expect(text('auto', '2026-01-09', undefined, RATES)).toBe('155.12');
  });

  it('前に入れたものは、日付を替えたときだけ付いてくる。人が直してあれば残す', () => {
    const auto = { on: day('2026-01-05'), usdSen: 15_000 };
    expect(text('kept', '2026-01-05', auto, RATES)).toBe('150.00');
    expect(text('kept', '2026-01-09', auto, RATES)).toBe('155.12');
    const typed = { on: day('2026-01-05'), usdSen: 14_900 };
    expect(text('kept', '2026-01-09', typed, RATES)).toBe('149.00');
    expect(text('auto', '2026-01-05', typed, RATES)).toBe('150.00');
    // 後で公開の値が変わっても、日付を替えなければ、記録は変わらない
    expect(text('kept', '2026-01-05', typed, [])).toBe('149.00');
    // レートを読めなければ、前の日のものを、替えた日のものとして残さない
    expect(text('kept', '2026-01-09', typed, [])).toBe('');
  });

  it('レートのないまま残した持ち分は、開くと、その日のものが入る', () => {
    const before = { on: day('2026-01-05'), usdSen: undefined };
    expect(text('kept', '2026-01-05', before, RATES)).toBe('150.00');
  });
});

describe('持ち分と値段の入力', () => {
  const fields = (part = {}) => ({
    ...lotFields(),
    ...{ quantity: '10', cost: '$150.25', boughtOn: '2026-01-09' },
    ...part,
  });
  const read = (part = {}, before?: Lot, of = DOLLAR) => {
    const shown = withShownRate(fields(part), before, RATES);
    return lotMistake(shown, of, TODAY, before) ?? toLot(id(1), shown, of, before);
  };

  it('ドルの買値と、欄に出ているレートを残す', () => {
    expect(read()).toMatchObject({ quantity: 10, cost: 150.25, usdSen: 15_512 });
    expect(read({ usdRate: { text: '151.5' } })).toMatchObject({ usdSen: 15_150 });
    expect(read({ usdRate: { text: '' } })).toMatchObject({ usdSen: undefined });
    expect(read({ usdRate: { text: '15512' } })).toBe('usdRate');
    expect(read({ cost: '150円' })).toBe('cost');
  });

  it('円の持ち分には、レートを付けない', () => {
    expect(read({ cost: '24000', usdRate: { text: 'でたらめ' } }, undefined, YEN)).toMatchObject({
      ...{ cost: 24_000, usdSen: undefined },
    });
    expect(read({ cost: '$150' }, undefined, YEN)).toBe('cost');
  });

  it('範囲を外れたレートも、触らなければ残す', () => {
    const before = lot(1, { cost: 150, boughtOn: day('2026-01-09'), usdSen: 1 });
    const shown = withShownRate(lotFields(before), before, RATES);
    expect(rateTextOf(shown.usdRate)).toBe('0.01');
    expect(toLot(before.id, shown, DOLLAR, before)).toMatchObject({ usdSen: 1 });
  });

  it('値段と手取りも、その通貨で読む', () => {
    const on = TODAY;
    expect(toQuote({ on, price: '$150.5' }, DOLLAR, TODAY)).toEqual({ on, price: 150.5 });
    expect(toQuote({ on, price: '$150.5' }, YEN, TODAY)).toBe('price');
    const record = { on, amount: '0.24', received: '58.73' };
    expect(toDividendRecord('x', record, DOLLAR, TODAY)).toMatchObject({ received: 58.73 });
    expect(toDividendRecord('x', record, YEN, TODAY)).toBe('received');
  });
});

describe('通貨の選び方', () => {
  const fields = assetFields(undefined);
  it('はじめは、海外株はドル、ETF と、ほかの種類は円。人が選んだら、種類を替えても残す', () => {
    expect(currencyFor('stock-foreign', fields, false, null)).toBe('usd');
    expect(currencyFor('etf', { ...fields, currency: 'usd' }, false, null)).toBe('jpy');
    expect(currencyFor('etf', { ...fields, currency: 'usd' }, true, null)).toBe('usd');
    expect(currencyFor('stock-foreign', fields, true, null)).toBe('jpy');
  });

  it('円で入れてあるものは、種類を替えても円のまま', () => {
    const stock = asset({ asset: { type: 'stock-jp' }, lots: [lot(1, { cost: 1000 })] });
    expect(currencyFor('stock-foreign', assetFields(stock.asset), false, stock)).toBe('jpy');
    const foreign = asset({ asset: { type: 'stock-foreign' } });
    expect(currencyFor('etf', assetFields(foreign.asset), false, foreign)).toBe('jpy');
    expect(currencyFor('stock-foreign', assetFields(foreign.asset), false, foreign)).toBe('jpy');
  });

  const input = (type: string, currency: 'usd' | 'jpy') => {
    const blank = newInput('asset', TODAY);
    if (!blank.first) throw new Error('はじめの持ち分がない');
    const first = {
      ...{ ...lotFields(), quantity: '10', cost: '150', boughtOn: '2026-01-09' },
      usdRate: { text: '155.12' },
    };
    return {
      ...{ ...blank, name: 'あおぞら海外' },
      asset: { ...blank.asset, type, currency },
      first: { ...blank.first, lot: first },
    };
  };

  it('ドルを選んで登録すると format が 2、円なら 1 で、通貨の項目もない', () => {
    const usd = applyInput(null, input('stock-foreign', 'usd'), 1);
    expect(usd).toMatchObject({ format: 2, asset: { currency: 'usd' } });
    expect(usd?.lots?.[0]).toMatchObject({ cost: 150, usdSen: 15_512 });
    const yen = applyInput(null, input('etf', 'jpy'), 1);
    expect(yen).toMatchObject({ format: 1, asset: { type: 'etf' } });
    expect(yen?.asset).not.toHaveProperty('currency');
    expect(yen?.lots?.[0]).not.toHaveProperty('usdSen');
    // 種類を替えて見えなくなった通貨は、使わない
    const stock = applyInput(null, input('stock-jp', 'usd'), 1);
    expect(stock).toMatchObject({ format: 1 });
    expect(stock?.asset).not.toHaveProperty('currency');
  });

  it('編集で保存しても、通貨と format は変わらない', () => {
    for (const before of [
      asset({ asset: DOLLAR, lots: [lot(1, { cost: 150, usdSen: 15_000 })] }),
      asset({ asset: { type: 'stock-foreign' }, lots: [lot(1, { cost: 24_000 })] }),
      asset({ asset: YEN, quotes: quotes(1) }),
    ]) {
      const after = applyInput(before, { ...toInput(before), name: '新しい名前' }, 1);
      expect(firstMistake(toInput(before), before)).toBeNull();
      expect(after).toEqual({ ...before, name: '新しい名前' });
      expect(parseProduct(JSON.stringify(after)).status).toBe('editable');
    }
  });

  it('額が入っていれば、通貨だけを替える編集は断る', () => {
    const before = asset({ asset: DOLLAR, quotes: quotes(150) });
    const changed = toInput(before);
    const after = applyInput(
      before,
      { ...changed, asset: { ...changed.asset, currency: 'jpy' } },
      1,
    );
    expect(after).toBeNull();
  });

  it('端末の中身は、ドル建てなら format 2 でも直せる。知らない通貨は直せない', () => {
    expect(opened(asset({ asset: DOLLAR })).status).toBe('editable');
    expect(opened(asset()).status).toBe('editable');
    expect(opened({ ...asset(), format: 2 }).status).toBe('newer');
    expect(opened(asset({ asset: { ...DOLLAR, currency: 'eur' as never } })).status).toBe('newer');
  });
});

const FOREIGN = entry(
  asset({
    ...{ asset: DOLLAR, quotes: quotes(200) },
    lots: [
      lot(1, { holder: 'はると', cost: 150, usdSen: 15_000 }),
      lot(2, { holder: 'みお', cost: 100 }),
    ],
    dividends: [{ id: id(50), amount: 0.25, month: 3, checkedAt: 1 }],
  }),
);
const DOMESTIC = entry(
  asset({ name: 'みずうみ指数', lots: [lot(3, { cost: 1000 })], quotes: quotes(1500) }),
);
const ALL = [FOREIGN, DOMESTIC];

describe('お金の合計', () => {
  const list = listAssets(ALL, [], TODAY, false, RATES);

  it('ドルは、いまのレートで円にしてから足し、銘柄ごとの円の合計と合う', () => {
    expect(list.rows.map(({ total }) => total.value)).toEqual([640_000, 15_000]);
    expect(list.total.value).toBe(655_000);
    expect(list.dollar).toEqual({ rate: RATES[2] });
    expect(list.rows[0]?.dollars).toMatchObject({ value: 400_000, cost: 250_000 });
    expect(list.rows[1]?.dollars).toBeUndefined();
    const groups = groupAssets(list, 'type', [], false);
    expect(groups.reduce((all, { value }) => all + (value ?? 0), 0)).toBe(655_000);
  });

  it('買った日の分からない持ち分は、いまのレートで補い、目安として数える', () => {
    expect(list.total).toMatchObject({ unrated: 0, uncosted: 0, unvalued: 0 });
    expect(list.rows.map(({ estimated }) => estimated.length)).toEqual([1, 0]);
    // 320,000 - 225,000 と、320,000 - 160,000 と、15,000 - 10,000
    expect(list.total.gain?.amount).toBe(260_000);
  });

  it('値段がなく、差に入っていない持ち分は、差の目安に数えない', () => {
    const priceless = { ...FOREIGN.product, quotes: [] };
    const count = (entries: ProductEntry[]) => {
      const { rows, total } = listAssets(entries, [], TODAY, false, RATES);
      const estimated = rows.flatMap((row) => row.estimated);
      return [estimatesIn(estimated, total), total.gain?.amount];
    };
    expect(count(ALL)).toEqual([1, 260_000]);
    expect(count([entry(priceless), DOMESTIC])).toEqual([0, 5000]);
    // 差がなければ、買った額の目安
    expect(count([entry(priceless)])).toEqual([1, undefined]);
  });

  it('買った日があれば、その日のレートで補い、目安とは数えない。記録は変わらない', () => {
    // 休みの日。前の営業日は 155.12 円
    const boughtOn = day('2026-01-10');
    const lots = [lot(1, { cost: 150, boughtOn }), lot(2, { cost: 100, boughtOn })];
    const dated = entry(asset({ ...FOREIGN.product, lots }));
    const before = structuredClone(dated);
    const found = listAssets([dated], [], TODAY, false, RATES);
    expect(found.rows[0]?.estimated).toEqual([]);
    // 2,500 ドル分
    expect(found.total.cost).toBe(387_800);
    expect(groupAssets(found, 'type', [], false)[0]?.holdings[0]?.total).toEqual(found.total);
    expect(dated).toEqual(before);
  });

  it('レートがなければ、ドル建てを 0 円にせず、円の合計から外す', () => {
    const none = listAssets(ALL, [], TODAY, false, []);
    expect(none.total).toMatchObject({ value: 15_000, unvalued: 2, unrated: 1 });
    expect(none.dollar).toEqual({ rate: undefined });
    // 値段がないのではなく、レートがないだけ
    expect(missingLots(none.rows, none.total).unvalued).toEqual([]);
    expect(dividendRows(none).flatMap(({ lots }) => lots)).toEqual([]);
  });

  it('円だけなら、レートがあってもなくても同じ', () => {
    const yen = listAssets([DOMESTIC], [], TODAY, false, RATES);
    expect(yen).toEqual(listAssets([DOMESTIC], [], TODAY, false, []));
    expect(yen.dollar).toBeUndefined();
  });

  it('配当は、いまのレートの円。利回りは、レートが変わっても同じ', () => {
    const rows = dividendRows(list);
    // 0.25 ドル × 10 株 × 160 円を、2 つの持ち分で
    expect(rows[0]).toMatchObject({ dollars: 500, total: { gross: 800 } });
    expect(comingMonths(rows, TODAY, false)[0]?.payments.map(({ gross }) => gross)).toEqual([
      ...[400, 400],
    ]);
    const before = listYields(
      dividendRows(listAssets(ALL, [], day('2026-01-05'), false, RATES)),
      'all',
    );
    const { total } = listYields(rows, 'all');
    expect(total.onCost).toBeCloseTo(0.002, 12);
    expect(total.onValue).toBeCloseTo(5 / 4000, 12);
    expect(before.total.onCost).toBeCloseTo(0.002, 12);
    const [choice] = highChoices(
      { entries: [FOREIGN], vaults: [], countsBenefits: false },
      TODAY,
      RATES,
    );
    expect(choice?.onCost).toBeCloseTo(0.002, 12);
  });
});

describe('売買', () => {
  const product = asset({
    ...{
      asset: DOLLAR,
      lots: [lot(1, { cost: 100, boughtOn: day('2026-01-05'), usdSen: 15_000 })],
    },
  });
  const sell = {
    ...tradeFields(undefined, TODAY),
    kind: 'sell' as const,
    quantity: '4',
    price: '$120',
  };
  const read = (fields = sell, before?: Trade) =>
    toTrade(
      { id: id(101), lotId: id(1) },
      withShownTradeRate(fields, before, RATES, { product, lot: lot(1) }),
      product,
      TODAY,
      before,
    );

  it('売った日のレートを残し、差は、ドルと、為替の分も入る円の両方', () => {
    const entered = read();
    if (typeof entered === 'string') throw new Error(entered);
    expect(entered).toMatchObject({ price: 120, usdSen: 16_000 });
    // 4 × 120 × 160 - 4 × 100 × 150
    expect(previewTrade(product, entered, true, RATES, TODAY)).toMatchObject({
      dollarGain: 8000,
      gain: 16_800,
    });
    expect(read({ ...sell, usdRate: { text: '1' } })).toBe('usdRate');
    // 記録にないレートは、保存した後の一覧と同じに補う
    const unrated = { ...product, lots: [lot(1, { cost: 100, boughtOn: day('2026-01-05') })] };
    const sale = { ...trade(1, { quantity: 4, price: 120, on: TODAY }), kind: 'sell' as const };
    expect(previewTrade(unrated, sale, true, RATES, TODAY)).toMatchObject({ gain: 16_800 });
    expect(previewTrade(unrated, sale, true, [], TODAY)).toMatchObject({ gain: undefined });
    // 値段がなければ、レートも残さない
    expect(read({ ...sell, price: '' })).not.toHaveProperty('usdSen');
  });

  it('レートの分からない所のうち、はじめに直す所を返す', () => {
    const at = (start: Partial<Lot>, trades: readonly Trade[] = []) =>
      rateGaps(
        { product: { ...product, trades }, by: new Map() },
        lot(1, { cost: 100, ...start }),
      )[0]?.at;
    const rated = { usdSen: 15_000 };
    expect(at(rated)).toBeUndefined();
    expect(at({})).toBe('lot');
    expect(at(rated, [trade(1, { price: 1 })])).toEqual({ tradeId: id(101) });
    expect(at({}, [trade(1, { price: 1 })])).toBe('lot');
    // 全部売れば、前の買値は残らない
    const sold = trade(1, { kind: 'sell' });
    expect(at({}, [sold])).toBeUndefined();
    // 平均の買値とレートを付けて、実際の数に合わせた
    expect(at({}, [trade(1, { kind: 'adjust', cost: 1, usdSen: 15_000 })])).toBeUndefined();
    expect(at({}, [trade(1, { kind: 'adjust' })])).toBe('lot');
    expect(at(rated, [trade(1, { kind: 'adjust', cost: 1 })])).toEqual({ tradeId: id(101) });
  });
});

describe('実際の数に合わせる', () => {
  // 2012 年に 1 ドル 80 円で買ったもの
  const old = lot(1, { quantity: 100, cost: 50, boughtOn: day('2012-05-18'), usdSen: 8000 });
  const at = (part: Partial<Product> = {}, on = '2026-12-28') => {
    const product = asset({ asset: DOLLAR, lots: [old], quotes: quotes(50), ...part });
    const fields = {
      ...tradeFields(undefined, TODAY),
      ...{ kind: 'adjust' as const, on, quantity: '101', price: '50' },
    };
    const entered = toTrade(
      { id: id(101), lotId: id(1) },
      withShownTradeRate(fields, undefined, RATES, { product, lot: old }),
      product,
      TODAY,
    );
    if (typeof entered === 'string') throw new Error(entered);
    return { entered, product };
  };

  it('合わせた日のレートでなく、いままでの平均を入れ、円の差を変えない', () => {
    const { entered, product } = at();
    expect(entered).toMatchObject({ cost: 50, usdSen: 8000 });
    const after = asset({ ...product, trades: [entered as Trade] });
    // 101 × 50 × (160 - 80)
    expect(listAssets([entry(after)], [], TODAY, false, RATES).total.gain?.amount).toBe(404_000);
    // 100 × 50 × 80 円と、100 × 100 × 155.12 円の平均
    const mixed = at({ trades: [trade(2, { quantity: 100, price: 100, usdSen: 15_512 })] });
    expect(mixed.entered).toMatchObject({ usdSen: 13_008 });
  });

  it('平均が分からないか、後の売買があれば、空にする', () => {
    // 表にない日の分は、いまのレートの目安を、人が入れたもののように残さない
    const unrated = trade(2, { price: 100, on: day('2025-06-02') });
    expect(at({ trades: [unrated] }).entered).not.toHaveProperty('usdSen');
    // その日のレートで補えれば、それも入れた平均になる
    const dated = trade(2, { quantity: 100, price: 100 });
    expect(at({ trades: [dated] }).entered).toMatchObject({ usdSen: 13_008 });
    const later = trade(2, { price: 100, usdSen: 15_512 });
    expect(at({ trades: [later] }, '2026-01-08').entered).not.toHaveProperty('usdSen');
    // まとめた合計の中にあっても同じ。10 株 × 100 ドルと、その 155.12 円分
    const sum = {
      ...{ id: id(201), lotId: id(1), kind: 'buy', count: 1, quantity: '100000' },
      ...{ from: day('2026-01-09'), to: day('2026-01-09') },
      ...{ amount: '100000000000', yen: '1551200000000000' },
    } as unknown as TradeSum;
    expect(at({ tradeSums: [sum] }).entered).toHaveProperty('usdSen');
    expect(at({ tradeSums: [sum] }, '2026-01-08').entered).not.toHaveProperty('usdSen');
  });

  it('直すときは、日付を替えても、入っているものを残す', () => {
    const { entered, product } = at();
    const before = { ...entered, usdSen: 15_000, on: day('2026-01-05') } as Trade;
    const fields = { ...tradeFields(before, TODAY), on: '2026-01-09' };
    const shown = withShownTradeRate(fields, before, RATES, { product, lot: old });
    expect(rateTextOf(shown.usdRate)).toBe('150.00');
  });
});

describe('書き出しと、重なりの画面', () => {
  const product = asset({
    ...{ asset: DOLLAR, quotes: quotes(200) },
    lots: [lot(1, { cost: 100, boughtOn: day('2026-01-05'), usdSen: 15_000 })],
    trades: [trade(1, { kind: 'sell', quantity: 4, price: 120, usdSen: 15_512 })],
    dividends: [{ id: id(50), amount: 0.25, month: 3, checkedAt: 1 }],
    dividendLog: [{ id: id(51), on: day('2026-01-09'), amount: 0.25, received: 2.25 }],
  });

  it('表の額には「ドル」と、その日のレートを付け、円にしない', async () => {
    const exporting = exportProducts(personalOnly([{ id: 'x', product }]), 1, () => {
      throw new Error('ファイルはない');
    });
    const { csv } = await exportedBy(exporting);
    for (const text of [
      'ドル建て',
      '買値 1 株 100 ドル',
      '買値 100 ドル 1 ドル 150.00 円',
      '値段 1 株 120 ドル 1 ドル 155.12 円 差 80 ドル',
      '2026-12-29 1 株 200 ドル',
      '3月ごろ 1 株 0.25 ドル',
      '1 株 0.25 ドル 手取り 2.25 ドル',
    ]) {
      expect(csv).toContain(text);
    }
    expect(csv.replaceAll(/1 ドル [\d.]+ 円/g, '')).not.toMatch(/\d 円/);
  });

  it('重なりでは、その側の通貨で読み、レートだけの違いも見分けられる', () => {
    const [mine] = product.lots ?? [];
    const conflict = {
      ...{ item: 'lot' as const, key: `lot:${id(1)}` },
      ...{ mine, theirs: mine && { ...mine, usdSen: 14_900 } },
    };
    const other = { ...product, trades: [] };
    expect(sideText(conflict, 'mine', product, other)).toContain('100ドル');
    expect(sideText(conflict, 'mine', product, other)).toContain('1 ドル 150.00円');
    expect(sideText(conflict, 'theirs', other, product)).toContain('1 ドル 149.00円');
    const hidden = sideText(conflict, 'mine', product, other, true);
    expect(hidden).toContain('•••ドル');
    expect(hidden).not.toContain('100');

    const assets = { item: 'asset', key: 'asset', mine: DOLLAR, theirs: { type: 'stock-foreign' } };
    expect(sideText(assets as never, 'mine')).toContain('ドル建て');
    expect(sideText(assets as never, 'theirs')).toContain('円建て');
    const same = { ...assets, mine: YEN, theirs: { ...YEN, code: '0000' } };
    expect(sideText(same as never, 'mine')).toBe('ETF');
  });
});

describe('画面に出すレート', () => {
  it('要ると言われるまで読まない。読めなければ、次に要るときに読み直す', async () => {
    let listener: () => void = () => undefined;
    const all = vi
      .fn<() => Promise<readonly UsdRate[]>>()
      .mockRejectedValueOnce(new Error('読めない'))
      .mockResolvedValue(RATES);
    const shown = showRates({
      all,
      subscribe: (given) => {
        listener = given;
        return () => undefined;
      },
    });
    listener();
    expect(all).not.toHaveBeenCalled();
    const changed = () =>
      new Promise<void>((resolve) => {
        const stop = shown.subscribe(() => {
          stop();
          resolve();
        });
      });
    let next = changed();
    shown.need();
    await next;
    expect(shown.state()).toEqual({ status: 'failed', rates: [] });
    next = changed();
    shown.need();
    await next;
    expect(shown.state()).toEqual({ status: 'ready', rates: RATES });
    shown.need();
    expect(all).toHaveBeenCalledTimes(2);
    const later = [...RATES, { on: TODAY, sen: 16_100 }];
    all.mockResolvedValue(later);
    next = changed();
    listener();
    await next;
    expect(shown.state().rates).toEqual(later);
  });
});
