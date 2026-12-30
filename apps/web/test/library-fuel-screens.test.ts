// 給油の画面の入力と、欄に出すもの (docs/care.md の F-2)。中身は架空のもの
import {
  type CalendarDate,
  type Fill,
  type FuelYear,
  MAX_FILLS,
  type Product,
} from '@torisetsu/domain/library';
import { describe, expect, it } from 'vitest';
import { createEntries } from '../src/contexts/library/application/entries.ts';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import {
  economyNeed,
  type FillFields,
  fillFields,
  fillMismatch,
  fillMistake,
  latestLiterPrice,
  newFillFields,
  seenFuel,
  toFillInput,
} from '../src/contexts/library/application/fuel-input.ts';
import { hasMoney, listProducts, search } from '../src/contexts/library/application/lists.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { shorteningText } from '../src/contexts/library/ui/messages.ts';
import { fillPath, isForm, routeOf } from '../src/contexts/library/ui/navigation.ts';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-28');
const id = (number: number) => String(number).padStart(12, '0');
const filled = (number: number, on: string, part: Partial<Fill> = {}): Fill => ({
  ...{ id: id(number), on: day(on), quantity: 30 },
  ...part,
});
const car = (part: Partial<Product> = {}): Product => ({
  ...{ format: 1, kind: 'car', name: '架空の車', warranties: [], documents: [], editedAt: 1 },
  ...part,
});
const entry = (product: Product): ProductEntry => ({
  ...{ id: product.name, vaultId: 'mine', createdBy: null, version: 1, generation: 1 },
  ...{ locked: null, waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});
/** 1 か月ずつ古くなる、30 回分 */
const many = (part: Partial<Fill> = {}): Fill[] =>
  Array.from({ length: MAX_FILLS }, (_, index) =>
    filled(
      index + 1,
      `${String(2026 - Math.floor(index / 12))}-${String(12 - (index % 12)).padStart(2, '0')}-01`,
      part,
    ),
  );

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

describe('「給油した」の入力', () => {
  const fields = (part: Partial<FillFields>): FillFields => ({
    ...newFillFields(TODAY),
    quantity: '32.5',
    ...part,
  });

  it('今日の日付と満タンが入っていて、量だけで記録できる', () => {
    expect(toFillInput(id(1), fields({}), TODAY)).toEqual({
      ...{ id: id(1), on: TODAY, quantity: 32.5, partial: false },
      ...{ price: undefined, odometer: undefined, shop: '', note: '' },
    });
    expect(fillMistake(newFillFields(TODAY), TODAY)).toBe('quantity');
  });

  it.each([
    ['on', { on: '2026-12-29' }],
    ['on', { on: '' }],
    ['quantity', { quantity: '0' }],
    ['quantity', { quantity: '0.0001' }],
    ['quantity', { quantity: '1000' }],
    ['quantity', { quantity: '32,5' }],
    ['price', { price: '54,80' }],
    ['odometer', { odometer: '4万' }],
    ['odometer', { odometer: '10000000' }],
    ['shop', { shop: 'あ'.repeat(41) }],
    ['note', { note: 'あ'.repeat(101) }],
    [null, { quantity: '３２．５Ｌ', price: '５,４８０円', odometer: '45,210 km' }],
  ] as const)('%s: %o', (mistake, part) => {
    const input = fields(part);
    expect(fillMistake(input, TODAY)).toBe(mistake);
    expect(toFillInput(id(1), input, TODAY) === null).toBe(mistake !== null);
  });

  it('前から入っている先の日付と範囲を外れた値と、量のない記録は、ほかの欄を直しただけでは断らない', () => {
    const seen: Fill = {
      ...{ id: id(1), on: day('2027-01-01'), price: -5, odometer: 99_999_999, partial: true },
    };
    const input = { ...fillFields(seen), note: '足したメモ' };
    expect(toFillInput(seen.id, input, TODAY, seen)).toMatchObject({
      ...{ on: '2027-01-01', price: -5, odometer: 99_999_999, partial: true, note: '足したメモ' },
    });
    const full = filled(1, '2026-12-01');
    expect(fillMistake({ ...fillFields(full), quantity: '' }, TODAY, full)).toBe('quantity');
  });

  it('前より小さい走行距離を確かめる。直していなければ確かめない', () => {
    const seen = filled(2, '2026-12-01', { odometer: 1 });
    const product = car({ fuel: [filled(1, '2026-11-01', { odometer: 45_210 }), seen] });
    expect(fillMismatch(product, fields({ odometer: '4530' }))?.odometer).toBe(45_210);
    expect(fillMismatch(product, fields({}))).toBeUndefined();
    expect(fillMismatch(product, fillFields(seen), seen)).toBeUndefined();
    expect(fillMismatch(product, { ...fillFields(seen), odometer: '2' }, seen)?.odometer).toBe(
      45_210,
    );
    expect(fillMismatch(product, { ...fillFields(seen), odometer: '45900' }, seen)).toBe(undefined);
  });
});

describe('1 つずつ変える', () => {
  it('同じ画面から 2 回目を押しても、1 回分にする', async () => {
    const { held, entries } = device(car());
    const seen = seenFuel(held.product);
    expect(await entries.addFill('p', seen, filled(1, TODAY))).toBe('listed');
    expect(await entries.addFill('p', seen, filled(2, TODAY))).toBe('changed');
    expect(held.product.fuel).toHaveLength(1);
  });

  it('いっぱいのときに古い給油を足すと、合計に入ったと分かる。2 回目は、並びが同じでも断る', async () => {
    const { held, entries } = device(car({ fuel: many() }));
    const seen = seenFuel(held.product);
    const old = filled(99, '2019-03-01', { price: 5000 });
    expect(await entries.addFill('p', seen, old)).toBe('folded');
    expect(held.product.fuel).toHaveLength(MAX_FILLS);
    expect(held.product.fuelYears).toEqual([
      expect.objectContaining({ year: 2019, count: 1, price: 5000 }),
    ]);
    expect(await entries.addFill('p', seen, filled(98, '2019-03-01'))).toBe('changed');
    expect(await entries.addFill('p', seenFuel(held.product), filled(97, TODAY))).toBe('listed');
  });

  it('見せていたものから変わっていれば、直さず、消さない。車でなければ足さない', async () => {
    const seen = filled(1, '2026-12-01');
    const { held, entries } = device(car({ fuel: [seen] }));
    const next = { ...seen, price: 5480 };
    expect(await entries.editFill('p', seen, next)).toBeNull();
    expect(await entries.editFill('p', seen, next)).toBe('changed');
    expect(await entries.removeFill('p', seen)).toBe('changed');
    const [now] = held.product.fuel ?? [];
    expect(now?.price).toBe(5480);
    expect(now && (await entries.removeFill('p', now))).toBeNull();
    expect(held.product).not.toHaveProperty('fuel');
    const home = device(car({ kind: 'home' }));
    expect(await home.entries.addFill('p', {}, seen)).toBe('invalid');
  });
});

describe('燃費に、あと要るもの', () => {
  const at = (number: number, on: string, odometer?: number, part: Partial<Fill> = {}) =>
    filled(number, on, { ...(odometer !== undefined && { odometer }), ...part });

  it.each<[string, ReturnType<typeof economyNeed>, Fill[]]>([
    ['1 つもない', 'two-more', []],
    ['距離がない', 'two-more', [at(1, '2026-11-01')]],
    ['満タンでない', 'two-more', [at(1, '2026-11-01', 100, { partial: true })]],
    ['1 回ある', 'one-more', [at(1, '2026-11-01', 100)]],
    ['その後の満タンに距離がない', 'two-more', [at(1, '2026-11-01', 100), at(2, '2026-12-01')]],
    ['2 回ある', null, [at(1, '2026-11-01', 100), at(2, '2026-12-01', 500)]],
    ['先の日付は数えない', 'one-more', [at(1, '2026-11-01', 100), at(2, '2027-01-01', 500)]],
    [
      '途中の給油に量がない',
      'two-more',
      [at(1, '2026-11-01', 100), { id: id(2), on: day('2026-11-10'), partial: true }],
    ],
    [
      'いちばん新しい満タンの距離が戻っている',
      'mismatch',
      [
        at(1, '2026-10-01', 40_000, { partial: true }),
        at(2, '2026-11-01', 40_500, { partial: true }),
        at(3, '2026-12-01', 4100),
      ],
    ],
  ])('%s', (_name, need, fuel) => {
    expect(economyNeed(car({ fuel }), TODAY)).toBe(need);
  });

  it('買ったときの距離とだけつじつまが合わないなら、満タンの記録を見直してもらう', () => {
    const fuel = [at(1, '2026-12-01', 3050)];
    const bought = { purchasedOn: day('2026-09-01'), vehicle: { odometer: 30_000 } };
    expect(economyNeed(car({ fuel, ...bought }), TODAY)).toBe('mismatch');
    // 正しい並びが長ければ、1 つだけの打ちまちがいには引きずられない
    const others = [at(2, '2026-12-05', 30_900, { partial: true }), at(3, '2026-12-10', 31_000)];
    expect(economyNeed(car({ fuel: [...fuel, ...others], ...bought }), TODAY)).toBe('one-more');
  });

  it('「あと 1 回」のとおりに 1 回足すと、燃費が出る', () => {
    const fuel = [at(1, '2026-11-01', 100), at(2, '2026-11-10', undefined, { partial: true })];
    expect(economyNeed(car({ fuel }), TODAY)).toBe('one-more');
    expect(economyNeed(car({ fuel: [...fuel, at(3, '2026-12-01', 700)] }), TODAY)).toBeNull();
  });

  it('1 L の値段は、金額と量のそろった、いちばん新しいものから', () => {
    const fuel = [
      filled(1, '2026-11-01', { price: 5100 }),
      filled(2, '2026-12-01'),
      filled(3, '2027-01-01', { price: 9000 }),
    ];
    expect(latestLiterPrice(car({ fuel }), TODAY)).toEqual({ on: '2026-11-01', amount: 170 });
    expect(latestLiterPrice(car(), TODAY)).toBeUndefined();
  });
});

describe('ほかの画面', () => {
  const year: FuelYear = { year: 2024, count: 12, price: 72_000, quantity: 402.5 };

  it('金額のある給油か、まとめた合計があれば「お金」を出す', () => {
    const has = (part: Partial<Product>) => hasMoney([entry(car(part))]);
    expect(has({ fuel: [filled(1, '2026-12-01')] })).toBe(false);
    expect(has({ fuel: [filled(1, '2026-12-01', { price: 1 })] })).toBe(true);
    expect(has({ fuel: [filled(1, '2026-12-01', { price: 1 })], disposedOn: TODAY })).toBe(true);
    expect(has({ fuelYears: [year] })).toBe(true);
    expect(has({ fuelYears: [{ ...year, price: 0 }] })).toBe(false);
  });

  it('給油の店とメモで探せる', () => {
    const fuel = [filled(1, '2026-12-01', { shop: 'ミドリ石油', note: '旅行の前', price: 5480 })];
    const items = listProducts([entry(car({ fuel }))], TODAY);
    for (const word of ['みどり 旅行']) expect(search(items, word)).toHaveLength(1);
    expect(search(items, '5480')).toHaveLength(0);
  });

  it('CSV の終わりに、給油と、年ごとの合計の列がある', async () => {
    const product = car({
      fuel: [
        filled(2, '2026-12-01', {
          price: 5480,
          odometer: 45_210,
          shop: '架空石油',
          note: '雨\nの日',
        }),
        filled(1, '2026-11-01', { partial: true }),
      ],
      fuelYears: [
        { ...year, from: 100, to: 9000 },
        { ...year, year: 2025 },
      ],
    });
    const { csv } = await exportedBy(
      exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
        throw new Error('ファイルはない');
      }),
    );
    expect(csv).toContain(
      '"家にある量","給油","給油の年ごとの合計","設置場所","解約したときのメモ","銘柄のこと","持ち分","売買の記録","値段","配当の予定","入った配当","株主優待","残高"\r\n',
    );
    expect(csv).toContain(
      '"2026-11-01 30 L 満タンではない\n2026-12-01 5480 円 30 L 45210 km 架空石油 雨 の日",' +
        '"2025年 12 回 72000 円 402.5 L\n2024年 12 回 72000 円 402.5 L 100〜9000 km"',
    );
  });

  it('大きすぎるときに、まとめても残る 10 回分が大きければ、給油の文を短くするよう伝える', () => {
    const long = many({ note: 'あ'.repeat(50) });
    expect(shorteningText(car({ fuel: long }))).toBe('給油の店とメモを短くしてください。');
    // 30 回分なら 2,000 文字のメモより大きいが、断る前に 10 回分までまとめてある
    expect(shorteningText(car({ fuel: long, note: 'あ'.repeat(1000) }))).toContain('「メモ」');
  });

  it('給油の場所は、入力の画面とみなす', () => {
    const product = '00000001-1111-4111-8111-111111111111';
    const path = fillPath(product, id(1));
    expect(routeOf(path)).toEqual({ screen: 'fill', id: product, entryId: id(1) });
    expect(isForm(path)).toBe(true);
    expect(routeOf(fillPath(product, 'new'))).toBeNull();
  });
});
