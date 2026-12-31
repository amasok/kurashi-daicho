import {
  assetPriceOf,
  type AssetTotal,
  type CalendarDate,
  type HeldLot,
  isAtPar,
  isDollar,
  isHolding,
  isSplitTaken,
  isUnitPrice,
  isMmf,
  keepsBalance,
  latestBalance,
  latestQuote,
  mmfCost,
  oneLine,
  type Quote,
  rateGaps,
  tradeRows,
  withAssumedRates,
} from '@torisetsu/domain/library';
import { rateOn, type UsdRate } from '@torisetsu/domain/rates';
import type { AssetList, AssetRow, LotOfAsset } from './assets.ts';
import { rateGuide } from './rate-input.ts';
import { isDisposed, type LibraryState, type ProductEntry, vaultOf } from './state.ts';
import { canEditTrade } from './trade-input.ts';

// 計算に入れていないものや、目安のものが、どの持ち分のことか (docs/assets.md の「どの持ち分のことか」)。画面に出す数も、
// ここで返す並びの長さから出す

const JAPANESE = new Intl.Collator('ja');

/** 名前の順。額の順にすると、金額を隠している間も、多い少ないが分かる */
export const byEntryName = (
  a: { readonly entry: ProductEntry },
  b: { readonly entry: ProductEntry },
): number => {
  const [left, right] = [a, b].map(({ entry: { product } }) =>
    oneLine(product.nickname ?? product.name),
  );
  return JAPANESE.compare(left ?? '', right ?? '');
};

export interface MissingLots {
  /** 値段か数が分からず、評価額に入れていない */
  readonly unvalued: readonly LotOfAsset[];
  /** 買値が分からず、差に入れていない */
  readonly uncosted: readonly LotOfAsset[];
  /** 買った日のレートも、いまのレートも分からず、差に入れていない */
  readonly unrated: readonly LotOfAsset[];
  /** 買った日のレートが分からず、いまのレートで計算した */
  readonly estimated: readonly LotOfAsset[];
}

/** 数え方は `assetTotal` と同じで、取得額というもののない現金・預金などは入れない (`missingBalances`)。ドル円のレートがないだけのものは、`RateNote` が伝えるので、`unvalued` に入れない */
export function missingLots(
  rows: readonly Pick<AssetRow, 'entry' | 'lots' | 'figures' | 'estimated'>[],
  total: Pick<AssetTotal, 'value'>,
): MissingLots {
  const all = rows
    .flatMap(({ entry, lots, figures, estimated }) =>
      lots.flatMap((lot, index) => {
        const figure = figures[index];
        return figure && !figure.isEmpty && !figure.isCostless
          ? [{ item: { entry, lot }, figure, isEstimated: estimated.includes(figure) }]
          : [];
      }),
    )
    .sort((a, b) => byEntryName(a.item, b.item));
  const pick = (keeps: (each: (typeof all)[number]) => boolean) =>
    all.filter(keeps).map(({ item }) => item);
  return {
    unvalued: pick(
      ({ figure }) => figure.value === undefined && figure.dollars?.value === undefined,
    ),
    uncosted: pick(({ figure }) => figure.cost === undefined && figure.dollars?.cost === undefined),
    unrated: pick(({ figure }) => figure.cost === undefined && figure.dollars?.cost !== undefined),
    estimated: pick(
      ({ figure, isEstimated }) =>
        isEstimated && (total.value === undefined || figure.value !== undefined),
    ),
  };
}

/** いちばん古い値段の銘柄。名前の順 */
export const oldestAssets = ({
  rows,
  oldest,
  today,
}: Pick<AssetList, 'rows' | 'oldest' | 'today'>): {
  readonly entry: ProductEntry;
  readonly quote: Quote;
}[] =>
  rows
    .flatMap(({ entry, total }) => {
      const { product } = entry;
      const quote =
        total.value === undefined || isAtPar(product.asset)
          ? undefined
          : latestQuote(product, today);
      return quote && quote.on === oldest ? [{ entry, quote }] : [];
    })
    .sort(byEntryName);

/** 残高をまだ入れていない口座と、残高がいちばん古い口座。名前の順 */
export function missingBalances({
  rows,
  oldestBalance,
  today,
}: Pick<AssetList, 'rows' | 'oldestBalance' | 'today'>): {
  readonly empty: readonly ProductEntry[];
  readonly oldest: readonly ProductEntry[];
} {
  const accounts = rows
    .filter(({ entry }) => keepsBalance(entry.product.asset))
    .map(({ entry, total }) => ({
      ...{ entry, isCounted: total.value !== undefined },
      on: latestBalance(entry.product, today)?.on,
    }))
    .sort(byEntryName);
  return {
    empty: accounts.flatMap(({ entry, on }) => (on === undefined ? [entry] : [])),
    // 円にできず、評価額に入れていないドルの口座は、日付が同じでも入れない
    oldest: accounts.flatMap(({ entry, isCounted, on }) =>
      isCounted && on === oldestBalance ? [entry] : [],
    ),
  };
}

/**
 * 足りないものを入れる所
 * - `lot`: はじめに入れた持ち分
 * - `adjust`: 「実際の数に合わせる」
 * - `quote`: 値段
 * - `edit`: 銘柄のこと
 */
export type FixPlace = 'lot' | 'adjust' | 'quote' | 'edit' | { readonly tradeId: string };

