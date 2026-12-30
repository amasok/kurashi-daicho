// 積立の一覧 (docs/assets.md の「積立の一覧」)。中身は架空のもの
import type { CalendarDate, Lot, PlanTerm, Product } from '@torisetsu/domain/library';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { keeperOf } from '../src/contexts/library/application/asset-filter.ts';
import { listAssets } from '../src/contexts/library/application/assets.ts';
import { planRows, planTotal } from '../src/contexts/library/application/plan-list.ts';
import type { Holder } from '../src/contexts/library/application/ports.ts';
import type { ProductEntry } from '../src/contexts/library/index.ts';
import { HiddenAmountsProvider } from '../src/contexts/library/ui/amount.tsx';
import type { ScreenProps } from '../src/contexts/library/ui/library-screens.tsx';
import { PlanEntrance, PlanListScreen } from '../src/contexts/library/ui/plan-list.tsx';

const TODAY = '2026-12-15' as CalendarDate;
let count = 0;
const nextId = () => String((count += 1)).padStart(12, '0');
const term = (amount: number, day: number, from: string, until?: string): PlanTerm => ({
  ...{ amount, day, from },
  ...(until !== undefined && { until }),
});
const lot = (holder: string, part: Partial<Lot> = {}): Lot => ({
  ...{ id: nextId(), holder, quantity: 100_000, cost: 20_000 },
  ...part,
});
const fund = (
  name: string,
  lots: readonly Lot[],
  part: Partial<Product> = {},
  entry: Partial<ProductEntry> = {},
): ProductEntry => ({
  ...{ id: name, vaultId: 'mine', createdBy: null, version: 1, generation: 1, locked: null },
  ...{ waiting: null, unsentFiles: [], expired: [], deletedAt: null },
  product: {
    ...{ format: 1, kind: 'asset', name, lots },
    asset: { type: 'fund', per: 10_000 },
    ...{ warranties: [], documents: [], editedAt: 1 },
    ...part,
  },
  ...entry,
});
const rowsOf = (
  entries: readonly ProductEntry[],
  chosen: readonly Holder[] = [],
  keeps?: Parameters<typeof listAssets>[5],
) => planRows(listAssets(entries, chosen, TODAY, false, [], keeps).rows, TODAY);
const only = (lots: Lot, part: Partial<Product> = {}) => rowsOf([fund('ほしぞら', [lots], part)]);

describe('一覧に出すもの', () => {
  it('設定日の順。設定のない持ち分と、投資信託でないものは出さない', () => {
    const rows = rowsOf([
      fund('みどり', [lot('みお', { plans: [term(1000, 25, '2026-01')] }), lot('そら')]),
      fund('ほしぞら', [lot('はると', { plans: [term(2000, 5, '2026-01')] })]),
      fund('あおぞら', [lot('はると', { plans: [term(3000, 5, '2026-01')] })]),
      fund('株', [lot('はると', { plans: [term(9, 1, '2026-01')] })], {
        asset: { type: 'stock-jp' },
      }),
    ]);
    expect(rows.map(({ entry }) => entry.id)).toEqual(['あおぞら', 'ほしぞら', 'みどり']);
  });

  it('全部売った持ち分と、手放した銘柄は出さない', () => {
    const plans = [term(1000, 10, '2026-01')];
    const sold = lot('はると', { plans });
    const trades = [
      {
        ...{ id: nextId(), lotId: sold.id, on: '2026-12-01' as CalendarDate },
        ...{ kind: 'sell' as const, quantity: 100_000, price: 20_000 },
      },
    ];
    expect(only(sold, { trades })).toEqual([]);
    expect(only(lot('はると', { plans }), { disposedOn: TODAY })).toEqual([]);
  });

  it('だれの分と条件で、合計もしぼれる', () => {
    const entries = [
      fund('ほしぞら', [
        lot('はると', { account: 'あおば証券', plans: [term(1000, 10, '2026-01')] }),
        lot('はると', { account: 'みなと証券', plans: [term(2000, 10, '2026-01')] }),
        lot('みお', { account: 'あおば証券', plans: [term(4000, 10, '2026-01')] }),
      ]),
    ];
    const keeps = keeperOf({ filter: {}, query: 'あおば' });
    expect(planTotal(rowsOf(entries)).now).toEqual({ count: 3, amount: 7000 });
    expect(planTotal(rowsOf(entries, ['はると'])).now.amount).toBe(3000);
    expect(planTotal(rowsOf(entries, ['はると'], keeps)).now.amount).toBe(1000);
  });

  it('再投資だけの設定と、積立もしているものを分けられる。やめた再投資は出さない', () => {
    const asset = {
      ...{ type: 'fund', per: 10_000 },
      distribution: { day: 20, months: [6, 12] },
    } as const;
    const [row] = only(lot('はると', { reinvests: [{ from: '2026-06' }] }), { asset });
    // 6 月の分は、まだ値段を待っている。12 月 20 日は日曜
    expect(row).toMatchObject({ saving: undefined, waiting: 1 });
    expect(row?.reinvesting).toEqual({
      ...{ nextOn: '2026-12-21', from: undefined, until: undefined },
    });
    expect(only(lot('はると', { reinvests: [{ from: '2026-01', until: '2026-06' }] }), { asset }))
      .toEqual([]); // prettier-ignore
  });
});

