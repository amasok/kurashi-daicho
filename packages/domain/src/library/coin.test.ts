// 暗号資産の数と値段の単位、「ほか」からの分け直し、2 台の重なり (docs/assets.md の「暗号資産」)。値は架空のもの
import { describe, expect, it } from 'vitest';
import {
  addLot,
  canChangeType,
  setQuote,
  sortCrypto,
  withAsset,
  type AssetInput,
} from './asset-record.ts';
import { ASSET_TYPES, assetTypeName, perOf, wrappersFor } from './asset.ts';
import {
  CHEAP_COIN_PER,
  FINE_COIN_PER,
  hasUnits,
  priceDecimals,
  quantityDecimals,
  shownPrice,
  shownQuantity,
  storedPrice,
  storedQuantity,
  withCoinPer,
} from './coin.ts';
import { paysDividends } from './dividend.ts';
import { heldLots, lotFigures } from './holding.ts';
import { mergeProducts } from './merge.ts';
import { type Asset, parseProduct, type Product } from './product.ts';
import { staleItemsOf } from './stale-asset.ts';
import { careIdOf, date, stock, without } from './test-support.ts';
import { addTrade } from './trade-record.ts';

const NOW = Date.UTC(2026, 11, 26, 3);
const TODAY = date('2026-12-26');
const FINE: Asset = { type: 'crypto', per: FINE_COIN_PER };
const CHEAP: Asset = { type: 'crypto', per: CHEAP_COIN_PER };
const LEFT: Asset = { type: 'crypto', per: 1 };

const done = <T extends object>(changed: T | string | undefined): T => {
  if (changed === undefined || typeof changed === 'string') throw new Error(changed);
  return changed;
};
const blank: Product = {
  ...without(stock, 'asset', 'lots', 'quotes', 'dividends', 'dividendLog', 'trades', 'benefits'),
  name: '架空コイン',
  asset: { type: 'other' },
};
const coin = (input: Partial<AssetInput> = {}): Product =>
  done(withAsset(blank, { type: 'crypto', code: 'KKK', ...input }, 1));
/** 1 枚を単位にした数と値段で、持ち分・値段・売買を入れる */
function held(product: Product, quantity: number, cost: number, price: number): Product {
  const { asset } = product;
  const lot = done(
    addLot(
      product,
      {
        id: careIdOf(1),
        quantity: stored(storedQuantity(asset, quantity)),
        cost: stored(storedPrice(asset, cost)),
        boughtOn: date('2026-01-10'),
      },
      1,
    ),
  );
  return quoted(lot, price, '2026-12-25');
}
const quoted = (product: Product, price: number, on: string): Product =>
  done(
    setQuote(
      product,
      { on: date(on), price: stored(storedPrice(product.asset, price)), checkedAt: NOW },
      1,
    ),
  );
const traded = (
  product: Product,
  number: number,
  kind: 'buy' | 'sell',
  quantity: number,
  price: number,
): Product =>
  done(
    addTrade(
      product,
      {
        ...{ id: careIdOf(number), lotId: careIdOf(1), on: date('2026-03-01'), kind },
        quantity: stored(storedQuantity(product.asset, quantity)),
        price: stored(storedPrice(product.asset, price)),
      },
      1,
    ),
  );
function stored(value: number | undefined): number {
  if (value === undefined) throw new Error('細かすぎる');
  return value;
}
const valueNow = (product: Product) =>
  heldLots(product).map((lot) => {
    const { value, cost } = lotFigures(product, lot, product.quotes?.at(-1)?.price);
    return { value, cost };
  });

/** タグ v0.6.0 の、`perOf` と小数 4 桁の計算の写し。暗号資産を知らないので、`per` がなければ 1 とみなす */
function valueInPrevious({ asset }: Product, quantity: number, price: number): number {
  const scaled = (value: number) => BigInt(value.toFixed(4).replace('.', ''));
  const usable = (value: number, max: number) => value <= max && Number(value.toFixed(4)) === value;
  if (!usable(quantity, 9_999_999_999) || !usable(price, 999_999_999)) throw new Error('範囲の外');
  const top = scaled(quantity) * scaled(price) * 10_000n;
  const bottom = 10_000n * 10_000n * scaled(asset?.per ?? 1);
  return Number((top * 2n + bottom) / (bottom * 2n));
}

