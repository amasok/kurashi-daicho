// 株式分割と併合を、入れる・直す・消す・その日に反映する・書き出す (docs/assets.md の「株式分割・併合」)。中身は架空のもの
import {
  type CalendarDate,
  heldLots,
  latestQuote,
  type Lot,
  newPriceSheet,
  priceUnit,
  type Product,
  withSheetPrices,
} from '@torisetsu/domain/library';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  isPlannedSplit,
  previewStockSplit,
  seenStockSplits,
  type StockSplitFields,
  stockSplitFields,
  toStockSplit,
} from '../src/contexts/library/application/stock-split-input.ts';
import type { Library, LibraryAccount } from '../src/contexts/library/index.ts';
import { isForm, routeOf, stockSplitPath } from '../src/contexts/library/ui/navigation.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  flush,
  newAccount,
  only,
} from './support/library.ts';

const ID = 'a0000000-0000-4000-8000-000000000001';
const SHEET = 'b0000000-0000-4000-8000-000000000001';
const NOW = 1_800_000_000_000; // 2027-01-15 (日本)
const DAY = 24 * 60 * 60_000;
const day = (text: string) => text as CalendarDate;
const TODAY = day('2027-01-15');
const [HARUTO, MIO] = ['000000000001', '000000000002'];
const LOTS: readonly Lot[] = [
  { id: HARUTO, holder: 'はると', quantity: 100, cost: 2000, boughtOn: day('2024-02-03') },
  { id: MIO, holder: 'みお', quantity: 33, cost: 2500 },
];
const STOCK = {
  ...{ format: 1, kind: 'asset', name: 'ほしぞら自動車', warranties: [], documents: [] },
  ...{ editedAt: 1, asset: { type: 'stock-jp', code: '0000' }, lots: LOTS },
  quotes: [{ on: '2027-01-04', price: 3000, checkedAt: NOW - 11 * DAY }],
  dividends: [{ id: '000000000003', month: 6, amount: 45, checkedAt: NOW - 20 * DAY }],
} as unknown as Product;
const fields = (part: Partial<StockSplitFields>, product = STOCK): StockSplitFields => ({
  ...stockSplitFields(undefined, product, TODAY),
  ...{ on: '2027-01-12', to: '5' },
  ...part,
});

describe('入力', () => {
  const read = (part: Partial<StockSplitFields>) => toStockSplit(fields(part), STOCK, TODAY);

  it('全部の持ち分に当てる。小数の比率は、整数の比率にする', () => {
    expect(read({})).toMatchObject({ from: 1, to: 5, lots: [{ id: HARUTO }, { id: MIO }] });
    expect(read({ to: '1.5' })).toMatchObject({ from: 2, to: 3 });
    expect(read({ excluded: [MIO] })).toMatchObject({ lots: [{ id: HARUTO }] });
    expect(read({ counts: { [MIO]: '0' } })).toMatchObject({ lots: [{}, { quantity: 0 }] });
  });

  it.each([
    [{ on: '' }, 'on'],
    [{ to: '' }, 'to'],
    [{ to: '1' }, 'to'],
    [{ to: '0' }, 'to'],
    [{ from: '-1' }, 'to'],
    [{ counts: { [MIO]: '' } }, `count-${MIO}`],
  ])('%j なら、直す欄を返す', (part, expected) => {
    expect(read(part)).toBe(expected);
  });

  it('前と後を並べる。端数の出た持ち分だけ、切り捨てた数を出す', () => {
    const input = read({ from: '10', to: '1' });
    if (typeof input === 'string') throw new Error(input);
    const preview = previewStockSplit(STOCK, input, undefined, TODAY);
    if (!preview || typeof preview === 'string') throw new Error(preview);
    expect(
      preview.lots.map(({ before, after, rounded }) => [before, after, rounded]),
    ).toMatchObject([
      [{ quantity: 100, average: 2000 }, { quantity: 10, average: 20_000 }, undefined],
      [{ quantity: 33, average: 2500 }, { quantity: 3, average: 25_000 }, '3'],
    ]);
    expect(preview.dividends).toEqual([{ id: '000000000003', month: 6, before: 45, after: 450 }]);
  });

  it('権利落ち日を過ぎていれば、効力が出る日が先でも、端数の数を入れて外せる', () => {
    // 1 月 18 日の権利落ち日は 14 日、20 日の権利落ち日は 18 日
    expect(isPlannedSplit(STOCK, { on: day('2027-01-18') }, TODAY)).toBe(false);
    expect(isPlannedSplit(STOCK, { on: day('2027-01-20') }, TODAY)).toBe(true);
    const part = { on: '2027-01-18', from: '10', to: '1', counts: { [MIO]: '4' } };
    const input = read({ ...part, excluded: [HARUTO] });
    if (typeof input === 'string') throw new Error(input);
    const preview = previewStockSplit(STOCK, input, undefined, TODAY);
    if (!preview || typeof preview === 'string') throw new Error(preview);
    expect(preview.lots).toMatchObject([{ isExcluded: true }, { after: { quantity: 4 } }]);
  });

  it('先の日付なら、それより前の予定を当てた数から始める', () => {
    const planned: Product = {
      ...STOCK,
      stockSplits: [
        { id: '00000000000a', on: day('2027-03-02'), from: 1, to: 2 },
        { id: '00000000000b', on: day('2027-06-01'), from: 1, to: 4 },
      ],
    };
    const input = { on: day('2027-06-01'), from: 1, to: 3 };
    const preview = previewStockSplit(planned, input, '00000000000b', TODAY);
    if (!preview || typeof preview === 'string') throw new Error(preview);
    expect(preview.lots[0]).toMatchObject({
      ...{ before: { quantity: 200 }, after: { quantity: 600 }, isExcluded: false },
    });
  });
});