describe('毎月の合計', () => {
  const totalOf = (part: Partial<Lot>, product: Partial<Product> = {}) =>
    planTotal(only(lot('はると', part), product));

  it('口座の区分ごとに分ける。額の順にはしない', () => {
    const plans = [term(1000, 10, '2026-01')];
    const { now, byWrapper } = planTotal(
      rowsOf([
        fund('ほしぞら', [
          lot('はると', { plans }),
          lot('はると', { plans, wrapper: 'specific' }),
          lot('はると', { plans, wrapper: 'nisa-tsumitate' }),
          lot('みお', { plans, wrapper: 'nisa-tsumitate' }),
          lot('みお', { plans: [term(100, 10, '2026-01')], wrapper: 'nisa-growth' }),
        ]),
      ]),
    );
    expect(now).toEqual({ count: 5, amount: 4100 });
    expect(byWrapper).toEqual([
      { wrapper: 'nisa-growth', count: 1, amount: 100 },
      { wrapper: 'nisa-tsumitate', count: 2, amount: 2000 },
      { wrapper: 'specific', count: 1, amount: 1000 },
      { wrapper: undefined, count: 1, amount: 1000 },
    ]);
  });

  it('これから始まるものは、入れずに数える', () => {
    expect(totalOf({ plans: [term(1000, 10, '2027-01')] })).toMatchObject({
      now: { count: 0, amount: 0 },
      coming: { count: 1, amount: 1000 },
      replaced: { count: 0 },
    });
  });

  it('額が変わる予定なら、今月の額で数える', () => {
    const plans = [term(3000, 10, '2027-02'), term(1000, 10, '2026-01', '2027-01')];
    expect(totalOf({ plans })).toMatchObject({
      now: { count: 1, amount: 1000 },
      ...{ changing: 1, ending: 0, coming: { count: 0 } },
    });
    // 今月の分が済んでいても、今月の額は残っている
    const [before] = [term(1000, 10, '2026-01', '2026-12')];
    const lots = lot('はると', { plans: [before, term(3000, 10, '2027-01')] });
    const rounds = [{ id: lots.id, plan: { until: '2026-12' } }];
    expect(planTotal(only(lots, { rounds })).now.amount).toBe(1000);
  });

  it('今月の分が済んだ後で額を替え、前の額が残っていなければ、始まる前とは言わない', () => {
    const lots = lot('はると', { plans: [term(3000, 10, '2027-01')] });
    const rounds = [{ id: lots.id, plan: { until: '2026-12' } }];
    expect(planTotal(only(lots, { rounds }))).toMatchObject({
      ...{ now: { count: 0 }, coming: { count: 0 }, replaced: { count: 1, amount: 3000 } },
    });
  });

  it('やめる月までは入れ、その月の分が済めば出さない', () => {
    const lots = lot('はると', { plans: [term(1000, 10, '2026-01', '2026-12')] });
    expect(planTotal(only(lots))).toMatchObject({ now: { amount: 1000 }, ending: 1 });
    const rounds = [{ id: lots.id, plan: { until: '2026-12' } }];
    expect(only(lots, { rounds })).toEqual([]);
    expect(only(lot('はると', { plans: [term(1000, 10, '2026-01', '2026-11')] }))).toEqual([]);
  });

  it('続いていて、額も日も同じ設定は、変わる予定とみなさない。重なる月は、後の設定', () => {
    const same = [term(1000, 10, '2026-01', '2026-12'), term(1000, 10, '2027-01')];
    expect(totalOf({ plans: same })).toMatchObject({ now: { count: 1 }, changing: 0, ending: 0 });
    const overlapping = [term(1000, 10, '2026-01'), term(3000, 10, '2026-12')];
    expect(totalOf({ plans: overlapping })).toMatchObject({ now: { amount: 3000 }, changing: 0 });
  });
});

