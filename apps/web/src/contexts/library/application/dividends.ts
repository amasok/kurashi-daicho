import {
  type Benefit,
  benefitMonths,
  type BenefitMonths,
  benefitYear,
  type BenefitYear,
  type CalendarDate,
  type Dividend,
  type DividendPayment,
  dividendsOf,
  dividendTotal,
  type DividendTotal,
  type HeldLot,
  isBond,
  isMmf,
  type LotDividend,
  lotDividend,
  type LotYield,
  nextHoldOn,
  nextPaidIn,
  daysBetween,
  oneLine,
  paysDividends,
  plansDividends,
  takesBenefits,
  yieldsWithBenefits,
} from '@torisetsu/domain/library';
import type { UsdRate } from '@torisetsu/domain/rates';
import { type AssetList, isInDollars, listAssets, type LotOfAsset } from './assets.ts';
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
  /** 現金の配当だけの合計 */
  readonly total: DividendTotal;
  /** ドル建てだけ。1 年分のドル (セント)。税を引く前 */
  readonly dollars: number | undefined;
  /** 選んだ人がもらえる株主優待。`yen` と `byLot` は、条件に当てはまる持ち分の分だけ */
  readonly benefits: BenefitYear;
  /** `benefits.yen` を、権利が決まる月に分けたもの */
  readonly benefitMonths: BenefitMonths;
  /** 優待も入れた利回りに使う持ち分。配当の予定がなくても、優待があれば入る */
  readonly yields: readonly (LotYield & { readonly lot: HeldLot })[];
  /** 高配当の印 */
  readonly isHigh: boolean;
}

/** 選んだ人が持っている、金でないもの。配当の予定のないものも入る */
export const dividendRows = ({ rows, today, dollar }: AssetList): DividendRow[] =>
  rows
    .filter(({ entry, lots }) => paysDividends(entry.product) && lots.length > 0)
    .map(({ entry, lots, unfiltered, figures }) => {
      const held = lots.map((lot, index) => {
        const figure = figures[index] ?? { value: undefined, cost: undefined };
        const dividend = lotDividend(entry.product, lot, figure, today, dollar?.rate?.sen);
        return { lot, figures: figure, dividend };
      });
      const found = held.flatMap(({ lot, dividend }) => (dividend ? [{ lot, dividend }] : []));
      const whole = benefitYear(entry.product, unfiltered);
      const kept = new Set(lots);
      const keeps = (index: number) => {
        const lot = unfiltered[index];
        return lot !== undefined && kept.has(lot);
      };
      const byLot = whole.byLot.filter((_, index) => keeps(index));
      const benefits = { ...whole, byLot, yen: byLot.reduce((all, yen) => all + yen, 0) };
      return {
        entry,
        lots: found,
        total: dividendTotal(found.map(({ dividend }) => dividend)),
        dollars: isInDollars(entry)
          ? found.reduce((all, { dividend }) => all + (dividend.dollars ?? 0), 0)
          : undefined,
        benefits,
        benefitMonths: benefitMonths(whole, keeps),
        yields: yieldsWithBenefits({ byLot, yen: whole.yen }, held),
        isHigh: entry.product.asset?.highDividend === true,
      };
    });

/** 入るお金の呼び方。まとめの画面では、債券が 1 つでもあれば、利子も入っていると分かるようにする */
export const incomeName = (products: readonly Pick<ProductEntry['product'], 'asset'>[]): string =>
  products.some(({ asset }) => isBond(asset)) ? '配当・利子' : '配当';
/** 1 つの銘柄の画面での呼び方 */
export const incomeOf = ({ asset }: Pick<ProductEntry['product'], 'asset'>): string =>
  isBond(asset) ? '利子' : isMmf(asset) ? '分配金' : '配当';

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

/** 株主優待を記録してあるか。なければ、優待を入れるかどうかを選ばせない */
export const hasBenefits = (
  product: Pick<ProductEntry['product'], 'kind' | 'asset' | 'benefits'>,
) => takesBenefits(product) && (product.benefits ?? []).length > 0;

/** 利回りに優待を入れるか。記録が 1 つもなければ、選んだものによらず、配当だけ */
export const benefitChoice = ({
  entries,
  countsBenefits,
}: Pick<LibraryState, 'entries' | 'countsBenefits'>) => {
  const canChoose = entries.some((entry) => isInUse(entry) && hasBenefits(entry.product));
  return { canChoose, counts: canChoose && countsBenefits };
};

/** 選んだほうの利回りに使う持ち分 */
export const countedLots = (
  { lots, yields }: Pick<DividendRow, 'lots' | 'yields'>,
  counts: boolean,
): readonly (LotYield & { readonly lot: HeldLot })[] =>
  counts ? yields : lots.map(({ lot, dividend }) => ({ ...dividend, lot }));

export interface YieldRow extends DividendRow {
  /** 選んだほうの合計 */
  readonly shown: DividendTotal;
  /** 計算に入れたか */
  readonly isCounted: boolean;
  readonly share: number;
}

