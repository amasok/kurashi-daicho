// ドル建てを壊しにいくテスト。お金の合計と内訳と人の絞り込み、レートがないとき、入力欄、新しい版の記録の書き出し。値は架空のもの
import { type CalendarDate, type Lot, parseProduct, type Product } from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import { lotFields, lotMistake, toLot } from '../src/contexts/library/application/asset-input.ts';
import {
  ASSET_WAYS,
  type AssetWay,
  groupAssets,
  holderChoice,
  listAssets,
} from '../src/contexts/library/application/assets.ts';
import { missingLots } from '../src/contexts/library/application/missing.ts';
import {
  comingMonths,
  dividendRows,
  highChoices,
  listYields,
} from '../src/contexts/library/application/dividends.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { parseUsdRate } from '../src/contexts/library/application/price.ts';
import { opened } from '../src/contexts/library/application/shelf.ts';
import { toTrade, tradeFields } from '../src/contexts/library/application/trade-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const id = (number: number) => String(number).padStart(12, '0');
const rate = (sen: number, on = '2026-12-28'): readonly UsdRate[] => [{ on: day(on), sen }];

const entry = (name: string, part: Partial<Product>): ProductEntry => {
  const product = {
    ...{ format: part.asset?.currency ? 2 : 1, kind: 'asset', name },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...part,
  } as Product;
  return {
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
    ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
  };
};
const quotes = (price: number) => [{ on: TODAY, price, checkedAt: 1 }];

/** 端数の出る額の、円とドルの銘柄を、3 人と持ち主なしで持つ */
function portfolio(seed: number): ProductEntry[] {
  let state = seed;
  const int = (max: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % max;
  };
  return Array.from({ length: 2 + int(6) }, (_, index) => {
    const isUsd = int(2) === 0;
    const lots = Array.from({ length: 1 + int(5) }, (_each, number): Lot => {
      const holder = ['はると', 'みお', 'そら', undefined][int(4)];
      const cost = int(8) === 0 ? undefined : (1 + int(5_000_000)) / 10_000;
      return {
        ...{ id: id(number + 1), quantity: (1 + int(1_000_000)) / 10_000 },
        ...(holder !== undefined && { holder }),
        ...(cost !== undefined && { cost }),
        ...(cost !== undefined && isUsd && int(4) !== 0 && { usdSen: 2000 + int(98_001) }),
      };
    });
    return entry(`銘柄${String(index)}`, {
      asset: {
        ...{ type: 'stock-foreign', typeChosen: true, region: ['米国', '日本'][int(2)] as string },
        ...(isUsd && { currency: 'usd' as const }),
      },
      lots,
      ...(int(8) !== 0 && { quotes: quotes((1 + int(5_000_000)) / 10_000) }),
    });
  });
}

const sum = (values: readonly (number | undefined)[]) =>
  values.reduce<number>((all, value) => all + (value ?? 0), 0);

describe('「お金」の合計は、銘柄ごと・内訳・だれの分の合計と合う', () => {
  it('どの分け方でも、どの 1 人に絞っても (200 通り)', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const entries = portfolio(seed);
      const rates = rate(2000 + ((seed * 977) % 98_000));
      const all = listAssets(entries, [], TODAY, false, rates);
      const label = `seed ${String(seed)}`;
      expect(sum(all.rows.map(({ total }) => total.value)), label).toBe(all.total.value ?? 0);
      expect(sum(all.rows.map(({ total }) => total.cost)), label).toBe(all.total.cost ?? 0);
      expect(sum(all.rows.map(({ total }) => total.gain?.amount)), label).toBe(
        all.total.gain?.amount ?? 0,
      );
      expect(sum(all.rows.map(({ total }) => total.unrated)), label).toBe(all.total.unrated);

      const { options } = holderChoice({ entries, holders: [] });
      const parts = options.map((holder) => listAssets(entries, [holder], TODAY, false, rates));
      if (options.length > 0) {
        expect(sum(parts.map(({ total }) => total.value)), label).toBe(all.total.value ?? 0);
        expect(sum(parts.map(({ total }) => total.cost)), label).toBe(all.total.cost ?? 0);
        expect(sum(parts.map(({ total }) => total.unrated)), label).toBe(all.total.unrated);
      }
      for (const list of [all, ...parts]) {
        for (const way of Object.keys(ASSET_WAYS) as AssetWay[]) {
          const groups = groupAssets(list, way, options, false);
          expect(sum(groups.map(({ value }) => value)), `${label} ${way}`).toBe(
            list.total.value ?? 0,
          );
        }
      }
    }
  });
});

