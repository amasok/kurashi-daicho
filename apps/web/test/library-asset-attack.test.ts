// 資産の画面の「金額を隠す」と、CSV と、編集で消えないことを、壊しにいく (docs/assets.md)。値は架空のもの
import {
  type CalendarDate,
  type Conflict,
  type Lot,
  parseProduct,
  type Product,
} from '@torisetsu/domain/library';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { exportProducts } from '../src/contexts/library/application/export.ts';
import { applyInput, toInput } from '../src/contexts/library/application/product-input.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { HiddenAmountsProvider } from '../src/contexts/library/ui/amount.tsx';
import { AssetSections, AssetTotals } from '../src/contexts/library/ui/asset.tsx';
import { LotScreen, QuoteScreen, SplitScreen } from '../src/contexts/library/ui/asset-form.tsx';
import { OverlapPicker } from '../src/contexts/library/ui/overlap.tsx';
import { ScreenBoundary } from '../src/contexts/library/ui/screen-boundary.tsx';
import { exportedBy, personalOnly } from './support/library.ts';

const day = (text: string) => text as CalendarDate;
const TODAY = day('2026-12-28');
const id = (number: number) => String(number).padStart(12, '0');

const BARS: readonly Lot[] = [
  {
    ...{ id: id(1), holder: 'はると', account: '貸金庫', quantity: 3, weight: 1000 },
    ...{ cost: 4321.5, boughtOn: day('2012-05-18'), shop: 'かがやき貴金属' },
  },
  {
    ...{ id: id(2), quantity: 4, weight: 100, cost: 3456.5 },
    split: { on: day('2024-09-03'), fee: 165_432, weight: 1000, quantity: 1, into: 10 },
  },
];
const GOLD: Product = {
  ...{ format: 1, kind: 'asset', name: '金地金', asset: { type: 'gold' }, lots: BARS },
  quotes: [
    { on: day('2026-11-01'), price: 17_771, checkedAt: 1 },
    { on: TODAY, price: 19_993, checkedAt: 1 },
  ],
  ...{ warranties: [], documents: [], editedAt: 1 },
};
const STOCK: Product = {
  ...GOLD,
  asset: { type: 'stock-jp' },
  lots: [
    { id: id(1), holder: 'はると', quantity: 700, cost: 1234.5, wrapper: 'specific' },
    { id: id(2), quantity: 300 },
  ],
};
const entry = (product: Product): ProductEntry => ({
  ...{ id: 'p', vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null, product },
});

const navigation = {
  Link: ({ children }: { children?: ReactNode }) => createElement('a', null, children),
  goBack: () => undefined,
};
/** 画面を、文字にする。属性の値も含む */
function html(component: unknown, props: object, hidden: boolean): string {
  const Screen = component as (props: object) => ReactNode;
  const Held = () =>
    createElement(HiddenAmountsProvider, { value: hidden }, createElement(Screen, props));
  return renderToStaticMarkup(createElement(Held));
}

/** 画面に出る、お金の数 (評価額・差・買値・手数料・値段)。重さと本数は入れない */
const YEN = /円|[1-9]\d?,\d{3},\d{3}|17,?771|19,?993|4,?321|3,?456|1,?234\.5|165,?432|%/;

