// 消耗品の記録を壊しにいく。暗号文の実際の長さと断る境目、1 つ前の画面の直し、画面の関数。中身は架空のもの
import {
  encryptRecord,
  generateVaultKey,
  importVaultKey,
  recordKeyFromVaultKey,
} from '@torisetsu/crypto';
import {
  addPurchase,
  MAX_LIVE_RECORD_BYTES,
  parseProduct,
  type Product,
  type Purchase,
  removePurchase,
  replacePurchase,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { parseProduct as parsePrevious } from '../../../packages/domain/src/library/before-supplies.fixture.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  groupByPurchase,
  hasMoney,
  hasNotice,
  listDeadlines,
  listDeleted,
  listDisposed,
  listMoney,
  listProducts,
  search,
  usageOf,
  usedKinds,
} from '../src/contexts/library/application/lists.ts';
import { exportedBy, personalOnly, text } from './support/library.ts';

const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const TODAY = '2026-12-28' as Purchase['on'];
const supply = (extra: object = {}): Product => ({
  ...{ format: 1, kind: 'supply', name: '架空の洗剤', warranties: [], documents: [] },
  ...{ editedAt: 1_800_000_000_000 },
  ...extra,
});
const bought = (number: number, rest: Partial<Purchase> = {}): Purchase => ({
  ...{ id: id(number), on: '2026-10-01' as Purchase['on'], price: 100 },
  ...rest,
});

const key = await recordKeyFromVaultKey(await importVaultKey(generateVaultKey()));
const context = { vault: id(1), keyVersion: 1, type: 'product', id: id(2), version: 1 };
const sealedLength = async (product: Product) =>
  (await encryptRecord(key, context, new TextEncoder().encode(JSON.stringify(product)))).length;

/** 絵文字、全角、引用符、改行、バックスラッシュ、制御文字 */
const NASTY = ['😀', '洗', 'é', '"', '\\', 'a\nb', '\u0001', 'a\u2028', '%41', '👨‍👩‍👧'];

/** 入力した文字を混ぜて、上限の少し手前まで埋める */
function nearLimit(seed: number): Product {
  const fill = (length: number) => {
    const piece = NASTY[seed % NASTY.length] ?? 'a';
    return piece.repeat(Math.floor(length / piece.length));
  };
  // 知らない項目の、サロゲートの片割れ
  const later = '\ud800x\udfff';
  const one = bought(100, { shop: fill(40), note: fill(100) });
  const each = new TextEncoder().encode(JSON.stringify(one)).length;
  const count = Math.min(99, Math.floor((MAX_LIVE_RECORD_BYTES - 1500) / (each + 1)));
  return supply({
    later,
    purchases: Array.from({ length: count }, (_, index) => ({ ...one, id: id(100 + index) })),
  });
}

describe('31 KiB の境目', () => {
  it.each(NASTY.map((piece, seed) => [JSON.stringify(piece), seed] as const))(
    '%s を混ぜても、暗号文がちょうど 31 KiB までは足せて、1 バイト超えると断る',
    async (_, seed) => {
      let product = nearLimit(seed);
      // 名前は 100 文字までなので、知らない項目で残りを詰める
      const input = { id: id(9999), on: TODAY, price: 1 };
      const trial = addPurchase(product, input, product.editedAt);
      if (typeof trial === 'string') throw new Error(trial);
      const room = MAX_LIVE_RECORD_BYTES - (await sealedLength(trial)) - ',"pad":""'.length;
      expect(room).toBeGreaterThan(0);
      const withPad = (length: number) => ({ ...product, pad: 'p'.repeat(length) }) as Product;

      const exact = addPurchase(withPad(room), input, product.editedAt);
      if (typeof exact === 'string') throw new Error(exact);
      expect(await sealedLength(exact)).toBe(MAX_LIVE_RECORD_BYTES);
      expect(parseProduct(JSON.stringify(exact)).status).toBe('editable');

      product = withPad(room + 1);
      const before = JSON.stringify(product);
      expect(addPurchase(product, input, product.editedAt)).toBe('too-large');
      expect(JSON.stringify(product)).toBe(before);
    },
  );

  it('超えた記録も、短くする直しと消すことはできる。長くする直しは断り、元は変わらない', async () => {
    const full = nearLimit(1);
    const purchases = full.purchases ?? [];
    const over = { ...full, pad: 'p'.repeat(5000) } as Product;
    expect(await sealedLength(over)).toBeGreaterThan(MAX_LIVE_RECORD_BYTES);
    const before = JSON.stringify(over);
    const [first] = purchases;
    if (!first) throw new Error('ない');
    const shorter = replacePurchase(over, { ...first, note: '短い' }, over.editedAt);
    expect(shorter).toBeTypeOf('object');
    expect(replacePurchase(over, { ...first, price: 1_000_000 }, over.editedAt)).toBe('too-large');
    expect(addPurchase(over, { id: id(9999), on: TODAY, price: 1 }, over.editedAt)).toBe(
      'too-large',
    );
    expect(removePurchase(over, first.id, over.editedAt).purchases).toHaveLength(
      purchases.length - 1,
    );
    expect(JSON.stringify(over)).toBe(before);
  });

  it('店とメモにサロゲートの片割れを入れると断り、改行は店では消える', () => {
    const product = supply();
    for (const field of ['shop', 'note', 'unit'] as const) {
      const input = { id: id(1), on: TODAY, price: 1, quantity: 1, [field]: 'a\ud800' };
      expect(addPurchase(product, input, 1)).toBe('invalid');
    }
    const added = addPurchase(product, { id: id(1), on: TODAY, price: 1, shop: 'a\r\nb' }, 1);
    if (typeof added === 'string') throw new Error(added);
    expect(added.purchases?.[0]?.shop).not.toMatch(/[\r\n]/);
  });
});

