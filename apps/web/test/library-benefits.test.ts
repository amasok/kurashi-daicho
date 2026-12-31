// 株主優待の入力・利回りの選び方・書き出し (docs/assets.md の「株主優待」)。中身は架空のもの
import {
  addedByAgent,
  type Asset,
  type Benefit,
  type CalendarDate,
  type Lot,
  type Product,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import {
  type BenefitFields,
  benefitFields,
  NO_STEP,
  previewBenefit,
  readBenefit,
  toBenefitInput,
} from '../src/contexts/library/application/benefit-input.ts';
import {
  benefitChoice,
  comingMonths,
  dividendRows,
  highChoices,
  listYields,
  totalOfRows,
} from '../src/contexts/library/application/dividends.ts';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry, VaultChoice } from '../src/contexts/library/index.ts';
import {
  shorteningText,
  showsAmount,
  sideText,
  uncheckedText,
} from '../src/contexts/library/ui/messages.ts';
import { benefitPath, isForm, routeOf } from '../src/contexts/library/ui/navigation.ts';
import {
  exportedBy,
  FakeDevice,
  FakeLibraryServer,
  newAccount,
  personalOnly,
} from './support/library.ts';

const TODAY = '2026-12-30' as CalendarDate;
let count = 0;
const nextId = () => String((count += 1)).padStart(12, '0');
const lot = (holder: string, quantity: number, cost?: number): Lot => ({
  ...{ id: nextId(), quantity, holder },
  ...(cost !== undefined && { cost }),
});
const entry = (name: string, asset: Partial<Asset>, part: Partial<Product>): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, asset: { type: 'stock-jp', ...asset } },
    ...{ warranties: [], documents: [], editedAt: 1 },
    quotes: [{ on: '2026-12-28' as CalendarDate, price: 2000, checkedAt: 1 }],
    ...part,
  },
});
const pay = (amount: number) => ({ id: nextId(), amount, month: 6, checkedAt: 1 });
const voucher = (value: number | undefined, part: Partial<Benefit> = {}): Benefit => ({
  ...{ id: nextId(), name: '買い物券', kind: 'amount', months: [3, 9] },
  steps: [{ quantity: 100, ...(value !== undefined && { value }) }],
  ...part,
});

/** 配当 3 %。優待はない */
const PLAIN = entry('あおぞら銀行', {}, { lots: [lot('はると', 100, 1000)], dividends: [pay(30)] });
/** 配当 2 %。優待を入れると、夫婦で 6 % */
const FOOD = entry(
  'ほしぞら食品',
  { highDividend: true },
  {
    lots: [lot('はると', 100, 1000), lot('みお', 100, 1000)],
    dividends: [pay(20)],
    benefits: [voucher(2000)],
  },
);
/** 配当の予定がなく、優待だけ。1 % */
const GIFT = entry('ひかり玩具', {}, { lots: [lot('みお', 100, 2000)], benefits: [voucher(1000)] });
/** 額のない優待だけ */
const VAGUE = entry(
  'こもれび商店',
  {},
  { lots: [lot('みお', 100)], benefits: [voucher(undefined)] },
);
const ALL = [PLAIN, FOOD, GIFT, VAGUE];
const rowsOf = (chosen: readonly Holder[] = [], entries = ALL) =>
  dividendRows(listAssets(entries, chosen, TODAY, false, []));
const names = (rows: readonly { readonly entry: ProductEntry }[]) =>
  rows.map((row) => row.entry.id);