describe('種類', () => {
  it('暗号資産を選べる。口座の区分・配当は使わず、古くなるのは値段だけ', () => {
    expect(ASSET_TYPES).toContain('crypto');
    expect(assetTypeName({ type: 'crypto' })).toBe('暗号資産');
    expect(wrappersFor({ type: 'crypto' })).toEqual([]);
    expect(paysDividends(coin())).toBe(false);
    const owned = held(coin(), 0.5, 100, 200);
    expect(staleItemsOf(owned, NOW + 2 * 86_400_000, TODAY)).toEqual(['price']);
  });
});

describe('数と値段の単位', () => {
  it.each([
    ['細かい数', FINE, 0.001_234_56, 12.3456],
    ['いちばん小さい数', FINE, 0.000_000_01, 0.0001],
    ['いちばん大きい数', FINE, 999_999.9999, 9_999_999_999],
    ['1 円未満のコインは、枚数のまま', CHEAP, 9_999_999_999, 9_999_999_999],
    ['「ほか」から替えたもの', LEFT, 0.0012, 0.0012],
    ['ほかの種類', { type: 'fund' }, 12_345, 12_345],
  ] as const)('%s', (_, asset, shown, stored) => {
    expect(storedQuantity(asset, shown)).toBe(stored);
    expect(shownQuantity(asset, stored)).toBe(shown);
  });

  it.each([
    [FINE, 15_234_567.89, 15_234_567.89],
    [CHEAP, 0.001_234_567_8, 1234.5678],
    [CHEAP, 0.000_000_000_1, 0.0001],
    [CHEAP, 999.999_999, 999_999_999],
    [LEFT, 0.0012, 0.0012],
  ])('値段 %j %d', (asset, shown, stored) => {
    expect(storedPrice(asset, shown)).toBe(stored);
    expect(shownPrice(asset, stored)).toBe(shown);
  });

  it('細かすぎるか、範囲の外なら、丸めずに断る', () => {
    expect(storedQuantity(FINE, 0.000_000_001)).toBeUndefined();
    expect(storedQuantity(FINE, 1_000_000)).toBeUndefined();
    expect(storedQuantity(FINE, 1e21)).toBeUndefined();
    expect(storedQuantity(CHEAP, 0.000_01)).toBeUndefined();
    expect(storedQuantity(LEFT, 0.000_01)).toBeUndefined();
    expect(storedPrice(FINE, 0.000_01)).toBeUndefined();
    expect(storedPrice(CHEAP, 1000)).toBeUndefined();
    expect(storedQuantity(FINE, 0)).toBeUndefined();
    expect(storedQuantity(FINE, Number.NaN)).toBeUndefined();
    expect([FINE, CHEAP, LEFT].map(quantityDecimals)).toEqual([8, 4, 4]);
    expect([FINE, CHEAP, LEFT].map(priceDecimals)).toEqual([4, 10, 4]);
  });

  it('8 桁の数を何度往復しても、誤差が出ない', () => {
    for (let index = 1; index < 3000; index += 1) {
      const shown = Number(`${String(index * 7919)}e-8`);
      expect(shownQuantity(FINE, stored(storedQuantity(FINE, shown)))).toBe(shown);
    }
  });
});

