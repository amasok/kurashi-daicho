import {
  type CalendarDate,
  type Dividend,
  type DividendPayment,
  dividendsOf,
  dividendTotal,
  type DividendTotal,
  type HeldLot,
  isBond,
  type LotDividend,
  lotDividend,
  nextHoldOn,
  nextPaidIn,
  daysBetween,
  oneLine,
  paysDividends,
  plansDividends,
} from '@torisetsu/domain/library';
import { type AssetList, listAssets } from './assets.ts';
import { isInUse, type LibraryState, type ProductEntry, vaultOf } from './state.ts';

// 配当の予定と、利回りの一覧 (docs/assets.md の A-3)。額の計算は domain の `dividend.ts`。持ち分は、選んだ人の
// 分だけの `listAssets` の結果を使うので、「お金」の資産の合計と、いつも同じものを数える

const JAPANESE = new Intl.Collator('ja');
const nameOf = ({ product }: ProductEntry): string => oneLine(product.nickname ?? product.name);
const byName = (a: { readonly entry: ProductEntry }, b: { readonly entry: ProductEntry }): number =>
  JAPANESE.compare(nameOf(a.entry), nameOf(b.entry));

export interface DividendRow {
  readonly entry: ProductEntry;
  /** 選んだ人の持ち分のうち、配当の分かるもの */
  readonly lots: readonly { readonly lot: HeldLot; readonly dividend: LotDividend }[];
  readonly total: DividendTotal;
  /** 高配当の印 */
  readonly isHigh: boolean;
}

/** 選んだ人が持っている、金でないもの。配当の予定のないものも入る */
export const dividendRows = ({ rows, today }: AssetList): DividendRow[] =>
  rows
    .filter(({ entry, lots }) => paysDividends(entry.product) && lots.length > 0)
    .map(({ entry, lots, figures }) => {
      const found = lots.flatMap((lot, index) => {
        const figure = figures[index];
        const dividend = figure && lotDividend(entry.product, lot, figure, today);
        return dividend ? [{ lot, dividend }] : [];
      });
      return {
        entry,
        lots: found,
        total: dividendTotal(found.map(({ dividend }) => dividend)),
        isHigh: entry.product.asset?.highDividend === true,
      };
    });

/** 入るお金の呼び方。まとめの画面では、債券が 1 つでもあれば、利子も入っていると分かるようにする */
export const incomeName = (products: readonly Pick<ProductEntry['product'], 'asset'>[]): string =>
  products.some(({ asset }) => isBond(asset)) ? '配当・利子' : '配当';
/** 1 つの銘柄の画面での呼び方 */
export const incomeOf = ({ asset }: Pick<ProductEntry['product'], 'asset'>): string =>
  isBond(asset) ? '利子' : '配当';

/** 銘柄をまたいだ合計。利回りは、合計どうしで割る */
export const totalOfRows = (rows: readonly DividendRow[]): DividendTotal =>
  dividendTotal(rows.flatMap(({ lots }) => lots.map(({ dividend }) => dividend)));

/** 税を引く前の配当が、合計に占める割合。多い順。隠している間は、名前の順 */
export function shareRows(
  rows: readonly DividendRow[],
  isHidden: boolean,
): (DividendRow & { readonly share: number })[] {
  const paying = rows.filter(({ lots }) => lots.length > 0);
  const { gross } = totalOfRows(paying);
  return paying
    .map((row) => ({ ...row, share: gross > 0 ? row.total.gross / gross : 0 }))
    .sort((a, b) => (isHidden ? 0 : b.total.gross - a.total.gross) || byName(a, b));
}

export interface YieldList {
  /** 利回りの高い順。配当の予定がないものは、最後 */
  readonly rows: readonly (DividendRow & { readonly share: number })[];
  readonly total: DividendTotal;
  /** 配当の予定がなく、計算に入れていない銘柄の数 */
  readonly unplanned: number;
}

/** @param only 高配当の印のあるものだけにするか、配当の予定のあるものすべてにするか */
export function listYields(all: readonly DividendRow[], only: 'high' | 'all'): YieldList {
  const rows = all.filter(({ isHigh, lots }) => (only === 'high' ? isHigh : lots.length > 0));
  const total = totalOfRows(rows);
  const rank = ({ lots, total: { onCost } }: DividendRow) =>
    lots.length === 0 ? -2 : (onCost ?? -1);
  return {
    rows: rows
      .map((row) => ({ ...row, share: total.yearly > 0 ? row.total.yearly / total.yearly : 0 }))
      .sort(
        (a, b) =>
          rank(b) - rank(a) || (b.total.onValue ?? -1) - (a.total.onValue ?? -1) || byName(a, b),
      ),
    total,
    unplanned: rows.filter(({ lots }) => lots.length === 0).length,
  };
}