describe('優待を入れるか、配当だけか', () => {
  it('並びも全体の利回りも、選んだほうで計算する', () => {
    const paid = listYields(rowsOf(), 'all', false);
    expect(names(paid.rows)).toEqual(['あおぞら銀行', 'ほしぞら食品']);
    expect(paid.total.onCost).toBeCloseTo((3000 + 4000) / 300_000, 12);

    const both = listYields(rowsOf(), 'all', true);
    expect(names(both.rows)).toEqual(['ほしぞら食品', 'あおぞら銀行', 'ひかり玩具']);
    // 合計どうしで割る
    expect(both.total.onCost).toBeCloseTo((3000 + 4000 + 8000 + 2000) / 500_000, 12);
    expect(both.rows.map(({ share }) => share).reduce((a, b) => a + b)).toBeCloseTo(1, 12);
    // 円に直せない優待しかない銘柄は、一覧に出なくても数える
    expect(both).toMatchObject({ paid: 7000, benefits: { yen: 10_000, unpriced: [{}] } });
  });

  it('高配当の印で絞っても、額のない優待は数えず、その数を返す', () => {
    const marked = [GIFT, VAGUE].map((each) => ({
      ...each,
      product: { ...each.product, asset: { type: 'stock-jp', highDividend: true } },
    }));
    const list = listYields(rowsOf([], marked), 'high', true);
    expect(list).toMatchObject({ unplanned: [{}], benefits: { yen: 2000, unpriced: [{}] } });
    expect(names(list.rows)).toEqual(['ひかり玩具', 'こもれび商店']);
    expect(listYields(rowsOf([], marked), 'high', false).unplanned).toHaveLength(2);
  });

  it('「だれの分」で絞ると、その人の優待だけになる', () => {
    const list = listYields(rowsOf(['はると']), 'all', true);
    expect(list.benefits.yen).toBe(4000);
    expect(list.total.onCost).toBeCloseTo((3000 + 2000 + 4000) / 200_000, 12);
  });

  it('配当の予定の額には、混ぜない', () => {
    const { benefits, ...plain } = FOOD.product as Product;
    expect(benefits).toHaveLength(1);
    const without = rowsOf([], [{ ...FOOD, product: plain }]);
    const given = rowsOf([], [FOOD]);
    expect(totalOfRows(given)).toEqual(totalOfRows(without));
    expect(comingMonths(given, TODAY, false).map(({ net }) => net)).toEqual(
      comingMonths(without, TODAY, false).map(({ net }) => net),
    );
  });

  it('優待の記録が 1 つもなければ、選ばせず、配当だけにする', () => {
    const of = (entries: ProductEntry[], countsBenefits: boolean) =>
      benefitChoice({ entries, countsBenefits });
    expect(of([PLAIN], true)).toEqual({ canChoose: false, counts: false });
    expect(of([PLAIN, VAGUE], true)).toEqual({ canChoose: true, counts: true });
    expect(of(ALL, false)).toEqual({ canChoose: true, counts: false });
    expect(of([{ ...FOOD, product: { ...FOOD.product, disposedOn: TODAY } }], true).canChoose).toBe(
      false,
    );
  });

  it('高配当を選ぶ画面の利回りも、同じ選び方に合わせる', () => {
    const vaults = [{ id: 'mine', canChange: true }] as unknown as VaultChoice[];
    const of = (countsBenefits: boolean) =>
      highChoices({ entries: ALL, vaults, countsBenefits }, TODAY, []).find(
        ({ entry: { id } }) => id === GIFT.id,
      );
    expect(of(true)).toMatchObject({ isPlanned: true, hasBenefits: true, onCost: 0.01 });
    expect(of(false)).toMatchObject({ isPlanned: false, hasBenefits: false, onCost: undefined });
  });

  it('選んだものは、その人の端末に残り、ほかの人には引き継がない', async () => {
    const device = new FakeDevice(new FakeLibraryServer(), ['hanako', 'taro']);
    const hanako = await newAccount('hanako');
    const library = await device.open(hanako);
    expect(library.state().countsBenefits).toBe(true);
    library.prefer({ countsBenefits: false });
    await device.idle();
    expect((await device.open(hanako)).state().countsBenefits).toBe(false);
    library.open(await newAccount('taro'));
    expect(library.state().countsBenefits).toBe(true);
  });

  it('棒に優待を積むかは、利回りとは別に覚える', async () => {
    const device = new FakeDevice(new FakeLibraryServer(), ['hanako', 'taro']);
    const hanako = await newAccount('hanako');
    const library = await device.open(hanako);
    expect(library.state().stacksBenefits).toBe(true);
    library.prefer({ stacksBenefits: false });
    await device.idle();
    expect((await device.open(hanako)).state()).toMatchObject({
      ...{ stacksBenefits: false, countsBenefits: true },
    });
    library.open(await newAccount('taro'));
    expect(library.state().stacksBenefits).toBe(true);
  });
});