describe('公開済みの版 (v0.6.0) の計算', () => {
  it.each([
    // 1 枚を単位にした数・買値・値段と、評価額・買った額
    [{}, 0.001_234_56, 9_000_000, 15_234_567, 18_808, 11_111],
    [{}, 999_999.9999, 100, 200, 200_000_000, 100_000_000],
    [{ cheapCoin: true }, 5_000_000, 0.001, 0.001_234_567_8, 6173, 5000],
    [{ cheapCoin: true }, 9_999_999_999, 0.5, 0.25, 2_500_000_000, 5_000_000_000],
  ])('%j %d 枚の額が、いまの版と同じになる', (input, quantity, cost, price, value, paid) => {
    const product = held(coin(input), quantity, cost, price);
    expect(valueNow(product)).toEqual([{ value, cost: paid }]);
    const [lot] = product.lots ?? [];
    const [quote] = product.quotes ?? [];
    expect(valueInPrevious(product, lot?.quantity ?? 0, quote?.price ?? 0)).toBe(value);
    expect(valueInPrevious(product, lot?.quantity ?? 0, lot?.cost ?? 0)).toBe(paid);
    // 知らない `per` の初めの値に頼らないよう、必ず書いてある
    expect(product.asset?.per).toBeGreaterThan(1);
    expect(parseProduct(JSON.stringify(product))).toEqual({ status: 'editable', product });
  });

  it('買い増しと一部を売った後も、平均の買値と額が合う', () => {
    const product = traded(
      traded(held(coin(), 0.01, 10_000_000, 12_000_000), 2, 'buy', 0.03, 14_000_000),
      3,
      'sell',
      0.005_000_01,
      15_000_000,
    );
    const [lot] = heldLots(product);
    expect(shownQuantity(product.asset, lot?.quantity ?? 0)).toBe(0.034_999_99);
    expect(lot?.average).toBe(13_000_000);
    expect(valueNow(product)).toEqual([{ value: 420_000, cost: 455_000 }]);
  });
});

describe('持ち方を選ぶ', () => {
  it('数も値段もなければ替えられ、入れた後は替えられない', () => {
    expect(coin().asset?.per).toBe(FINE_COIN_PER);
    expect(coin({ cheapCoin: true }).asset?.per).toBe(CHEAP_COIN_PER);
    const cheap = done(withAsset(coin(), { type: 'crypto', cheapCoin: true }, 2));
    expect(cheap.asset?.per).toBe(CHEAP_COIN_PER);
    // 省けば、前のまま
    expect(done(withAsset(cheap, { type: 'crypto' }, 3)).asset?.per).toBe(CHEAP_COIN_PER);
    const owned = held(coin(), 1, 100, 100);
    expect(withAsset(owned, { type: 'crypto', cheapCoin: true }, 2)).toBe('invalid');
    expect(done(withAsset(owned, { type: 'crypto', cheapCoin: false }, 2)).asset?.per).toBe(
      FINE_COIN_PER,
    );
  });

  it('額の変わらない換算をする。桁が足りなければ、しない', () => {
    const product = traded(held(coin(), 12.5, 400, 500), 2, 'buy', 2, 450);
    const cheap = done(withCoinPer(product, CHEAP_COIN_PER));
    expect(cheap.asset?.per).toBe(CHEAP_COIN_PER);
    expect(cheap.lots?.[0]).toMatchObject({ quantity: 12.5, cost: 400_000_000 });
    expect(valueNow(cheap)).toEqual(valueNow(product));
    expect(withCoinPer(cheap, FINE_COIN_PER)).toEqual(product);
    expect(withCoinPer(held(coin(), 0.000_01, 1, 1), CHEAP_COIN_PER)).toBeUndefined();
    expect(withCoinPer(held(coin(), 1, 5000, 1), CHEAP_COIN_PER)).toBeUndefined();
  });
});

const other = traded(held(blank, 0.5, 9_000_000, 15_000_000), 2, 'buy', 0.25, 12_000_000);

describe('「ほか」から替える', () => {
  it('持ち分・値段・売買をそのまま残し、額も変わらない。戻せず、2 度目はない', () => {
    const after = done(sortCrypto(other, 5));
    expect(after).toEqual({ ...other, asset: { type: 'crypto', per: 1 }, editedAt: 5 });
    expect(valueNow(after)).toEqual(valueNow(other));
    const edited = done(withAsset(other, { type: 'crypto', cheapCoin: false }, 5));
    expect(edited.asset).toEqual({ type: 'crypto', per: 1 });
    expect(sortCrypto(after, 6)).toBe('invalid');
    expect(canChangeType(after, 'other')).toBe(false);
  });

  it('数がなければ、8 桁までの持ち方になる', () => {
    expect(hasUnits(blank)).toBe(false);
    expect(done(sortCrypto(blank, 5)).asset).toEqual(FINE);
  });

  it('株などと、配当のある「ほか」は、替えられない', () => {
    expect(canChangeType(stock, 'crypto')).toBe(false);
    expect(sortCrypto(stock, 5)).toBe('invalid');
    const paid: Product = {
      ...other,
      dividends: [{ id: careIdOf(9), month: 6, amount: 5, checkedAt: 1 }],
    };
    expect(sortCrypto(paid, 5)).toBe('invalid');
  });
});