describe('いまのレートがない', () => {
  const usd = entry('ドルの銘柄', {
    asset: { type: 'etf', currency: 'usd' },
    lots: [{ id: id(1), quantity: 10, cost: 100, usdSen: 15_000 }],
    quotes: quotes(120),
    dividends: [{ id: id(9), amount: 1, month: 3, checkedAt: 1 }],
    benefits: [],
  });
  const without = [[], rate(16_000, '2027-01-04')] as const;

  it.each(without)('0 円にせず、配当の予定にも利回りにも混ぜない (%#)', (...rates) => {
    const list = listAssets([usd], [], TODAY, false, rates);
    expect(list.total.value).toBeUndefined();
    expect(list.total.gain).toBeUndefined();
    // 値段がないのではなく、レートがないだけ
    expect(missingLots(list.rows, list.total).unvalued).toEqual([]);
    for (const group of groupAssets(list, 'type', [], false)) {
      expect(group.value).toBeUndefined();
    }
    const rows = dividendRows(list);
    expect(comingMonths(rows, TODAY, false)).toEqual([]);
    const yields = listYields(rows, 'all');
    expect(yields.total.onCost).toBeUndefined();
    expect(yields.total.onValue).toBeUndefined();
    const [choice] = highChoices(
      { entries: [usd], vaults: [], countsBenefits: false },
      TODAY,
      rates,
    );
    expect(choice?.onCost).toBeUndefined();
  });

  it('金額を隠している間は、レートがあってもなくても、並びが同じ', () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const entries = portfolio(seed);
      const names = (rates: readonly UsdRate[]) =>
        listAssets(entries, [], TODAY, true, rates).rows.map(({ entry: { id } }) => id);
      expect(names(rate(100_000))).toEqual(names(rate(2000)));
      expect(names(rate(100_000))).toEqual(names([]));
    }
  });
});

describe('優待だけのドル建ての利回り', () => {
  it('買った日のレートによらず、いまのレートで割る', () => {
    const held = (usdSen: number | undefined) =>
      entry('優待の銘柄', {
        asset: { type: 'stock-foreign', typeChosen: true, currency: 'usd' },
        lots: [{ id: id(1), quantity: 100, cost: 10, ...(usdSen !== undefined && { usdSen }) }],
        quotes: quotes(20),
        benefits: [
          { id: id(5), name: '架空の券', kind: 'amount', months: [3], steps: [step(100, 3200)] },
        ],
      });
    const onCost = (usdSen: number | undefined) =>
      listYields(
        dividendRows(listAssets([held(usdSen)], [], TODAY, false, rate(16_000))),
        'all',
        true,
      ).total.onCost;
    // 3,200 円 ÷ (100 株 × 10 ドル × 160 円)
    for (const usdSen of [undefined, 2000, 16_000, 100_000]) {
      expect(onCost(usdSen), String(usdSen)).toBeCloseTo(0.02, 12);
    }
  });
});
const step = (quantity: number, value: number) => ({ quantity, value });

const HOSTILE = [
  ...['', ' ', '0', '19.99', '1000.01', '10000', '150.123', '-150', '+150', '1e2', '0x96'],
  ...['150,5', '1,0,00', 'Infinity', 'NaN', '¥-150', '$150', '150ドル', '150円円', '١٥٠'],
  ...['150\n160', '9'.repeat(400)],
];

describe('レートの欄の、おかしな文字', () => {
  const asset = { type: 'etf', currency: 'usd' as const };

  it.each(HOSTILE)('%j は、銭にしない', (text) => {
    expect(parseUsdRate(text)).toBeUndefined();
  });

  it('持ち分も売買も、読めないレートを黙って捨てずに、直してもらう', () => {
    for (const text of HOSTILE.filter((each) => each.trim() !== '')) {
      const fields = { ...lotFields(), quantity: '1', cost: '10', usdRate: { text } };
      expect(lotMistake(fields, asset, TODAY), text).toBe('usdRate');
      expect(toLot(id(1), fields, asset), text).toBeUndefined();
      const trade = { ...tradeFields(undefined, TODAY), quantity: '1', price: '10' };
      const found = toTrade(
        { id: id(2), lotId: id(1) },
        { ...trade, usdRate: { text } },
        { asset },
        TODAY,
      );
      expect(found, text).toBe('usdRate');
    }
  });

  it('円の資産では、欄に残っていても使わない', () => {
    const fields = { ...lotFields(), quantity: '1', cost: '10', usdRate: { text: '150' } };
    expect(toLot(id(1), fields, { type: 'etf' })?.usdSen).toBeUndefined();
  });
});

describe('新しい版のものは、書き出しの表で額を空にする', () => {
  const lots = [{ id: id(1), quantity: 7, cost: 4321, usdSen: 15_000 }];
  it.each([
    ['知らない通貨', 2, { type: 'etf', currency: 'eur' }],
    ['format と通貨が合わない', 1, { type: 'etf', currency: 'usd' }],
    ['format 3', 3, { type: 'etf', currency: 'usd' }],
  ])('%s', async (_, format, asset) => {
    const parsed = parseProduct(
      JSON.stringify({
        ...{ format, kind: 'asset', name: 'あたらしい銘柄', asset, lots },
        ...{ quotes: quotes(8765), warranties: [], documents: [], editedAt: 1 },
        dividends: [{ id: id(3), amount: 543, month: 3, checkedAt: 1 }],
        dividendLog: [{ id: id(4), on: '2026-01-09', amount: 654, received: 3210 }],
      }),
    );
    expect(parsed.status).toBe('newer');
    if (parsed.status !== 'newer' || !parsed.product) throw new Error('読めない');
    expect(opened(parsed.product).status).toBe('newer');
    const items = [{ id: 'x', product: parsed.product as Product }];
    const { csv } = await exportedBy(
      exportProducts(personalOnly(items), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv).toContain('あたらしい銘柄');
    for (const amount of ['4321', '8765', '543', '654', '3210']) {
      expect(csv, amount).not.toContain(amount);
    }
  });
});
