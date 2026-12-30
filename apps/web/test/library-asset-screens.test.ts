// 資産の入力と、保存と、書き出し (docs/assets.md の A-1)。中身は架空のもの
import {
  addedByAgent,
  type Asset,
  type CalendarDate,
  type Conflict,
  type Lot,
  parseProduct,
  type Product,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import {
  assetNamesIn,
  goldPurchases,
  holdingText,
  lotFields,
  type LotFields,
  lotMistake,
  pricedUnitText,
  splitFields,
  type SplitPlanFields,
  splittableLots,
  toLot,
  toQuote,
  toSplit,
  toSplitPlan,
  typeName,
} from '../src/contexts/library/application/asset-input.ts';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  hasMoney,
  hasPayments,
  listProducts,
  search,
} from '../src/contexts/library/application/lists.ts';
import { parseDecimal, parseUnitPrice } from '../src/contexts/library/application/price.ts';
import {
  applyInput,
  firstMistake,
  newInput,
  toInput,
} from '../src/contexts/library/application/product-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import {
  priceText,
  shorteningText,
  showsAmount,
  sideText,
  signedPriceText,
  uncheckedText,
} from '../src/contexts/library/ui/messages.ts';
import {
  isForm,
  lotPath,
  NEW_ASSET_PATH,
  profilePath,
  quotePath,
  routeOf,
  splitPath,
  STALE_ASSETS_PATH,
} from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-28');
const id = (number: number) => String(number).padStart(12, '0');
const STOCK: Asset = { type: 'stock-jp', code: '0000', sector: '輸送用機器' };
const GOLD: Asset = { type: 'gold', purity: '99.99%' };
const asset = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', asset: STOCK },
  ...{ warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const lot = (number: number, part: Partial<Lot> = {}): Lot => ({
  ...{ id: id(number), quantity: 100 },
  ...part,
});
const BAR = lot(1, {
  ...{ holder: 'はると', account: '貸金庫', quantity: 3, weight: 1000 },
  ...{ cost: 4300, boughtOn: day('2012-05-18'), shop: 'かがやき貴金属' },
});
const entry = (product: Product, part: Partial<ProductEntry> = {}): ProductEntry => ({
  ...{ id: 'p', vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
  ...part,
});

/** 1 つの記録だけを置いた端末 */
function device(start: Product) {
  const held = { product: start };
  const entries = createEntries({
    amend: (_id, decide) => {
      const decided = decide(held.product);
      if (typeof decided === 'string') return Promise.resolve(decided);
      held.product = decided;
      return Promise.resolve(null);
    },
    now: () => 5,
  });
  return { held, entries };
}
const fields = (part: Partial<LotFields>): LotFields => ({ ...lotFields(), ...part });

describe('数の読み取り', () => {
  it.each([
    ['2650', 2650],
    ['２，６５０．５', 2650.5],
    ['1,234,567.8901', 1_234_567.8901],
    ['0.1', 0.1],
    ['1.00001', undefined],
    ['12,34', undefined],
    ['1.', undefined],
    ['.5', undefined],
    ['-1', undefined],
    ['1e3', undefined],
    ['', undefined],
  ])('%s', (text, value) => {
    expect(parseDecimal(text)).toBe(value);
  });

  it('値段には、¥ と円が付いてもよい。上限を超えたら断る', () => {
    expect(parseUnitPrice('¥2,650.25')).toBe(2650.25);
    expect(parseUnitPrice('2650 円')).toBe(2650);
    expect(parseUnitPrice('99999999999')).toBeUndefined();
  });

  it('小数 4 桁まで出し、差には + を付ける', () => {
    expect(priceText(28_123.4567)).toBe('28,123.4567円');
    expect([1000, -1000, 0].map(signedPriceText)).toEqual(['+1,000円', '-1,000円', '0円']);
  });
});

describe('登録と編集', () => {
  const input = (part: Partial<LotFields> = {}, type = 'stock-jp') => {
    const blank = newInput('asset', TODAY);
    if (!blank.first) throw new Error('はじめの項目がない');
    return {
      ...{ ...blank, name: 'ほしぞら自動車', asset: { ...blank.asset, type } },
      first: { ...blank.first, lot: fields(part) },
    };
  };

  it('名前だけでも、持ち分と一緒でも登録できる', () => {
    const plain = applyInput(null, input(), 5);
    expect(plain).toMatchObject({ kind: 'asset', asset: { type: 'stock-jp' } });
    expect(plain).not.toHaveProperty('lots');
    const held = applyInput(null, input({ holder: ' はると ', quantity: '1,000' }), 5);
    expect(held?.lots).toEqual([
      { id: expect.any(String) as string, holder: 'はると', quantity: 1000 },
    ]);
    expect(applyInput(null, input({}, 'fund'), 5)?.asset).toEqual({ type: 'fund', per: 10_000 });
  });

  it('持ち分に何か入れたら、数を聞く。欄の名前を返す', () => {
    expect(firstMistake(input({ holder: 'はると' }))).toEqual({ item: 'lot', id: 'quantity' });
    expect(applyInput(null, input({ holder: 'はると' }), 5)).toBeNull();
    expect(firstMistake(input({ quantity: '1' }, 'gold'))).toEqual({ item: 'lot', id: 'weight' });
    expect(firstMistake(input())).toBeNull();
    // 種類を替えて見えなくなった欄は、数えない
    expect(firstMistake(input({ wrapper: 'specific' }, 'gold'))).toBeNull();
    expect(firstMistake(input({ weight: '100' }))).toBeNull();
  });

  it('編集しても、画面に出していない項目・持ち分・値段・会社のことは残る', () => {
    const before = asset({
      asset: { ...STOCK, purity: '残す', profile: { text: 'あ', on: TODAY }, per: 100 },
      lots: [lot(1)],
      quotes: [{ on: TODAY, price: 1, checkedAt: 1 }],
      place: '使わない項目',
    });
    const start = toInput(before);
    const saved = applyInput(before, { ...start, asset: { ...start.asset, code: '' } }, 5);
    expect(saved).toEqual({
      ...before,
      asset: {
        ...STOCK,
        code: undefined,
        purity: '残す',
        profile: { text: 'あ', on: TODAY },
        per: 100,
      },
      editedAt: 5,
    });
    expect(applyInput(before, { ...start, asset: { ...start.asset, type: 'gold' } }, 5)).toBeNull();
  });
});

describe('持ち分の入力', () => {
  it.each([
    ['quantity', { quantity: '' }],
    ['quantity', { quantity: '0' }],
    ['quantity', { quantity: '1.23456' }],
    ['cost', { quantity: '1', cost: 'たぶん 100' }],
    ['boughtOn', { quantity: '1', boughtOn: '2026-12-29' }],
    ['holder', { quantity: '1', holder: 'あ'.repeat(41) }],
    [null, { quantity: '0.5', cost: '１，２３４．５' }],
  ] as const)('%s: %o', (mistake, part) => {
    expect(lotMistake(fields(part), STOCK, TODAY)).toBe(mistake);
  });

  it('触っていない欄は、範囲を外れた値でも、そのまま残す', () => {
    const before = lot(1, { cost: -5, wrapper: 'nisa-kids', boughtOn: day('2030-01-01') });
    const input = { ...lotFields(before), account: 'ひかり証券' };
    expect(lotMistake(input, STOCK, TODAY, before)).toBeNull();
    expect(toLot(id(1), input, STOCK, before)).toMatchObject({ ...before, account: 'ひかり証券' });
  });

  it('前に使った名前を候補に出す。書き方の違いはまとめ、金の保管場所と証券会社は混ぜない', () => {
    const entries = [
      entry(asset({ lots: [lot(1, { holder: 'はると', account: 'ひかり証券' })] })),
      entry(asset({ lots: [lot(1, { holder: 'ハルト', account: 'ひかり 証券' }), lot(2)] })),
      entry(asset({ asset: GOLD, lots: [{ ...BAR, holder: 'みお' }] })),
      entry(asset({ lots: [lot(1, { holder: '別の保管庫' })] }), { vaultId: 'other' }),
      entry(asset({ lots: [lot(1, { holder: '消した' })], deletedAt: 1 })),
    ];
    expect(assetNamesIn(entries, 'mine', STOCK)).toEqual({
      ...{ holders: ['はると', 'みお'], accounts: ['ひかり証券'], shops: ['かがやき貴金属'] },
      ...{ sectors: ['輸送用機器'], regions: [] },
    });
    expect(assetNamesIn(entries, 'mine', GOLD).accounts).toEqual(['貸金庫']);
  });

  it('見せていたものから変わっていたら、上書きしない', async () => {
    const { held, entries } = device(asset({ lots: [lot(1)] }));
    expect(await entries.editLot('p', lot(1, { quantity: 9 }), lot(1))).toBe('changed');
    expect(await entries.removeLot('p', lot(1, { quantity: 9 }))).toBe('changed');
    expect(await entries.editLot('p', lot(1), lot(1, { quantity: 50 }))).toBeNull();
    expect(held.product.lots).toEqual([lot(1, { quantity: 50 })]);
    expect(await entries.addLot('p', lot(1))).toBe('changed');
    const full = device(asset({ lots: Array.from({ length: 20 }, (_, each) => lot(each)) }));
    expect(await full.entries.addLot('p', lot(99))).toBe('too-many-lots');
  });
});

describe('精錬分割の入力', () => {
  const PLAN: SplitPlanFields = {
    ...{ id: id(1), count: '1', on: '2024-09-03', shop: 'かがやき貴金属' },
    ...{ fee: '165,000', weight: '100', into: '10' },
  };
  const bars = asset({ asset: GOLD, lots: [BAR] });

  it.each([
    ['on', { on: '' }],
    ['on', { on: '2026-12-29' }],
    ['count', { count: '4' }],
    ['count', { count: '0' }],
    ['weight', { weight: '0' }],
    ['into', { into: '1.5' }],
    ['heavier', { weight: '101' }],
    ['fee', { fee: '高い' }],
  ])('%s: %o', (mistake, part) => {
    expect(toSplitPlan({ ...PLAN, ...part }, BAR, TODAY)).toBe(mistake);
  });

  it('一部を分割し、分割した記録を直し、取り消すと元に戻る', async () => {
    const { held, entries } = device(bars);
    const plan = toSplitPlan(PLAN, BAR, TODAY);
    if (typeof plan === 'string') throw new Error(plan);
    expect(await entries.splitLot('p', BAR, plan)).toBeNull();
    expect(held.product.lots).toMatchObject([
      { id: id(1), quantity: 2 },
      { quantity: 10, weight: 100, split: { quantity: 1, into: 10, fee: 165_000 } },
    ]);
    // 2 つに分かれても、買ったのは 1 回。もう一度は分割できない
    expect(goldPurchases(held.product)).toMatchObject([
      { lotId: id(1), lot: { quantity: 3, weight: 1000 } },
    ]);
    expect(splittableLots(held.product).map((each) => each.id)).toEqual([id(1)]);

    const received = held.product.lots?.[1];
    if (!received?.split) throw new Error('分割がない');
    const { split } = received;
    // 9 本を売った。買値は、残りの 1 本の分だけになる
    const sold = { ...splitFields(split, 10), fee: '' };
    const changed = toSplit(sold, split, { quantity: 1, weight: 100 }, TODAY);
    if (typeof changed === 'string') throw new Error(changed);
    const left = { ...received, quantity: 1, split: changed };
    expect(await entries.editLot('p', received, left)).toBeNull();
    expect(held.product.lots?.[1]?.split).toEqual({
      ...{ on: '2024-09-03', shop: 'かがやき貴金属', weight: 1000, quantity: 1, into: 10 },
    });
    const now = held.product.lots?.[1];
    if (!now) throw new Error('持ち分がない');
    expect(await entries.undoSplit('p', now)).toBeNull();
    expect(held.product.lots).toEqual([BAR]);
  });

  it('いまの本数が受け取った本数より多いか、前より重ければ、直してもらう', () => {
    const split = { on: day('2024-09-03'), weight: 1000, quantity: 1, into: 10 };
    const now = { quantity: 11, weight: 100 };
    expect(toSplit(splitFields(split, 10), split, now, TODAY)).toBe('more');
    const more = { ...splitFields(split, 10), into: '11' };
    expect(toSplit(more, split, now, TODAY)).toBe('heavier');
  });
});

describe('値段と会社のこと', () => {
  it('同じ日なら置き換え、確かめた時刻を付ける。先の日付は断る', async () => {
    expect(toQuote({ on: '2026-12-29', price: '1' }, STOCK, TODAY)).toBe('on');
    expect(toQuote({ on: TODAY, price: '' }, STOCK, TODAY)).toBe('price');
    const { held, entries } = device(asset({ quotes: [{ on: TODAY, price: 1, checkedAt: 1 }] }));
    const quote = toQuote({ on: TODAY, price: '2,650.5' }, STOCK, TODAY);
    if (typeof quote === 'string') throw new Error(quote);
    expect(await entries.addQuote('p', quote)).toBeNull();
    const [seen] = held.product.quotes ?? [];
    expect(seen).toEqual({ on: TODAY, price: 2650.5, checkedAt: 5 });
    if (!seen) throw new Error('値段がない');
    expect(await entries.editQuote('p', { ...seen, price: 3 }, quote)).toBe('changed');
    const moved = { on: day('2026-12-01'), price: 10 };
    expect(await entries.editQuote('p', seen, moved)).toBeNull();
    expect(held.product.quotes).toEqual([{ ...moved, checkedAt: 5 }]);
    expect(await entries.removeQuote('p', { ...moved, checkedAt: 5 })).toBeNull();
    expect(held.product).not.toHaveProperty('quotes');
  });

  it('会社のことを書いて、空にする', async () => {
    const { held, entries } = device(asset());
    const profile = { text: '架空の会社', on: TODAY };
    expect(await entries.editProfile('p', undefined, profile)).toBeNull();
    expect(held.product.asset).toEqual({ ...STOCK, profile });
    expect(await entries.editProfile('p', undefined, profile)).toBe('changed');
    expect(await entries.editProfile('p', profile, { ...profile, text: '' })).toBeNull();
    expect(held.product.asset).toEqual(STOCK);
  });
});

describe('ほかの画面', () => {
  it('一覧に出て、持ち主や口座でも探せる。資産だけでも「お金」を出す', () => {
    const product = asset({ lots: [lot(1, { holder: 'はると', account: 'ひかり証券' })] });
    const items = listProducts([entry(product)], TODAY);
    for (const query of ['ハルト', 'ひかり', '0000', '資産']) {
      expect(search(items, query)).toHaveLength(1);
    }
    expect(hasMoney([entry(product)])).toBe(true);
    expect(hasPayments([entry(product)])).toBe(false);
    expect(hasMoney([entry({ ...product, disposedOn: TODAY })])).toBe(false);
    expect(hasMoney([entry({ ...product, deletedAt: 1 })])).toBe(false);
  });

  it('場所を読み、入力の画面とみなす', () => {
    const owner = crypto.randomUUID();
    const paths = [
      [lotPath(owner), { screen: 'lot', id: owner, entryId: null }],
      [lotPath(owner, id(1)), { screen: 'lot', id: owner, entryId: id(1) }],
      [quotePath(owner), { screen: 'quote', id: owner, entryId: null }],
      [quotePath(owner, TODAY), { screen: 'quote', id: owner, entryId: TODAY }],
      [splitPath(owner), { screen: 'split', id: owner }],
      [profilePath(owner), { screen: 'profile', id: owner }],
    ] as const;
    for (const [path, route] of paths) {
      expect(routeOf(path)).toEqual(route);
      expect(isForm(path)).toBe(true);
    }
  });

  it('値段の更新は「お金」の下に開き、資産の登録は種類を選ばせない', () => {
    expect(routeOf(STALE_ASSETS_PATH)).toEqual({ screen: 'stale-assets' });
    expect(isForm(STALE_ASSETS_PATH)).toBe(false);
    expect(routeOf(NEW_ASSET_PATH)).toEqual({ screen: 'new', kind: 'asset' });
    expect(isForm(NEW_ASSET_PATH)).toBe(true);
  });

  it('重なった持ち分は、金額を隠せる形で見せる', () => {
    const split = { on: day('2024-09-03'), weight: 1000, quantity: 1, into: 10, fee: 165_000 };
    const conflict: Conflict & { readonly key: string } = {
      ...{ item: 'lot', key: `lot:${id(1)}`, theirs: undefined },
      mine: { ...BAR, weight: 100, quantity: 10, split },
    };
    const own = asset({ asset: GOLD });
    expect(showsAmount(conflict)).toBe(true);
    const text = sideText(conflict, 'mine', own);
    expect(text).toContain('100 g × 10 本');
    expect(text).toContain('買値 1 g 4,300円');
    expect(text).toContain('手数料 165,000円');
    expect(sideText(conflict, 'mine', own, {}, true)).not.toMatch(/4,300|165,000/);
    expect(sideText(conflict, 'theirs', own)).toBe('なし');
  });

  it('エージェントが入れたものを、名前で伝える', () => {
    const product = asset({ lots: [lot(1)], quotes: [{ on: TODAY, price: 1, checkedAt: 1 }] });
    expect(uncheckedText(addedByAgent(product, '架空', 5))).toBe(
      '名前、銘柄のこと、持ち分 1 つ、値段 1 つ',
    );
  });

  it('大きすぎるときは、持ち分を短くするように伝える', () => {
    const long = 'あ'.repeat(40);
    const lots = Array.from({ length: 20 }, (_, each) => lot(each, { holder: long }));
    expect(shorteningText(asset({ lots, note: 'メモ' }))).toContain('持ち分');
  });

  it('分ける前の「海外株・ETF」は、編集で選び直すまで、そのまま残る', () => {
    const old = asset({ asset: { type: 'stock-foreign', code: 'ZZZZ' } });
    const opened = toInput(old);
    expect(opened.asset).toMatchObject({ type: 'stock-foreign', isUnsorted: true });
    const kept = applyInput(old, { ...opened, name: '新しい名前' }, 5);
    expect(kept?.asset).toEqual(old.asset);
    const pick = (type: string) =>
      applyInput(old, { ...opened, asset: { ...opened.asset, type, isUnsorted: false } }, 5)?.asset;
    expect(pick('stock-foreign')).toEqual({ ...old.asset, typeChosen: true });
    expect(pick('etf')).toEqual({ ...old.asset, type: 'etf' });
  });

  it('種類の名前は、分けた後の「海外株」と、前からの「海外株・ETF」で違う', async () => {
    const types: Asset[] = [
      { type: 'stock-foreign' },
      { type: 'stock-foreign', typeChosen: true },
      { type: 'etf' },
    ];
    expect(types.map(typeName)).toEqual(['海外株・ETF', '海外株', 'ETF']);
    expect(types.map(pricedUnitText)).toEqual(['1 株', '1 株', '1 株']);
    const { csv } = await exportedBy(
      exportProducts(
        personalOnly(
          types.map((type, n) => ({ id: `r${String(n)}`, product: asset({ asset: type }) })),
        ),
        1,
        () => {
          throw new Error('ファイルはない');
        },
      ),
    );
    for (const type of types) expect(csv).toContain(`"${typeName(type)}"`);
  });

  it('新しい版が書いた資産の額は、書き出しの表で円にしない。JSON には残る', async () => {
    const lots = [lot(1, { cost: 111 })];
    const product = {
      ...asset({ lots, quotes: [{ on: TODAY, price: 222, checkedAt: 1 }] }),
      dividends: [{ id: id(2), month: 6, amount: 333, checkedAt: 1 }],
      dividendLog: [{ id: id(3), on: TODAY, amount: 444, received: 555 }],
      trades: [{ id: id(4), lotId: id(1), on: TODAY, kind: 'buy', quantity: 1, price: 666 }],
      format: 2,
    };
    const { json, csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv).toContain('ほしぞら自動車');
    expect(csv).toContain('額は、アプリを新しくしてから書き出してください');
    expect(csv).not.toMatch(/(111|222|333|444|555|666)/);
    expect(JSON.parse(json)).toMatchObject({ products: [{ format: 2, lots }] });
  });

  it('単位を、種類に合わせて書く', () => {
    expect([STOCK, { type: 'fund' }, GOLD, { type: 'other' }].map(pricedUnitText)).toEqual([
      ...['1 株', '1 万口', '1 g', '1 つ'],
    ]);
    expect(holdingText({ type: 'fund' }, { quantity: 12_345 })).toBe('12,345 口');
    expect(holdingText(GOLD, { quantity: 3, weight: 1000 })).toBe('1 kg × 3 本');
    expect(holdingText(GOLD, { quantity: 1, weight: 31.1035 })).toBe('31.1035 g × 1 本');
  });

  it('書き出しの JSON にはそのまま、CSV には読める形で入る', async () => {
    const product = asset({
      asset: { ...STOCK, profile: { text: '架空の\n会社', on: TODAY } },
      lots: [lot(1, { holder: '=はると', wrapper: 'specific', cost: 2000.5 })],
      quotes: [
        { on: TODAY, price: 2650, checkedAt: 1 },
        { on: day('2026-12-01'), price: 2600, checkedAt: 1 },
      ],
    });
    expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
    const { json, csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    const { asset: named, lots, quotes } = product;
    expect(JSON.parse(json)).toMatchObject({ products: [{ asset: named, lots, quotes }] });
    expect(csv).toContain('"日本株\n0000\n輸送用機器\n架空の 会社 (2026-12-28)"');
    expect(csv).toContain(`"'=はると 特定口座 100 株 買値 1 株 2000.5 円"`);
    expect(csv).toContain('"2026-12-01 1 株 2600 円\n2026-12-28 1 株 2650 円"');
  });
});
