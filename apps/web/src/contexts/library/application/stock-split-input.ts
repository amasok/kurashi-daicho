import {
  addStockSplit,
  type Asset,
  type CalendarDate,
  dateInJapan,
  heldLot,
  type HeldLot,
  isBeforeSplit,
  isCutBySplit,
  isDollar,
  isEmptied,
  isKnownFormat,
  isSplitCopy,
  type Lot,
  parseCalendarDate,
  type NewerProduct,
  type Product,
  replaceStockSplit,
  splitCount,
  splitRatio,
  splitResults,
  type StockSplit,
  type StockSplitInput,
  type StockSplitProblem,
  type Trade,
  type TradeSum,
} from '@torisetsu/domain/library';
import { quantityText, readQuantity, unitOf } from './asset-input.ts';
import { parseDecimal } from './price.ts';

// 株式分割と併合の入力 (docs/assets.md の「株式分割・併合」)。計算は domain の `stock-split-record.ts`

export interface StockSplitFields {
  readonly on: string;
  readonly from: string;
  readonly to: string;
  /** もう分割の後の数なので、当てない持ち分 */
  readonly excluded: readonly string[];
  /** 端数が出た持ち分の、証券会社の画面の数。触っていなければ、ない */
  readonly counts: Readonly<Record<string, string>>;
  readonly keepsDividends: boolean;
}

export const isMerger = ({ from, to }: Pick<StockSplit, 'from' | 'to'>): boolean => from > to;
/** 「株式分割」か「株式併合」。投資信託は、口数の分割 */
export const splitName = (
  asset: Pick<Asset, 'type'> | undefined,
  split: Pick<StockSplit, 'from' | 'to'>,
): string => `${asset?.type === 'fund' ? '口数の' : '株式'}${isMerger(split) ? '併合' : '分割'}`;
export const ratioText = ({ from, to }: Pick<StockSplit, 'from' | 'to'>): string =>
  `${from.toLocaleString('ja-JP')} → ${to.toLocaleString('ja-JP')}`;
/** 「1 株 → 5 株」 */
export function splitUnitText(asset: Asset | undefined, { from, to }: StockSplit): string {
  const unit = unitOf(asset) || '株';
  return `${from.toLocaleString('ja-JP')} ${unit} → ${to.toLocaleString('ja-JP')} ${unit}`;
}

/** 足すか直すまでに、変わっていないかを比べるもの。前の版のための写しは入れない */
export interface SeenStockSplits {
  readonly splits: readonly StockSplit[];
  readonly lots: readonly Lot[];
  readonly trades: readonly Trade[];
  readonly sums: readonly TradeSum[];
}
export const seenStockSplits = ({
  stockSplits = [],
  lots = [],
  trades = [],
  tradeSums = [],
}: Pick<Product, 'stockSplits' | 'lots' | 'trades' | 'tradeSums'>): SeenStockSplits => ({
  splits: stockSplits,
  lots,
  trades: trades.filter((trade) => !isSplitCopy(trade)),
  sums: tradeSums,
});

export function stockSplitFields(
  split: StockSplit | undefined,
  { asset, lots = [] }: Pick<Product, 'asset' | 'lots'>,
  today: CalendarDate,
): StockSplitFields {
  const counts = (split?.lots ?? []).flatMap(({ id, quantity }) =>
    quantity === undefined ? [] : [[id, countText(asset, quantity)] as const],
  );
  return {
    on: split?.on ?? today,
    from: split ? String(split.from) : '1',
    to: split ? String(split.to) : '',
    excluded: split?.done
      ? lots
          .filter(
            (lot) => isBeforeSplit(lot, split) && !split.lots?.some(({ id }) => id === lot.id),
          )
          .map(({ id }) => id)
      : [],
    counts: Object.fromEntries(counts),
    keepsDividends: split?.keepsDividends ?? false,
  };
}

/** 0 も出す */
const countText = (asset: Asset | undefined, quantity: number): string =>
  quantity === 0 ? '0' : quantityText(asset, quantity);

/** 小数の比率 (1 → 1.5) は、整数の比率にする */
const SCALE = 10_000;
function readRatio({ from, to }: StockSplitFields) {
  const [before, after] = [from, to].map((text) => {
    const entered = parseDecimal(text, 3);
    return entered === undefined ? undefined : Math.round(entered * SCALE);
  });
  return before && after ? splitRatio(before, after) : undefined;
}