describe('入力', () => {
  const ID = '000000000900';
  const fields = (part: Partial<BenefitFields> = {}): BenefitFields => ({
    ...{ ...benefitFields(undefined), name: '割引券', kind: 'percent', months: [3] },
    ...{ steps: [{ ...NO_STEP, quantity: '１００', percent: '10%' }], spend: '50,000円' },
    ...part,
  });

  it('全角・カンマ・単位を読む', () => {
    expect(toBenefitInput(ID, fields({ cap: '3000' }), undefined)).toMatchObject({
      ...{ id: ID, kind: 'percent', spend: 50_000, cap: 3000 },
      steps: [{ quantity: 100, value: 10 }],
    });
  });

  it.each<[string, Partial<BenefitFields>]>([
    ['name', { name: ' ' }],
    ['0 quantity', { steps: [NO_STEP] }],
    ['0 quantity', { steps: [{ ...NO_STEP, quantity: '0' }] }],
    ['0 value', { steps: [{ ...NO_STEP, quantity: '100', percent: '101' }] }],
    ['0 value', { kind: 'amount', steps: [{ ...NO_STEP, quantity: '100', amount: '0' }] }],
    ['1 quantity', { steps: ['100', '100.0'].map((quantity) => ({ ...NO_STEP, quantity })) }],
    ['spend', { spend: 'たくさん' }],
    ['cap', { cap: '0' }],
    ['note', { note: '長'.repeat(101) }],
  ])('決まりに合わない欄 %s に戻す', (field, part) => {
    expect(toBenefitInput(ID, fields(part), undefined)).toBe(field);
  });

  it('空の額は、0 円にせず、入れないままにする', () => {
    const steps = [{ ...NO_STEP, quantity: '100' }];
    const input = toBenefitInput(ID, fields({ steps, spend: '' }), undefined);
    expect(input).toMatchObject({ steps: [{ quantity: 100 }], spend: undefined });
  });

  it('種類を選び直しても、別の種類の値を引き継がない', () => {
    const input = toBenefitInput(ID, fields({ kind: 'amount', cap: '10' }), undefined);
    expect(input).toMatchObject({ spend: undefined, cap: undefined, steps: [{ quantity: 100 }] });
  });

  it('触っていない欄は、範囲を外れた値でも残す', () => {
    const before: Benefit = { ...voucher(-5), id: ID, months: [13] };
    expect(toBenefitInput(ID, benefitFields(before), before)).toMatchObject({
      ...{ name: before.name, months: [13], steps: before.steps },
    });
  });

  it('名前を入れる前でも、いまの持ち分での額を見せる', () => {
    const input = readBenefit(ID, fields({ name: '' }), undefined);
    if (typeof input === 'string') throw new Error(input);
    expect(previewBenefit(FOOD.product, input)).toMatchObject({
      ...{ state: 'counted', yen: 5000, holders: 2 },
    });
  });
});

describe('保存と、ほかの画面', () => {
  function device(start: Product) {
    const held = { product: start };
    const entries = createEntries({
      amend: (_id, decide) => {
        const decided = decide(held.product);
        if (typeof decided === 'string') return Promise.resolve(decided);
        held.product = decided;
        return Promise.resolve(null);
      },
      now: () => 5000,
    });
    return { held, entries };
  }

  it('足す・直す・消す。見せていたものから変わっていたら、上書きしない', async () => {
    const { held, entries } = device(PLAIN.product as Product);
    const benefit = voucher(1000);
    expect(await entries.addBenefit('', benefit)).toBeNull();
    expect(held.product.benefits).toEqual([benefit]);
    const changed = { ...benefit, name: '商品券' };
    expect(await entries.editBenefit('', benefit, changed)).toBeNull();
    expect(await entries.editBenefit('', benefit, changed)).toBe('changed');
    expect(await entries.removeBenefit('', benefit)).toBe('changed');
    expect(await entries.removeBenefit('', changed)).toBeNull();
    expect(held.product.benefits).toBeUndefined();
    for (let index = 0; index < 8; index += 1) await entries.addBenefit('', voucher(1));
    expect(await entries.addBenefit('', voucher(1))).toBe('too-many-benefits');
  });

  it('重なりの画面と、確かめていない印と、短くする所の文', () => {
    const [mine, theirs] = [voucher(1000), voucher(2000)];
    const conflict = { key: 'benefit:1', item: 'benefit', mine, theirs } as const;
    expect(showsAmount(conflict)).toBe(true);
    const text = sideText(conflict, 'mine', PLAIN.product);
    expect(text).toContain('買い物券');
    expect(text).toContain('100 株以上で 1 回 1,000円分');
    const hidden = sideText(conflict, 'theirs', PLAIN.product, {}, true);
    expect(hidden).not.toMatch(/2,000|100/);
    const marked = addedByAgent(FOOD.product as Product, 'お手伝い', 1);
    expect(uncheckedText(marked)).toContain('株主優待 1 つ');
    const long = Array.from({ length: 8 }, () => voucher(1, { note: '長'.repeat(100) }));
    expect(shorteningText({ ...(FOOD.product as Product), benefits: long })).toContain('株主優待');
  });

  it('画面の場所', () => {
    const id = crypto.randomUUID();
    expect(routeOf(benefitPath(id))).toEqual({ screen: 'benefit', id, entryId: null });
    expect(routeOf(benefitPath(id, '000000000001'))).toMatchObject({ entryId: '000000000001' });
    expect(isForm(benefitPath(id))).toBe(true);
    expect(routeOf(`/products/${id}/benefits/x`)).toBeNull();
  });

  it('書き出しの表に、1 つ 1 行で入る', async () => {
    const benefits = [
      voucher(1000, { note: '改行の\nあるメモ' }),
      voucher(10, { kind: 'percent', spend: 50_000, cap: 50, unused: true }),
    ];
    const product = { ...(PLAIN.product as Product), benefits };
    const { csv, json } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 0, () =>
        Promise.reject(new Error('書類はない')),
      ),
    );
    expect(csv).toContain('買い物券 3月・9月 100 株以上で 1 回 1000 円分 改行の あるメモ\n');
    expect(csv).toContain('10% 引き 1 年で 50000 円使う前提 1 年の割引は 50 円まで 使わない');
    expect(json).toContain('"benefits"');
  });
});