describe('2 台の重なり', () => {
  const merge = (base: Product | null, mine: Product, theirs: Product) =>
    mergeProducts({ base, mine, theirs });
  const merged = (base: Product | null, mine: Product, theirs: Product): Product => {
    const result = merge(base, mine, theirs);
    if (result.status !== 'merged') throw new Error(result.status);
    return result.product;
  };
  const both = (base: Product, a: Product, b: Product, check: (product: Product) => void) => {
    check(merged(base, a, b));
    check(merged(base, b, a));
  };

  it('片方が暗号資産にし、もう片方が買い増して値段も入れても、聞かずに両方が残る', () => {
    const sorted = done(sortCrypto(other, 5));
    const more = quoted(traded(other, 3, 'buy', 0.25, 13_000_000), 16_000_000, '2026-12-26');
    both(other, sorted, more, (product) => {
      expect(product.asset).toEqual({ type: 'crypto', per: 1 });
      expect(valueNow(product)).toEqual(valueNow(more));
    });
  });

  it('両方が暗号資産にしても、聞かない', () => {
    both(other, done(sortCrypto(other, 5)), done(sortCrypto(other, 6)), (product) => {
      expect(product.asset).toEqual({ type: 'crypto', per: 1 });
    });
  });

  it('数のないものを暗号資産にし、もう片方が「ほか」のまま持ち分を足しても、額が変わらない', () => {
    const owned = held(blank, 0.5, 9_000_000, 15_000_000);
    both(blank, done(sortCrypto(blank, 5)), owned, (product) => {
      expect(product.asset?.type).toBe('crypto');
      expect(valueNow(product)).toEqual(valueNow(owned));
    });
  });

  it('片方が持ち方を替え、もう片方が前の持ち方で持ち分を足しても、額が変わらない', () => {
    const base = coin();
    const cheap = done(withAsset(base, { type: 'crypto', code: 'KKK', cheapCoin: true }, 5));
    const owned = held(base, 0.123_456_78, 100, 200);
    both(base, cheap, owned, (product) => {
      expect(product.asset?.per).toBe(FINE_COIN_PER);
      expect(valueNow(product)).toEqual(valueNow(owned));
    });
  });

  describe('数を消してから 8 桁の持ち方の暗号資産に替え、もう片方は数を変えていない', () => {
    const emptied = (from: Product, cheapCoin: boolean): Product =>
      done(
        withAsset(
          { ...without(from, 'quotes', 'trades'), lots: [] },
          { type: 'crypto', code: 'KKK', cheapCoin },
          5,
        ),
      );
    const small = held(blank, 3, 100, 200);
    /** 100 万枚を単位にすると、値段が記録に収まらない */
    const dear = held(blank, 3, 9_000_000, 15_000_000);
    it.each([
      ['数を直せる', small, false],
      ['数を直せない', dear, true],
    ])('選んだ持ち方のまま残る (%s)', (_, base, cheapCoin) => {
      const mine = emptied(base, cheapCoin);
      for (const theirs of [base, { ...base, note: '別の直し', editedAt: 6 }]) {
        both(base, mine, theirs, (product) => {
          expect(product.asset).toEqual(mine.asset);
          expect(product.lots ?? []).toEqual([]);
        });
      }
    });

    it('もう片方が銘柄の記号だけを直していても、選んだ持ち方のまま残る', () => {
      const from = held(coin(), 3, 100, 200);
      const mine = emptied(from, true);
      const theirs = { ...from, asset: { ...from.asset, type: 'crypto', code: 'NNN' } as Asset };
      expect(perOf(mine.asset)).not.toBe(perOf(from.asset));
      for (const versions of [
        { base: from, mine, theirs },
        { base: from, mine: theirs, theirs: mine },
      ]) {
        const key = Object.entries(versions).find(([, each]) => each === mine)?.[0] as 'mine';
        const result = mergeProducts(versions, { asset: key });
        expect(result).toMatchObject({
          status: 'merged',
          product: { asset: { per: perOf(mine.asset) } },
        });
      }
    });

    it('その持ち方で入れ直した数だけが残り、枚数と額が変わらない', () => {
      for (const [base, cheapCoin] of [
        [small, false],
        [dear, true],
      ] as const) {
        const mine = held(emptied(base, cheapCoin), 5, 100, 200);
        both(base, mine, { ...base, note: '別の直し', editedAt: 6 }, (product) => {
          expect(product.asset).toEqual(mine.asset);
          expect(product.lots).toEqual(mine.lots);
          expect(valueNow(product)).toEqual(valueNow(mine));
        });
      }
    });

    it('もう片方も数を足していれば、どちらの枚数も額も変えずに、同じ持ち方にそろえる', () => {
      const mine = emptied(small, false);
      const more = quoted(traded(small, 2, 'buy', 0.25, 300), 400, '2026-12-26');
      both(small, mine, more, (product) => {
        expect(product.asset?.per).toBe(perOf(more.asset));
        expect(valueNow(product)).toEqual(valueNow(more));
      });
    });
  });

  describe('そろえられない持ち方', () => {
    const paid: Product = {
      ...held(blank, 3, 200, 300),
      dividends: [{ id: careIdOf(9), month: 6, amount: 5, checkedAt: 1 }],
    };
    const small = held(coin(), 0.123_456_78, 9_000_000, 15_000_000);
    it.each([
      ['暗号資産どうし', coin(), small, held(coin({ cheapCoin: true }), 3_000_000, 0.001, 0.002)],
      ['「ほか」の片方だけを替えた', blank, small, held(blank, 2_000_000, 1, 2)],
      ['もう片方に配当がある', blank, small, paid],
      ['もう片方に配当だけがある', blank, small, { ...paid, lots: [], quotes: [] }],
      ['元が分からない', null, small, held(coin({ cheapCoin: true }), 3_000_000, 0.001, 0.002)],
    ])('必ず聞き、選んだほうの数と額だけを残す (%s)', (_, base, a, b) => {
      for (const [mine, theirs] of [
        [a, b],
        [b, a],
      ] as const) {
        const asked = merge(base, mine, theirs);
        if (asked.status !== 'conflicted') throw new Error(asked.status);
        expect(asked.conflicts.map(({ key }) => key)).toContain('asset');
        for (const [side, kept] of [
          ['mine', mine],
          ['theirs', theirs],
        ] as const) {
          const choices = Object.fromEntries(asked.conflicts.map(({ key }) => [key, side]));
          const result = mergeProducts({ base, mine, theirs }, choices);
          if (result.status !== 'merged') throw new Error(result.status);
          // 「ほか」を選んでも、もう片方が替えた暗号資産にはなる。単位は、選んだほうのまま
          expect(perOf(result.product.asset)).toBe(perOf(kept.asset));
          expect(result.product.lots ?? []).toEqual(kept.lots ?? []);
          expect(result.product.quotes ?? []).toEqual(kept.quotes ?? []);
          expect(result.product.dividends ?? []).toEqual(kept.dividends ?? []);
          expect(valueNow(result.product)).toEqual(valueNow(kept));
        }
      }
    });
  });

  it.each(['fund', 'stock-jp', 'other'])(
    '数のない %s を暗号資産にして持ち分を足しても、もう片方が替えていなければ聞かない',
    (type) => {
      const base: Product = { ...blank, asset: { type } };
      const sorted = held(done(withAsset(base, { type: 'crypto' }, 5)), 0.123_456_78, 100, 200);
      both(base, sorted, { ...base, note: '別' }, (product) => {
        expect(product.asset).toEqual(FINE);
        expect(product.lots).toEqual(sorted.lots);
      });
    },
  );

  it('片方が配当を足していたら、黙って替えない', () => {
    const paid: Product = {
      ...other,
      dividends: [{ id: careIdOf(9), month: 6, amount: 5, checkedAt: 1 }],
      editedAt: 6,
    };
    const sorted = done(sortCrypto(other, 5));
    for (const [mine, theirs] of [
      [sorted, paid],
      [paid, sorted],
    ] as const) {
      expect(merge(other, mine, theirs)).toMatchObject({ conflicts: [{ key: 'asset' }] });
    }
  });
});