describe('金額を隠す', () => {
  const screens = (product: Product) => {
    const props = {
      ...{ entry: entry(product), today: TODAY, navigation, disabled: false, writable: true },
      library: {},
      state: { entries: [entry(product)], vaults: [] },
    };
    return [
      ['合計', AssetTotals, props],
      ['持ち分と流れと値段', AssetSections, props],
      ['持ち分を直す', LotScreen, { ...props, lotId: id(1) }],
      ['2 つ目の持ち分を直す', LotScreen, { ...props, lotId: id(2) }],
      ['値段を直す', QuoteScreen, { ...props, on: TODAY }],
      ['値段を入れる', QuoteScreen, { ...props, on: null }],
      ...(product.asset?.type === 'gold' ? [['精錬分割', SplitScreen, props] as const] : []),
    ] as const;
  };

  it.each([GOLD, STOCK])('どの画面にも、額も割合も出ない: $asset.type', (product) => {
    for (const [name, component, props] of screens(product)) {
      const shown = html(component, props, true)
        .replaceAll('（円）', '')
        .replaceAll('、円）', '）')
        .replaceAll('•••円', '');
      expect([name, YEN.exec(shown.replaceAll(/ (class|id|for|aria-\w+)="[^"]*"/g, ''))]).toEqual([
        name,
        null,
      ]);
    }
  });

  it('隠さなければ、同じ画面に額が出る (上の確かめが空振りでないこと)', () => {
    const shown = screens(GOLD).map(([, component, props]) => html(component, props, false));
    for (const amount of ['4,321.5', '165,432', '19,993']) {
      expect(shown.join('')).toContain(amount);
    }
  });

  it('入力の画面が、実際に開いている (開けない画面を確かめていないこと)', () => {
    for (const [name, component, props] of screens(GOLD)) {
      const shown = html(component, props, true);
      expect([name, shown.includes('見つかりません') || shown.includes('資産だけ')]).toEqual([
        name,
        false,
      ]);
      if (name.includes('直す')) expect(shown).toContain('•••円');
    }
  });

  it('重なりの画面でも、持ち分の買値と手数料は出ず、見るまで選べない', () => {
    const conflict: Conflict = {
      ...{ item: 'lot', key: `lot:${id(2)}` },
      mine: BARS[1],
      theirs: { ...(BARS[1] as Lot), cost: 4321.5 },
    };
    const shown = html(
      OverlapPicker,
      {
        overlap: { origin: 'device', mine: GOLD, theirs: GOLD, seen: 1, conflicts: [conflict] },
        onBack: () => undefined,
        onChoose: () => Promise.resolve(null),
      },
      true,
    );
    expect(shown).toContain('金額を隠しています');
    expect(shown).toContain('aria-disabled="true"');
    expect(shown).not.toMatch(/4,321|3,456|165,432/);
  });
});

describe('CSV', () => {
  /** 引用符に沿って、行と欄に分ける */
  function parseCsv(text: string): string[][] {
    const rows: string[][] = [[]];
    let [value, quoted] = ['', false];
    for (let at = 0; at < text.length; at += 1) {
      const char = text[at] as string;
      if (quoted) {
        if (char !== '"') value += char;
        else if (text[at + 1] === '"') [value, at] = [`${value}"`, at + 1];
        else quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === ',' || char === '\r') {
        rows.at(-1)?.push(value);
        value = '';
        if (char === '\r') {
          rows.push([]);
          at += 1;
        }
      } else value += char;
    }
    return rows.filter((row) => row.length > 0);
  }

  it.each(['=1+1', '+cmd', '-2', '@x', '＝式', '\t=1', 'a",=1\r\n=2', '"'])(
    '式・改行・引用符が、どの欄に入っても壊れない: %j',
    async (evil) => {
      const product: Product = {
        ...GOLD,
        asset: {
          ...{ type: evil, code: evil, sector: evil, region: evil, purity: evil },
          profile: { text: evil, on: TODAY },
        },
        lots: [
          {
            ...{ id: id(1), holder: evil, account: evil, wrapper: evil, shop: evil, quantity: 1 },
            split: { on: TODAY, shop: evil, weight: 1, quantity: 1 },
          },
        ],
      };
      expect(parseProduct(JSON.stringify(product)).status).toBe('editable');
      const { csv } = await exportedBy(
        exportProducts(personalOnly([{ id: 'r1', product }]), 1, () => {
          throw new Error('ファイルはない');
        }),
      );
      const rows = parseCsv(csv.replace(/^\uFEFF/, ''));
      expect(rows).toHaveLength(2);
      expect(rows[1]).toHaveLength(rows[0]?.length ?? 0);
      for (const value of rows[1] ?? []) expect(value).not.toMatch(/^[=+\-@＝＋－＠\t\r\n]/);
    },
  );
});

describe('資産を編集しても消えない', () => {
  it('知らない項目、知らない種類、範囲外の値、前の画面で付いた購入日と金額', () => {
    const before = {
      ...GOLD,
      asset: { type: 'later-type', per: -1, code: 'あ'.repeat(60), later: 1 },
      lots: [{ id: id(1), quantity: -1, weight: 0, later: { deep: [1] } }],
      quotes: [{ on: day('2030-01-01'), price: -1, checkedAt: 1, later: 1 }],
      purchasedOn: day('2020-01-01'),
      price: 500,
      later: 'x',
    } as unknown as Product;
    const saved = applyInput(before, { ...toInput(before), name: '新しい名前' }, 5);
    expect(saved).toEqual({ ...before, name: '新しい名前', editedAt: 5 });
  });
});

describe('細工した記録を開く', () => {
  it('利率を確かめた時刻が、日付にできない先でも、記録の画面が出る', () => {
    const text = JSON.stringify({
      ...{ ...GOLD, lots: [{ id: id(1), quantity: 10_000 }], quotes: [] },
      asset: {
        ...{ type: 'bond', rateCheckedAt: 8.64e15 },
        bond: { rate: 500, floating: true, months: [1, 7], maturesOn: '2035-01-15' },
      },
    });
    const parsed = parseProduct(text);
    if (parsed.status !== 'editable') throw new Error('読めない');
    const props = { entry: entry(parsed.product), today: TODAY, navigation, disabled: false };
    expect(html(AssetSections, props, false)).toContain('に確かめたもの');
  });

  it('描けなくても、戻る道だけは残し、別の画面に移れば描き直す', () => {
    const props = {
      path: '/products/a',
      place: 'record' as const,
      onBack: () => undefined,
      children: '中身',
    };
    const boundary = new ScreenBoundary(props);
    expect(boundary.render()).toBe('中身');
    boundary.state = { ...boundary.state, ...ScreenBoundary.getDerivedStateFromError() };
    const shown = renderToStaticMarkup(createElement('div', null, boundary.render()));
    expect(shown).toContain('この記録を開けませんでした');
    expect(shown).toContain('aria-label="戻る"');
    const next = { ...props, path: '/products/b' };
    expect(ScreenBoundary.getDerivedStateFromProps(props, boundary.state)).toBeNull();
    expect(ScreenBoundary.getDerivedStateFromProps(next, boundary.state)).toMatchObject({
      failed: false,
    });
  });
});

it('値段を待っている回は、持ち分がいくつあっても、1 度だけ数える', () => {
  let count = 0;
  const lots = Array.from({ length: 10 }, (_, index) => {
    const base: Lot = { id: id(index + 1), quantity: 1 };
    return {
      ...base,
      plans: [
        {
          ...{ day: 10, from: '2026-01' },
          get amount() {
            count += 1;
            return 1000;
          },
        },
      ],
    };
  });
  const product = (shown: number): Product => ({
    ...{ ...GOLD, quotes: [], lots: lots.slice(0, shown) },
    asset: { type: 'fund', per: 10_000 },
  });
  const read = (shown: number) => {
    count = 0;
    const props = { entry: entry(product(shown)), today: TODAY, navigation, disabled: false };
    html(AssetSections, props, false);
    return count;
  };
  // 持ち分の数だけ増える。持ち分ごとに全部を数え直すと、その 2 乗になる
  expect(read(10)).toBe(read(1) * 10);
});