/** 知らない項目、範囲を外れた値、100 を超えた並びまで入った記録 */
const stuffed = supply({
  standard: { quantity: -1, unit: '単位'.repeat(20), later: { deep: [1] } },
  purchases: Array.from({ length: 150 }, (_, index) =>
    bought(index, { price: -5, quantity: 1e300, shop: '長'.repeat(200), note: '"\n😀' }),
  ),
  future: { kept: true },
});

it('1 つ前の画面で製品として直しても、標準の量・買った記録・種類・知らない項目が残る', () => {
  const read = parsePrevious(JSON.stringify(stuffed));
  if (read.status !== 'editable') throw new Error(read.status);
  // 1 つ前の画面が足せる、製品の項目
  const edited = {
    ...read.product,
    ...{ purchasedOn: TODAY, price: 100, maker: '架空' },
    warranties: [{ id: id(7), type: 'maker' as const, months: 12 }],
    payments: [{ id: id(8), name: '架空の定期便' }],
  };
  const back = parseProduct(JSON.stringify(edited));
  if (back.status !== 'editable') throw new Error(back.status);
  expect(back.product).toEqual({
    ...stuffed,
    ...{ purchasedOn: TODAY, price: 100, maker: '架空' },
    warranties: edited.warranties,
    payments: edited.payments,
  });
});

describe('消耗品の記録があるときの、画面の関数', () => {
  const products = [
    supply(),
    stuffed,
    supply({ name: '手放したもの', disposedOn: TODAY, purchases: [bought(1)] }),
    supply({ name: '消したもの', deletedAt: 1_800_000_000_000 }),
    supply({ name: '日が極端', purchases: [bought(1, { on: '2999-12-31' as Purchase['on'] })] }),
  ];
  const entries = products.map((product, index) => ({
    id: id(index),
    vaultId: id(1),
    product,
    expired: [],
  })) as unknown as Parameters<typeof listProducts>[0];

  it('一覧・検索・期限・お金の関数が壊れず、期限とお金に混ざらない', () => {
    const items = listProducts(entries, TODAY);
    expect(items.length).toBeGreaterThan(0);
    expect(search(items, '消耗品')).toHaveLength(items.length);
    expect(listDeadlines(entries, TODAY)).toEqual({
      ...{ urgent: undefined, moreUrgent: 0 },
      ...{ overdue: [], within30Days: [], withinHalfYear: [], later: [] },
    });
    expect(listMoney(items, TODAY)).toEqual({ monthly: 0, yearly: 0, paying: [], changes: [] });
    expect([hasMoney(entries), hasNotice(entries)]).toEqual([false, false]);
    expect(usedKinds(items)).toEqual(['supply']);
    expect(usageOf(entries).products).toBe(products.length);
    expect(listDisposed(entries).length).toBe(1);
    expect(listDeleted(entries).length).toBe(1);
    expect(() => groupByPurchase(items)).not.toThrow();
  });

  it('書き出しが壊れず、JSON に全部の項目が入る', async () => {
    const items = products.map((product, index) => ({ id: id(index), product }));
    const { files, csv } = await exportedBy(
      exportProducts(personalOnly(items), 1_800_000_000_000, () => {
        throw new Error('ファイルはない');
      }),
    );
    const json = [...files].find(([path]) => path.endsWith('products.json'))?.[1];
    const out = JSON.parse(text(json)) as { products: { id: string }[] };
    expect(out.products).toContainEqual({ ...stuffed, id: id(1) });
    expect(csv).toContain('消耗品');
  });
});