export interface YieldList {
  /** 利回りの高い順。計算に入れていないものは、最後 */
  readonly rows: readonly YieldRow[];
  readonly total: DividendTotal;
  /** 配当の予定 (優待を入れるなら、数えた優待も) がなく、計算に入れていない銘柄 */
  readonly unplanned: readonly ProductEntry[];
  /** 取得額が分からず、取得額での利回りに入れていない持ち分 */
  readonly uncosted: readonly LotOfAsset[];
  /** 評価額が分からず、いまの値段での利回りに入れていない持ち分 */
  readonly unvalued: readonly LotOfAsset[];
  /** この一覧の、現金の配当の 1 年分 */
  readonly paid: number;
  readonly benefits: BenefitSum;
}

export interface UnpricedBenefit {
  readonly entry: ProductEntry;
  readonly benefit: Benefit;
}
export interface BenefitSum {
  readonly yen: number;
  /** 円に直せずに入れていない優待 */
  readonly unpriced: readonly UnpricedBenefit[];
}

/** 銘柄をまたいだ優待の合計 */
export const benefitsOfRows = (
  rows: readonly Pick<DividendRow, 'entry' | 'benefits'>[],
): BenefitSum => ({
  yen: rows.reduce((all, { benefits }) => all + benefits.yen, 0),
  unpriced: rows
    .flatMap(({ entry, benefits }) =>
      benefits.rows.flatMap(({ benefit, state }) =>
        state === 'unpriced' ? [{ entry, benefit }] : [],
      ),
    )
    .sort(byName),
});

/**
 * @param only 高配当の印のあるものだけにするか、計算に入るものすべてにするか
 * @param counts 優待を入れるか。並びも全体も、選んだほうで決める
 */
export function listYields(
  all: readonly DividendRow[],
  only: 'high' | 'all',
  counts = false,
): YieldList {
  const wanted = all.filter(({ isHigh }) => only === 'all' || isHigh);
  const rows = wanted
    .map((row) => {
      const counted = countedLots(row, counts);
      return { ...row, shown: dividendTotal(counted), isCounted: counted.length > 0 };
    })
    .filter(({ isCounted }) => only === 'high' || isCounted);
  const lots = rows.flatMap((row) =>
    countedLots(row, counts).map((each) => ({ entry: row.entry, ...each })),
  );
  const total = dividendTotal(lots);
  const without = (name: 'value' | 'cost') =>
    lots
      .filter((each) => each[name] === undefined)
      .map(({ entry, lot }) => ({ entry, lot }))
      .sort(byName);
  const rank = ({ isCounted, shown: { onCost } }: Omit<YieldRow, 'share'>) =>
    isCounted ? (onCost ?? -1) : -2;
  return {
    rows: rows
      .map((row) => ({ ...row, share: total.yearly > 0 ? row.shown.yearly / total.yearly : 0 }))
      .sort(
        (a, b) =>
          rank(b) - rank(a) || (b.shown.onValue ?? -1) - (a.shown.onValue ?? -1) || byName(a, b),
      ),
    total,
    unplanned: rows
      .filter(({ isCounted }) => !isCounted)
      .sort(byName)
      .map(({ entry }) => entry),
    ...{ uncosted: without('cost'), unvalued: without('value') },
    paid: totalOfRows(rows).yearly,
    // 円に直せない優待しかない銘柄は、一覧には出ないので、外す前に数える
    benefits: benefitsOfRows(wanted),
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
  /** 取得額での利回り。求められなければ undefined */
  readonly onCost: number | undefined;
  /** 配当の予定 (優待を入れるなら、数えた優待も) がある */
  readonly isPlanned: boolean;
  /** `onCost` に優待を入れたか */
  readonly hasBenefits: boolean;
}

/**
 * 高配当の印を付けられるもの。名前の順。印は銘柄のものなので、人と保管庫の絞り込みは効かせない。
 * 「見るだけ」のものと直せないものは入れない
 */
export function highChoices(
  state: Pick<LibraryState, 'entries' | 'vaults' | 'countsBenefits'>,
  today: CalendarDate,
  rates: readonly UsdRate[],
): HighChoice[] {
  const can = state.entries.filter(
    (entry) =>
      isInUse(entry) &&
      entry.locked === null &&
      entry.product.asset !== undefined &&
      plansDividends(entry.product) &&
      vaultOf(state, entry)?.canChange !== false,
  );
  const { counts } = benefitChoice(state);
  const planned = new Map(
    dividendRows(listAssets(can, [], today, true, rates)).map((row) => {
      const counted = countedLots(row, counts);
      return [row.entry.id, { onCost: dividendTotal(counted).onCost, count: counted.length }];
    }),
  );
  return can
    .map((entry) => ({
      entry,
      isHigh: entry.product.asset?.highDividend === true,
      onCost: planned.get(entry.id)?.onCost,
      isPlanned: dividendsOf(entry.product).length > 0 || (planned.get(entry.id)?.count ?? 0) > 0,
      hasBenefits: counts && hasBenefits(entry.product),
    }))
    .sort(byName);
}
