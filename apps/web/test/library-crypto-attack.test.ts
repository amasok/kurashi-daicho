// 暗号資産の欄を壊しにいく: 保存した値を欄に入れて読み直しても、単位が混ざらない。値は架空のもの
import type { Asset, CalendarDate, Lot, Product } from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  lotFields,
  quoteFields,
  toLot,
  toQuote,
} from '../src/contexts/library/application/asset-input.ts';
import { toTrade, tradeFields } from '../src/contexts/library/application/trade-input.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const FINE: Asset = { type: 'crypto', per: 10_000 };
const CHEAP: Asset = { type: 'crypto', per: 1_000_000 };
const LOT = '000000000001';

/** 記録の数と値段。いちばん小さいものと、大きいもの */
const STORED = [
  [FINE, 0.0001, 0.0001],
  [FINE, 9_999_999_999, 999_999_999],
  [CHEAP, 1, 0.0001],
  [CHEAP, 9_999_999_999, 999_999_999],
  [CHEAP, 0.0001, 0.0009],
] as const;

describe.each(STORED)('%j 数 %d 値段 %d', (asset, quantity, price) => {
  const lot: Lot = { id: LOT, quantity, cost: price };
  const product: Product = {
    ...{ format: 1, kind: 'asset', name: '架空コイン', asset, warranties: [], documents: [] },
    ...{ editedAt: 1, lots: [lot] },
  };

  it('持ち分と値段の欄は、指数表記にせず、そのまま読み直せる', () => {
    const fields = lotFields(lot, asset);
    expect(`${fields.quantity} ${fields.cost}`).not.toMatch(/e/);
    expect(toLot(LOT, fields, asset, lot)).toMatchObject({ quantity, cost: price });
    // 前の値がなくても (打ち直した)、同じになる
    expect(toLot(LOT, fields, asset)).toMatchObject({ quantity, cost: price });
    const quote = { on: day('2026-12-28'), price, checkedAt: 1 };
    expect(toQuote(quoteFields(quote, TODAY, asset), asset, TODAY)).toMatchObject({ price });
  });

  it.each(['buy', 'adjust'] as const)('%s の欄も、そのまま読み直せる', (kind) => {
    const trade = {
      ...{ id: '000000000002', lotId: LOT, on: day('2026-12-01'), kind, quantity },
      ...(kind === 'adjust' ? { cost: price } : { price }),
    };
    const fields = tradeFields(trade, TODAY, asset);
    const read = toTrade(trade, fields, product, TODAY);
    expect(read).toMatchObject(kind === 'adjust' ? { quantity, cost: price } : { quantity, price });
  });
});
