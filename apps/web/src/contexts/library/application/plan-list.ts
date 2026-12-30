import {
  type CalendarDate,
  dueRounds,
  hasRounds,
  type HeldLot,
  isDone,
  type Lot,
  monthAfter,
  nextRound,
  oneLine,
  type PlanTerm,
  planTerms,
  type NewerProduct,
  type Product,
  reinvestOf,
  trackOf,
  WRAPPERS,
} from '@torisetsu/domain/library';
import type { AssetRow } from './assets.ts';
import type { ProductEntry } from './state.ts';

// 積立と再投資の設定の一覧 (docs/assets.md の「積立の一覧」)。持ち分は `listAssets` の結果を使うので、「お金」の資産の
// 合計と、いつも同じ保管庫・同じ人・同じ条件の分になる

type AnyProduct = Product | NewerProduct;

const JAPANESE = new Intl.Collator('ja');

export interface Saving {
  /** 今月の設定。これから始まるか、今月の分の額が残っていなければ undefined */
  readonly now: PlanTerm | undefined;
  /** 来月から後の設定。古い順 */
  readonly later: readonly PlanTerm[];
  /** `now` か、なければ `later` のはじめ */
  readonly shown: PlanTerm;
  /** 今月の分は済んでいるが、その額は残っていない。済んだ後で設定を替えると、前の設定は消える */
  readonly isReplaced: boolean;
  /** 次の約定の日。今日も入る */
  readonly nextOn: CalendarDate | undefined;
}

export interface Reinvesting {
  /** これから始まるなら、はじめの月 */
  readonly from: string | undefined;
  /** 次の決算日。決算日を入れていなければ undefined */
  readonly nextOn: CalendarDate | undefined;
  readonly until: string | undefined;
}

export interface PlanRow {
  readonly entry: ProductEntry;
  readonly lot: HeldLot;
  readonly saving: Saving | undefined;
  readonly reinvesting: Reinvesting | undefined;
  /** 値段を待っている分の数 */
  readonly waiting: number;
}

/** 次の設定が始まる前の月で切る。続いていて、額も日も同じものは、1 つにする */
function termsIn(lot: Pick<Lot, 'plans'>): PlanTerm[] {
  const terms = planTerms(lot);
  const found: PlanTerm[] = [];
  for (const [index, { amount, day, from, until }] of terms.entries()) {
    const next = terms[index + 1];
    const last = [until, next && monthAfter(next.from, -1)]
      .filter((each) => each !== undefined)
      .sort()[0];
    if (last !== undefined && last < from) continue;
    const before = found.at(-1);
    const isSame =
      before?.until !== undefined &&
      monthAfter(before.until, 1) === from &&
      before.amount === amount &&
      before.day === day;
    if (isSame) found.pop();
    found.push({
      ...{ amount, day, from: isSame ? before.from : from },
      ...(last !== undefined && { until: last }),
    });
  }
  return found;
}

function savingOf(product: AnyProduct, lot: Lot, today: CalendarDate): Saving | undefined {
  const month = today.slice(0, 7);
  const track = trackOf(product, lot.id, 'plan');
  const terms = termsIn(lot);
  const now = terms.find(
    ({ from, until }) => from <= month && (until === undefined || until >= month),
  );
  const later = terms.filter(({ from }) => from > month);
  const shown = now ?? later[0];
  // やめる月の分まで済めば、やめたものとして出さない
  const isOver = later.length === 0 && now?.until !== undefined && isDone(track, now.until);
  if (!shown || isOver) return undefined;
  return {
    ...{ now, later, shown },
    isReplaced: !now && isDone(track, month),
    nextOn: nextRound(product, lot, 'plan', today)?.on,
  };
}

