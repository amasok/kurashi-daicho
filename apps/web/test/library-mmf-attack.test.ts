// MMF を壊しにいく。合計と内訳、見込みと実績の二重、隠している間の文、2 台の重なり。中身もレートも架空のもの
import {
  type Asset,
  type CalendarDate,
  type Conflict,
  editedByAgent,
  type Product,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { describe, expect, it } from 'vitest';
import {
  ASSET_WAYS,
  type AssetWay,
  groupAssets,
  listAssets,
} from '../src/contexts/library/application/assets.ts';
import { dividendYear, listPaid } from '../src/contexts/library/application/dividend-year.ts';
import { dividendRows } from '../src/contexts/library/application/dividends.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { changedRows } from '../src/contexts/library/ui/changed-text.ts';
import { showsAmount, sideText } from '../src/contexts/library/ui/messages.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-29');
const RATES: readonly UsdRate[] = ['2026-12-15', '2026-12-28'].map((on) => ({
  on: day(on),
  sen: 15_000,
}));
const entry = (name: string, part: Partial<Product>) =>
  ({
    ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
    ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
    product: {
      ...{ format: 6, kind: 'asset', name, asset: { type: 'mmf' } },
      ...{ warranties: [], documents: [], editedAt: 1 },
      ...part,
    },
  }) satisfies ProductEntry;
const held = (amount: number, on = '2026-12-01') => [{ on: day(on), amount, checkedAt: 1 }];
const DOLLAR = entry('ほしぞら外貨 MMF', {
  asset: { type: 'mmf', currency: 'usd', holder: 'みお', yieldRate: 12_000 },
  balances: held(1000.33),
  dividendLog: [{ id: '000000000001', on: day('2026-12-15'), amount: 12.55, received: 10 }],
});
const YEN = entry('みなも MMF', {
  asset: { type: 'mmf', holder: 'はると', yieldRate: 100_000 },
  balances: held(9_999_999_999),
});
const EMPTY = entry('こもれび MMF', { asset: { type: 'mmf', yieldRate: 4200 } });
const ZERO = entry('つゆくさ MMF', {
  asset: { type: 'mmf', yieldRate: 4200, paid: { yen: 500, on: day('2026-12-01'), balance: 500 } },
  balances: held(0, '2026-12-20'),
});
const CASH = entry('生活費', {
  format: 5,
  asset: { type: 'cash', holder: 'みお' },
  balances: held(77_777),
});
const ALL = [DOLLAR, YEN, EMPTY, ZERO, CASH];
const list = (entries: readonly ProductEntry[] = ALL) =>
  listAssets(entries, [], TODAY, false, RATES);

describe('合計と内訳', () => {
  it.each(Object.keys(ASSET_WAYS) as AssetWay[])('%s で分けた和が、合計と合う', (way) => {
    const all = list();
    const groups = groupAssets(all, way, ['はると', 'みお'], false);
    expect(groups.reduce((sum, { value }) => sum + (value ?? 0), 0)).toBe(all.total.value);
    expect(all.total.value).toBe(150_050 + 9_999_999_999 + 77_777);
    expect(all.total.gain).toBeUndefined();
  });
});

describe('分けたときの名前と、だれの分', () => {
  it.each(['nisa', 'region', 'sector'] as const)('%s では、種類の名前で 1 つにまとめる', (way) => {
    const names = groupAssets(list(), way, [], false).map(({ name }) => name);
    expect(names.sort()).toEqual(['MMF', '現金・預金']);
  });

  it('入った分配金は、口座の持ち主で、しぼれる', () => {
    const paidFor = (name: string) => listPaid([DOLLAR], [name], TODAY, RATES, () => true);
    expect(paidFor('みお')).toHaveLength(1);
    expect(paidFor('はると')).toEqual([]);
  });
});

describe('見込みと実績', () => {
  const year = (at: number) => {
    const rows = dividendRows(list([DOLLAR]));
    const paid = listPaid([DOLLAR], [], TODAY, RATES, () => true);
    return dividendYear(rows, paid, at, TODAY, true).months;
  };

  it('過ぎた月には、実績も見込みも作らず、今月の実績があれば見込みを重ねない', () => {
    const months = year(2026);
    for (const { month, paid, planned } of months) {
      expect([month, paid, planned]).toEqual([month, month === 12 ? 1500 : 0, 0]);
    }
  });

  it('来年は、毎月の見込みだけ', () => {
    const months = year(2027);
    expect(months.map(({ paid }) => paid)).toEqual(Array.from({ length: 12 }, () => 0));
    expect(months.every(({ planned }) => planned > 0)).toBe(true);
  });

  it('残高が 0 か、まだないものは、見込みにも予定の一覧にも出さない', () => {
    expect(dividendRows(list([EMPTY, ZERO])).flatMap(({ lots }) => lots)).toEqual([]);
  });
});

describe('金額を隠している間', () => {
  const before: Asset = {
    ...{ type: 'mmf', currency: 'usd', yieldRate: 4200 },
    paid: { yen: 163_481, on: day('2026-12-01'), balance: 1000.33 },
  };
  const after: Asset = {
    ...{ type: 'mmf', currency: 'usd', yieldRate: 3905 },
    paid: { yen: 171_592, on: day('2026-12-01'), balance: 1000.33 },
  };
  const SECRET = /163|171|1,?000\.33|4\.2|3\.905/;

  it('重なりを選ぶ画面の文に、払った額を出さない', () => {
    const conflict: Conflict = { key: 'asset', item: 'asset', mine: before, theirs: after };
    expect(showsAmount(conflict)).toBe(true);
    for (const side of ['mine', 'theirs'] as const) {
      expect(sideText(conflict, side)).toMatch(/163,481|171,592/);
    }
    // 利回りは、呼ぶ側で伏せないので、額だけを見る
    for (const side of ['mine', 'theirs'] as const) {
      expect(sideText(conflict, side, {}, {}, true)).not.toMatch(/163|171/);
    }
  });

  it('エージェントが直した前といまに、払った額・残高・分配金を出さない', () => {
    const { product } = DOLLAR;
    const old: Product = { ...product, asset: before };
    const edited = editedByAgent(
      old,
      {
        ...old,
        asset: after,
        balances: held(2468.1),
        dividendLog: [{ id: '000000000001', on: day('2026-12-15'), amount: 45.67, received: 36.4 }],
      },
      '架空の係',
      5,
    );
    const shown = JSON.stringify(changedRows(edited, false).rows);
    for (const text of ['163,481', '171,592', '2,468.1', '45.67', '36.4']) {
      expect(shown).toContain(text);
    }
    const hidden = JSON.stringify(changedRows(edited, true).rows);
    expect(hidden).not.toMatch(SECRET);
    expect(hidden).not.toMatch(/2,?468|45\.67|36\.4|12\.55/);
  });
});