/** これから入る、1 つの持ち分の 1 回分 */
export interface ComingDividend extends DividendPayment {
  readonly entry: ProductEntry;
  readonly lot: HeldLot;
}

export interface ComingMonth {
  /** その月の 1 日 */
  readonly month: CalendarDate;
  readonly net: number;
  readonly payments: readonly ComingDividend[];
}

/** これから 1 年に入る予定。近い月から。どの予定も多くて 1 回ずつ入るので、足すと合計になる */
export function comingMonths(
  rows: readonly DividendRow[],
  today: CalendarDate,
  isHidden: boolean,
): ComingMonth[] {
  const months = new Map<CalendarDate, ComingDividend[]>();
  for (const { entry, lots } of rows) {
    for (const { lot, dividend } of lots) {
      for (const payment of dividend.payments) {
        const month = nextPaidIn(payment.dividend, entry.product.dividendLog ?? [], today);
        const found = months.get(month) ?? [];
        found.push({ ...payment, entry, lot });
        months.set(month, found);
      }
    }
  }
  return [...months]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([month, payments]) => {
      const sums = new Map<string, number>();
      for (const { entry, net } of payments) {
        sums.set(entry.id, (sums.get(entry.id) ?? 0) + net);
      }
      const sumOf = ({ entry }: ComingDividend) => sums.get(entry.id) ?? 0;
      return {
        month,
        net: payments.reduce((all, { net }) => all + net, 0),
        // 同じ銘柄の持ち分は、続けて並べる
        payments: payments.sort(
          (a, b) =>
            (isHidden ? 0 : sumOf(b) - sumOf(a)) ||
            byName(a, b) ||
            (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0),
        ),
      };
    });
}

/** 1 月から 12 月までの、税引き後の額 */
export const monthlyNets = (months: readonly ComingMonth[]): number[] =>
  Array.from({ length: 12 }, (_, index) =>
    months
      .filter(({ month }) => Number(month.slice(5, 7)) === index + 1)
      .reduce((all, { net }) => all + net, 0),
  );

/** 次の配当の 1 件。同じ月のほかの銘柄は、数だけを返す */
export function nextDividend(months: readonly ComingMonth[]) {
  const [first] = months;
  const entry = first?.payments[0]?.entry;
  if (!first || !entry) return undefined;
  const mine = first.payments.filter((payment) => payment.entry.id === entry.id);
  return {
    entry,
    month: first.month,
    net: mine.reduce((all, { net }) => all + net, 0),
    others: new Set(first.payments.map((payment) => payment.entry.id)).size - 1,
  };
}

/** 「近いうちに決まる日」に出す日数 */
const HOLD_WITHIN_DAYS = 120;

export interface HoldRow {
  readonly entry: ProductEntry;
  readonly dividend: Dividend;
  readonly on: CalendarDate;
  readonly daysLeft: number;
}

/** 近いうちに来る「いつまで持つか」。知らせるかどうかは見ない */
export const listHolds = (rows: readonly DividendRow[], today: CalendarDate): HoldRow[] =>
  rows
    .filter(({ lots }) => lots.length > 0)
    .flatMap(({ entry }) =>
      dividendsOf(entry.product).flatMap((dividend): HoldRow[] => {
        const on = nextHoldOn(dividend, today);
        const daysLeft = on && daysBetween(today, on);
        return daysLeft !== undefined && daysLeft <= HOLD_WITHIN_DAYS
          ? [{ entry, dividend, on: on as CalendarDate, daysLeft }]
          : [];
      }),
    )
    .sort((a, b) => a.daysLeft - b.daysLeft || byName(a, b));

export interface HighChoice {
  readonly entry: ProductEntry;
  readonly isHigh: boolean;
  /** 買った額での利回り。求められなければ undefined */
  readonly onCost: number | undefined;
  readonly isPlanned: boolean;
}

/**
 * 高配当の印を付けられるもの。名前の順。印は銘柄のものなので、人と保管庫の絞り込みは効かせない。
 * 「見るだけ」のものと直せないものは入れない
 */
export function highChoices(
  state: Pick<LibraryState, 'entries' | 'vaults'>,
  today: CalendarDate,
): HighChoice[] {
  const can = state.entries.filter(
    (entry) =>
      isInUse(entry) &&
      entry.locked === null &&
      entry.product.asset !== undefined &&
      plansDividends(entry.product) &&
      vaultOf(state, entry)?.canChange !== false,
  );
  const planned = new Map(
    dividendRows(listAssets(can, [], today, true)).map((row) => [row.entry.id, row.total]),
  );
  return can
    .map((entry) => ({
      entry,
      isHigh: entry.product.asset?.highDividend === true,
      onCost: planned.get(entry.id)?.onCost,
      isPlanned: dividendsOf(entry.product).length > 0,
    }))
    .sort(byName);
}