export type StockSplitMistake = 'on' | 'to' | `count-${string}`;

/** @returns 決まりに合わなければ、直してもらう欄 */
export function toStockSplit(
  fields: StockSplitFields,
  { asset, lots = [] }: Pick<Product, 'asset' | 'lots'>,
  today: CalendarDate,
): StockSplitInput | StockSplitMistake {
  const on = parseCalendarDate(fields.on);
  if (!on) return 'on';
  const ratio = readRatio(fields);
  if (!ratio) return 'to';
  const { keepsDividends } = fields;
  if (on > today) return { on, ...ratio, keepsDividends };
  const chosen: { id: string; quantity?: number }[] = [];
  for (const lot of lots) {
    if (!isBeforeSplit(lot, { on }) || fields.excluded.includes(lot.id)) continue;
    const text = fields.counts[lot.id];
    if (text === undefined) {
      chosen.push({ id: lot.id });
      continue;
    }
    const quantity = parseDecimal(text) === 0 ? 0 : readQuantity(text, asset);
    if (quantity === undefined) return `count-${lot.id}`;
    chosen.push({ id: lot.id, quantity });
  }
  return { on, ...ratio, lots: chosen, keepsDividends };
}

export interface LotPreview {
  readonly lot: Lot;
  readonly isExcluded: boolean;
  readonly before: HeldLot;
  readonly after: HeldLot;
  /** 分割の直後に端数が出て、比率どおりなら切り捨てる数。出なければ undefined */
  readonly rounded: string | undefined;
}
export interface SplitPreview {
  readonly lots: readonly LotPreview[];
  readonly dividends: readonly {
    readonly id: string;
    readonly month: number;
    readonly before: number;
    readonly after: number;
  }[];
}

/**
 * 保存した後の、持ち分ごとの数と平均の買値。先の日付なら、いま入っている持ち分に、いま当てたとしたときのもの
 * @param id 直すもの。足すなら undefined
 */
export function previewStockSplit(
  product: Product | NewerProduct,
  input: StockSplitInput,
  id: string | undefined,
  today: CalendarDate,
): SplitPreview | StockSplitProblem | undefined {
  if (!isKnownFormat(product)) return undefined;
  const written = {
    today: input.on > today ? input.on : today,
    now: product.editedAt,
  };
  const save = (each: StockSplitInput) =>
    id === undefined
      ? addStockSplit(product, each, written)
      : replaceStockSplit(product, id, each, written);
  const changed = save(input);
  if (typeof changed === 'string') return changed;
  const split = changed.stockSplits?.find(({ on }) => on === input.on);
  if (!split) return undefined;
  const lots = (product.lots ?? []).flatMap((lot): LotPreview[] => {
    const before = heldLot(product, lot);
    if (!isBeforeSplit(lot, input) || isEmptied(before)) return [];
    const result = splitResults(changed, lot).find((each) => each.split.id === split.id);
    const held = result?.held;
    return [
      {
        ...{ lot, before, after: heldLot(changed, lot) },
        isExcluded: input.on <= today && !split.lots?.some((each) => each.id === lot.id),
        rounded:
          held !== undefined && isCutBySplit(held, split)
            ? countText(product.asset, splitCount(held, split))
            : undefined,
      },
    ];
  });
  const dividends = (split.dividends ?? []).flatMap((change) => {
    const found = product.dividends?.find((dividend) => dividend.id === change.id);
    return found ? [{ ...change, month: found.month }] : [];
  });
  return { lots, dividends };
}

/** 分割の日より前に確かめた、配当の予定があるか */
export const hasOldDividends = (
  { dividends = [] }: Pick<Product, 'dividends'>,
  on: CalendarDate | undefined,
): boolean => on !== undefined && dividends.some(({ checkedAt }) => dateInJapan(checkedAt) < on);

/** 分割を入れる日の、説明 */
export const splitDayHint = (asset: Asset | undefined): string =>
  asset?.type === 'stock-jp' || (asset?.type === 'etf' && !isDollar(asset))
    ? '会社のお知らせの「効力発生日」です。権利落ち日ではありません。先の日付でも入れておけます。'
    : '分割の後の値段で、取引が始まる日です。先の日付でも入れておけます。';