describe('画面', () => {
  const Link: FunctionComponent<{ to: string }> = ({ to, ...rest }) =>
    createElement('a', { href: to, ...rest });
  const vault = (id: string, canChange: boolean) => ({
    ...{ id, canChange, isPersonal: canChange, name: '架空の家' },
  });
  const shown = (
    entries: readonly ProductEntry[],
    { hidden = false, writable = true, ...state }: Record<string, unknown> = {},
  ) => {
    const props = {
      ...{ library: {}, navigation: { Link }, writable, today: TODAY },
      search: { query: '', searched: '', onQuery: () => undefined },
      state: {
        ...{ entries, holders: [], assetFilter: {}, complete: true, shownVault: null },
        vaults: [vault('mine', true), vault('shared', false)],
        ...state,
      },
    } as unknown as ScreenProps & Parameters<typeof PlanListScreen>[0];
    return renderToStaticMarkup(
      createElement(
        HiddenAmountsProvider,
        { value: hidden === true },
        createElement(PlanListScreen, props),
      ),
    );
  };
  const textOf = (html: string) => html.replace(/<[^>]+>/g, '');
  const plans = [term(12_345, 12, '2026-01')];

  it('次の約定の日は、休みならずらす。値段を待っている分の数も出す', () => {
    const saving = lot('はると', { plans, wrapper: 'nisa-growth', account: 'あおば証券' });
    const rounds = [{ id: saving.id, plan: { until: '2026-11' } }];
    const html = shown([fund('ほしぞら', [saving], { rounds })]);
    // 12 月 12 日は土曜なので 14 日で、もう過ぎた。1 月 12 日は火曜
    expect(textOf(html)).toContain('次の約定は 2027年1月12日');
    expect(textOf(html)).toContain('値段を待っている分が 1 つ');
    expect(textOf(html)).toContain('はると\u3000あおば証券\u3000NISA 成長投資枠');
    expect(html).toContain(`href="/products/ほしぞら/lots/${saving.id}/plan"`);
  });

  it('見るだけの保管庫と、直せないものは、製品の画面へ', () => {
    const view = fund('みどり', [lot('はると', { plans })], {}, { vaultId: 'shared' });
    const mine = fund('ほしぞら', [lot('はると', { plans })]);
    expect(shown([view])).toContain('href="/products/みどり"');
    expect(shown([{ ...mine, locked: 'unread' }])).toContain('/products/ほしぞら"');
    expect(shown([mine], { writable: false })).toContain('/products/ほしぞら"');
  });

  it('隠している間は、額を出さず、名前と日付は出す', () => {
    const later = [term(12_345, 12, '2026-01', '2026-12'), term(67_890, 12, '2027-01')];
    const entries = [
      fund('ほしぞら', [
        lot('はると', { plans: later }),
        lot('みお', { plans: [term(24_680, 20, '2027-02')], wrapper: 'specific' }),
      ]),
    ];
    const [open, hidden] = [textOf(shown(entries)), textOf(shown(entries, { hidden: true }))];
    for (const amount of ['12,345', '67,890', '24,680']) {
      expect(open).toContain(amount);
      expect(hidden).not.toContain(amount);
    }
    expect(hidden).toContain('ほしぞら');
    expect(hidden).toContain('2027年1月の分から');
  });

  it('受け取り終わるまで、合計を出さない。保管庫の絞り込みも効く', () => {
    const entries = [fund('ほしぞら', [lot('はると', { plans })])];
    expect(textOf(shown(entries, { complete: false }))).not.toContain('12,345');
    expect(textOf(shown(entries, { shownVault: 'shared' }))).not.toContain('12,345');
  });

  it('入口は、設定が 1 つもなければ出さない', () => {
    const entrance = (rows: ReturnType<typeof rowsOf>, hidden = false) =>
      renderToStaticMarkup(
        createElement(
          HiddenAmountsProvider,
          { value: hidden },
          createElement(PlanEntrance, { rows, Link } as never),
        ),
      );
    expect(entrance(only(lot('はると')))).toBe('');
    const one = lot('はると', { plans });
    expect(textOf(entrance(only(one)))).toContain('12,345');
    expect(textOf(entrance(only(one)))).not.toContain('合計に入れていません');
    // 数と合計が合わないときは、そのことを添える
    const both = [one, lot('みお', { plans: [term(67_890, 12, '2027-02')] })];
    const rows = rowsOf([fund('ほしぞら', both)]);
    expect(textOf(entrance(rows))).toContain(
      '積立 2 つ積立のうち 1 つは、今月の合計に入れていません',
    );
    expect(textOf(entrance(rows, true))).not.toMatch(/12,345|67,890/);
  });

  it('値段の入れ方は、入れられる人にだけ案内する', () => {
    const saving = lot('はると', { plans });
    expect(textOf(shown([fund('ほしぞら', [saving])]))).toContain('「資産の更新」で');
    const view = textOf(shown([fund('ほしぞら', [saving], {}, { vaultId: 'shared' })]));
    expect(view).toContain('値段を待っている分が');
    expect(view).not.toContain('「資産の更新」で');
  });

  it('これから始まる再投資は、いつの分からかを添える', () => {
    const asset = {
      ...{ type: 'fund', per: 10_000 },
      distribution: { day: 20, months: [3, 6] },
    } as const;
    const paying = lot('はると', { reinvests: [{ from: '2027-06' }] });
    expect(textOf(shown([fund('ほしぞら', [paying], { asset })]))).toContain(
      '分配金は2027年6月の分から再投資。次の決算日は 2027年6月21日',
    );
  });
});