export interface Gap {
  /** 足りないもの */
  readonly lacks:
    | 'cost'
    | 'folded-cost'
    | 'count'
    | 'price'
    | 'bought-on'
    | 'rate'
    | 'average-rate'
    | 'folded-rate'
    | 'rate-now'
    | 'paid'
    | 'paid-moved';
  /** 足りないものがある売買か、レートのない日。なければ undefined */
  readonly on?: CalendarDate | undefined;
  /** 直せる所がなければ undefined */
  readonly at: FixPlace | undefined;
}

const RATE_NOW: Gap = { lacks: 'rate-now', at: undefined };
const countGap = ({ isTraded }: HeldLot): Gap => ({
  lacks: 'count',
  at: isTraded ? 'adjust' : 'lot',
});

/** 評価額が出ないわけ */
export function valueGapOf({ entry: { product }, lot }: LotOfAsset, today: CalendarDate): Gap {
  if (!isHolding(lot.quantity)) return countGap(lot);
  if (assetPriceOf(product, today) === undefined) return { lacks: 'price', at: 'quote' };
  return isDollar(product.asset) ? RATE_NOW : countGap(lot);
}

/**
 * MMF の、円での取得額が出ないわけ
 * @param rates なければ、どの日のレートがないかは分からない
 */
function mmfGap(
  product: ProductEntry['product'],
  today: CalendarDate,
  rates?: readonly UsdRate[],
): Gap {
  const paid = mmfCost(product, today, (on) => rates && rateOn(rates, on)?.sen);
  switch (paid.state) {
    case 'none':
      return { lacks: 'paid', at: 'edit' };
    case 'moved':
      return { lacks: 'paid-moved', at: 'edit' };
    case 'rate':
      return { lacks: 'rate', on: rates && paid.on, at: undefined };
    case 'known':
      return RATE_NOW;
  }
}

/** 取得額が出ないわけ。平均の買値が分からなくなった、いちばん前の所を返す */
export function costGapOf({ entry: { product }, lot }: LotOfAsset, today: CalendarDate): Gap {
  if (isMmf(product.asset)) return mmfGap(product, today);
  const { start } = lot;
  if (!isHolding(lot.quantity)) return countGap(lot);
  if (lot.unitCost !== undefined) return isDollar(product.asset) ? RATE_NOW : countGap(lot);
  // 新しい順
  const rows = tradeRows(product, start);
  // 全部売った後に買えば、前の買値は残らない
  const again = rows.findIndex(({ item }, index) => {
    const before = rows[index + 1];
    const kind = 'trade' in item ? item.trade.kind : 'sum' in item ? item.sum.kind : undefined;
    return kind === 'buy' && (before ? before.quantity : start.quantity) === 0;
  });
  const used = again < 0 ? rows : rows.slice(0, again + 1);
  const known = used.findIndex(({ average }) => average !== undefined);
  const isStart = known < 0 && again < 0 && !isUnitPrice(start.cost);
  const item = isStart ? undefined : (known < 0 ? used.at(-1) : used[known - 1])?.item;
  /** 後で精錬分割していれば、分けた分の取得額が変わるので、前の買値は直せない。いまの平均を入れてもらう */
  const isSplitAfter = (day: CalendarDate | undefined) =>
    (product.trades ?? []).some(
      (trade) =>
        trade.lotId === lot.id &&
        isSplitTaken(product, trade) &&
        (day === undefined || trade.on >= day),
    );
  if (!item || 'split' in item) {
    return { lacks: 'cost', at: isSplitAfter(undefined) ? 'adjust' : 'lot' };
  }
  if ('sum' in item) return { lacks: 'folded-cost', at: 'adjust' };
  const { trade } = item;
  return {
    ...{ lacks: 'cost', on: trade.on },
    at: isSplitAfter(trade.on)
      ? 'adjust'
      : canEditTrade(product, trade)
        ? { tradeId: trade.id }
        : undefined,
  };
}

/** 円の取得額が出ないか、目安になるわけ。その日のレートでは補えなかった所を返す */
export function rateGapOf(
  { entry: { product }, lot }: LotOfAsset,
  rates: readonly UsdRate[],
  today: CalendarDate,
): Gap {
  if (isMmf(product.asset)) return mmfGap(product, today, rates);
  const counted = withAssumedRates(product, rateGuide(rates, today));
  const start = counted.product.lots?.find(({ id }) => id === lot.id);
  const at = start && rateGaps(counted, start).find(({ by }) => by !== 'day')?.at;
  if (at === undefined || at === 'lot') {
    const on = start?.boughtOn;
    return { lacks: on === undefined ? 'bought-on' : 'rate', on, at: 'lot' };
  }
  if (at === 'adjust') return { lacks: 'folded-rate', at };
  const trade = product.trades?.find(({ id }) => id === at.tradeId);
  return {
    // 数を合わせた日は、買った日ではない
    lacks: trade?.kind === 'adjust' ? 'average-rate' : 'rate',
    on: trade?.on,
    at: trade && canEditTrade(product, trade) ? at : undefined,
  };
}

/** 差が出ないわけ。評価額を先に見る */
export const gapOf = (item: LotOfAsset, today: CalendarDate): Gap =>
  isMmf(item.entry.product.asset) ||
  (isHolding(item.lot.quantity) && assetPriceOf(item.entry.product, today) !== undefined)
    ? costGapOf(item, today)
    : valueGapOf(item, today);

/** 直す画面を開けるか。開けなければ、銘柄の画面へつなぐ */
export const canFix = (
  state: Pick<LibraryState, 'vaults'>,
  entry: ProductEntry,
  writable: boolean,
): boolean =>
  writable &&
  entry.locked === null &&
  !isDisposed(entry) &&
  vaultOf(state, entry)?.canChange !== false;