it('画面の行き先は、足すのも直すのも、入力の途中として扱う', () => {
  for (const splitId of [undefined, HARUTO]) {
    const path = stockSplitPath(ID, splitId);
    expect(routeOf(path)).toMatchObject({
      screen: 'stock-split',
      id: ID,
      entryId: splitId ?? null,
    });
    expect(isForm(path)).toBe(true);
  }
});

describe('保管庫', () => {
  let server: FakeLibraryServer;
  let account: LibraryAccount;
  let device: FakeDevice;
  const deviceOf = () => new FakeDevice(server, [account.vaults[0]?.id ?? '']);
  const place = (product: object, id = ID, version = 1) =>
    server.write(account, id, version, JSON.stringify(product));
  const productOf = (library: Library) => only(library).product as Product;
  const holding = (product: Product) =>
    heldLots(product).map(({ quantity, average }) => [quantity, average]);
  const split = (library: Library, part: Partial<StockSplitFields>) => {
    const product = productOf(library);
    const input = toStockSplit(fields(part, product), product, TODAY);
    if (typeof input === 'string') throw new Error(input);
    return library.entries.addStockSplit(ID, seenStockSplits(product), input);
  };

  beforeEach(async () => {
    server = new FakeLibraryServer();
    account = await newAccount('haruto');
    device = deviceOf();
    await place(STOCK);
  });

  it('入れると全員の数・買値・配当・値段が直り、取り消すと戻る', async () => {
    const library = await device.open(account);
    expect(await split(library, {})).toBeNull();
    const after = productOf(library);
    expect(holding(after)).toEqual([
      [500, 400],
      [165, 500],
    ]);
    expect(after.dividends?.[0]?.amount).toBe(9);
    expect(latestQuote(after, TODAY)?.price).toBe(600);
    const [made] = after.stockSplits ?? [];
    const seen = seenStockSplits(after);
    expect(await library.entries.removeStockSplit(ID, seen, made?.id ?? '')).toBeNull();
    const undone = productOf(library);
    expect([undone.stockSplits, undone.trades]).toEqual([undefined, undefined]);
    expect([undone.quotes, undone.dividends]).toEqual([STOCK.quotes, STOCK.dividends]);
    expect(holding(undone)).toEqual([
      [100, 2000],
      [33, 2500],
    ]);
  });

  it('見せていた数が変わっていたら断り、近い日付と、同じ日も断る', async () => {
    const library = await device.open(account);
    const old = productOf(library);
    await split(library, {});
    const input = toStockSplit(fields({ on: '2026-11-02' }), old, TODAY);
    if (typeof input === 'string') throw new Error(input);
    expect(await library.entries.addStockSplit(ID, seenStockSplits(old), input)).toBe('changed');
    expect(await split(library, { to: '2' })).toBe('split-exists');
    expect(await split(library, { on: '2027-01-13' })).toBe('split-close');
    expect(await split(library, { on: '2026-11-02', to: '2' })).toBeNull();
    expect(holding(productOf(library))[0]).toEqual([1000, 200]);
  });

  it('計算できない額の記録が届いても、ほかの記録は見え、開き直せる', async () => {
    const other = 'a0000000-0000-4000-8000-000000000002';
    const bad = {
      ...{ ...STOCK, name: '細工した記録' },
      dividends: [{ id: '000000000003', month: 6, amount: 1e21, checkedAt: 1 }],
      stockSplits: [{ id: '00000000000a', on: '2027-01-12', from: 1, to: 5 }],
    };
    // 覚えた端末。つながらなくても、控えから開く
    const kept = new FakeDevice(server, [account.accountId]);
    const library = await kept.open(account);
    await place(bad, other);
    await library.sync();
    expect(library.state().entries).toHaveLength(2);
    for (const offline of [false, true]) {
      server.offline = offline;
      const again = await kept.open(account);
      const names = () =>
        again
          .state()
          .entries.map(({ product }) => product.name)
          .sort();
      await expect.poll(names, { message: `offline: ${String(offline)}` }).toHaveLength(2);
      expect(names()).toEqual(['ほしぞら自動車', '細工した記録'].sort());
      expect(again.state().status).toBe('open');
    }
  });

  it('先の日付は予定のまま。その日に開くと、反映して見せ、前の版のために 1 度だけ書く', async () => {
    const library = await device.open(account);
    expect(await split(library, { on: '2027-01-20' })).toBeNull();
    await flush(library);
    expect(holding(productOf(library))[0]).toEqual([100, 2000]);
    const sent = server.sent.length;

    server.time += 5 * DAY;
    const others = [deviceOf(), deviceOf()];
    const opened = await Promise.all(others.map((each) => each.open(account)));
    for (const each of opened) {
      expect(holding(productOf(each))[0]).toEqual([500, 400]);
      await flush(each);
    }
    await flush(library);
    for (const each of [library, ...opened]) {
      expect(productOf(each).stockSplits).toMatchObject([{ done: true }]);
      expect(productOf(each).trades).toHaveLength(2);
      expect(only(each).waiting).toBeNull();
    }
    // 重なっても、増えるのは負けた端末の分だけ
    expect(server.sent.length - sent).toBeLessThanOrEqual(3);
    const settled = server.sent.length;
    await flush(library);
    expect(server.sent).toHaveLength(settled);
  });

  it('2 台で同時に入れても、1 回分になり、人に聞かない', async () => {
    const [first, second] = [await device.open(account), await deviceOf().open(account)];
    server.offline = true;
    await split(first, {});
    await split(second, {});
    server.offline = false;
    for (const library of [first, second, first]) await flush(library);
    for (const library of [first, second]) {
      expect(only(library).waiting).toBeNull();
      expect(productOf(library).stockSplits).toHaveLength(1);
      expect(holding(productOf(library))[0]).toEqual([500, 400]);
    }
  });

  it('まとめて入れた値段も直し、前の版が読む写しも作る', async () => {
    const quote = { on: day('2027-01-06'), price: 3100, checkedAt: NOW - 9 * DAY };
    const sheet = withSheetPrices(
      newPriceSheet(2027, NOW),
      [{ id: ID, unit: priceUnit(STOCK.asset) ?? '', quote }],
      { name: '架空のお手伝いさん' },
      NOW,
    );
    await place(sheet ?? {}, SHEET);
    const library = await device.open(account);
    await split(library, {});
    expect(latestQuote(productOf(library), TODAY)?.price).toBe(620);
    const editor = library.edit(ID);
    expect(editor.start?.quotes).toMatchObject([
      { on: '2027-01-04', price: 3000 },
      { on: '2027-01-07', price: 620 },
    ]);
  });

  it('書き出しには、分割の行と予定が入り、前の版のための写しは入らない', async () => {
    const library = await device.open(account);
    await split(library, {});
    await split(library, { on: '2027-04-01', to: '2' });
    const { csv } = await exportedBy(library.exportAll());
    expect(csv).toContain('2027-01-12 株式分割 1 → 5 後は 500 株');
    expect(csv).toContain('2027-04-01 株式分割 1 → 2 の予定');
    expect(csv).not.toContain('実際の数に合わせた');
    expect(csv).not.toContain('2027-01-12 600');
  });
});