function reinvestingOf(
  product: AnyProduct,
  lot: Lot,
  today: CalendarDate,
): Reinvesting | undefined {
  const nextOn = nextRound(product, lot, 'reinvest', today)?.on;
  if (nextOn === undefined && !reinvestOf(lot)) return undefined;
  const last = [...(lot.reinvests ?? [])].sort((a, b) => (a.from < b.from ? -1 : 1)).at(-1);
  const starts = (lot.reinvests ?? []).map(({ from }) => from).sort()[0];
  return {
    nextOn,
    from: starts !== undefined && starts > today.slice(0, 7) ? starts : undefined,
    until: last?.until,
  };
}

const nameOf = ({ entry: { product } }: PlanRow): string =>
  oneLine(product.nickname ?? product.name);

/** 積立か再投資の設定がある持ち分。設定日の順で、再投資だけのものは最後 */
export function planRows(
  rows: readonly Pick<AssetRow, 'entry' | 'lots'>[],
  today: CalendarDate,
): PlanRow[] {
  const dayOf = ({ saving }: PlanRow) => saving?.shown.day ?? Infinity;
  return rows
    .filter(({ entry }) => hasRounds(entry.product))
    .flatMap(({ entry, lots }) => {
      const found = lots.flatMap((lot) => {
        const saving = savingOf(entry.product, lot.start, today);
        const reinvesting = reinvestingOf(entry.product, lot.start, today);
        return saving || reinvesting ? [{ entry, lot, saving, reinvesting }] : [];
      });
      // 記録の全部を調べるので、設定のあるものだけ、1 度だけ計算する
      const due = found.length > 0 ? dueRounds(entry.product, today) : [];
      return found.map((row) => ({
        ...row,
        waiting: due.filter(({ lotId }) => lotId === row.lot.id).length,
      }));
    })
    .sort((a, b) => {
      const [left, right] = [dayOf(a), dayOf(b)];
      return left === right ? JAPANESE.compare(nameOf(a), nameOf(b)) : left - right;
    });
}

export interface PlanSum {
  readonly count: number;
  /** 毎月の額 (円) */
  readonly amount: number;
}

export interface PlanTotal {
  /** 今月の時点で動いている積立 */
  readonly now: PlanSum;
  /** `now` を口座の区分で分けたもの。額の順にはしない。金額を隠している間に、どれが多いかが分からないように */
  readonly byWrapper: readonly (PlanSum & { readonly wrapper: string | undefined })[];
  /** これから始まるもの。`now` に入れていない */
  readonly coming: PlanSum;
  /** 今月の額が残っていないもの。`now` に入れていない。額は、これからのもの */
  readonly replaced: PlanSum;
  /** `now` のうち、額か日が変わるか、間を空けて続くものの数 */
  readonly changing: number;
  /** `now` のうち、このままやめるものの数 */
  readonly ending: number;
}

const sumOf = (savings: readonly Saving[]): PlanSum => ({
  count: savings.length,
  amount: savings.reduce((all, { shown }) => all + shown.amount, 0),
});

export function planTotal(rows: readonly PlanRow[]): PlanTotal {
  const saved = rows.flatMap(({ lot, saving }) =>
    saving ? [{ ...saving, wrapper: lot.wrapper }] : [],
  );
  const running = saved.filter(({ now }) => now);
  const waiting = saved.filter(({ now }) => !now);
  const rank = (wrapper: string | undefined) => {
    const index = WRAPPERS.findIndex((known) => known === wrapper);
    return wrapper === undefined ? Infinity : index < 0 ? WRAPPERS.length : index;
  };
  const wrappers = [...new Set(running.map(({ wrapper }) => wrapper))].sort((a, b) =>
    rank(a) === rank(b) ? 0 : rank(a) - rank(b),
  );
  return {
    now: sumOf(running),
    byWrapper: wrappers.map((wrapper) => ({
      wrapper,
      ...sumOf(running.filter((each) => each.wrapper === wrapper)),
    })),
    coming: sumOf(waiting.filter(({ isReplaced }) => !isReplaced)),
    replaced: sumOf(waiting.filter(({ isReplaced }) => isReplaced)),
    changing: running.filter(({ later }) => later.length > 0).length,
    ending: running.filter(({ now, later }) => later.length === 0 && now?.until !== undefined)
      .length,
  };
}
