import type { AgentToken } from '@torisetsu/crypto';
import {
  addStockSplit,
  type CalendarDate,
  heldLot,
  isBeforeSplit,
  isCutBySplit,
  isEmptied,
  needsBenefitCheck,
  type Product,
  replaceStockSplit,
  splitPriceDay,
  splitRatio,
  splitResults,
  type StockSplit,
  type StockSplitInput,
  takesStockSplits,
  withDueSplits,
} from '@torisetsu/domain/library';
import { allRead } from './all-read.ts';
import {
  type AssetRefusal,
  holdsAsset,
  inUnits,
  priceShown,
  shownLot,
  shownSplit,
  splitProblemOr,
} from './assets.ts';
import { type RecordPlan, recordToNamed } from './named-target.ts';
import type { AgentSession, SealedProduct, ToolDependencies } from './ports.ts';
import type { ShowPrices } from './price-sheets.ts';
import { summaryOf } from './products.ts';
import { type AssetsRefusal, refusesAssets } from './records.ts';

// 株式分割と併合を、銘柄の全部の持ち分に入れる道具 (docs/assets.md の「株式分割・併合」)

/** 形と長さは、もう確かめてある。`id` か `name` の、どちらか片方だけがある */
export interface SplitToRecord {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  /** 効力が出る日。先の日付でもよい */
  readonly on: string;
  readonly from: number;
  readonly to: number;
  /** 分割した直後の、証券会社の画面の数 */
  readonly counts?: readonly { readonly lotId: string; readonly quantity: number }[] | undefined;
  /** 数が、もう分割の後のもの */
  readonly excludeLotIds?: readonly string[] | undefined;
  readonly keepsDividends?: boolean | undefined;
  /** 日付と比率と、直した後の数を、人に確かめてある */
  readonly checked?: boolean | undefined;
  readonly cursor?: string | undefined;
}

export type SplitRefusal =
  | AssetsRefusal
  | AssetRefusal
  | 'not-splittable'
  | 'disposed-asset'
  /** 予定には、持ち分ごとのことを入れられない */
  | 'split-lots-later';

/** 1 度に返す持ち分の数 */
const SHOWN_LOTS = 40;

type SplitPreview = ReturnType<typeof previewOf>;
type SplitAnswer = { readonly product: ReturnType<typeof summaryOf> } & (
  | ({ readonly status: 'unchecked' } & SplitPreview)
  | { readonly status: 'unchanged'; readonly split: ReturnType<typeof shownSplit> }
);
type SplitPlan = RecordPlan<SplitRefusal, SplitAnswer, ReturnType<typeof recordedOf>>;

export async function recordStockSplit(
  dependencies: ToolDependencies,
  session: AgentSession,
  token: AgentToken,
  input: SplitToRecord,
) {
  const closed = refusesAssets(session);
  if (closed) return { refusal: closed };
  const { id, name, cursor } = input;
  // `on` は先の日付でもよいので、渡さない
  return recordToNamed(
    dependencies,
    session,
    token,
    { id, name, cursor },
    {
      asked: [
        ...['record_stock_split', name, input.on, input.from, input.to, input.keepsDividends],
        ...[input.counts?.map(({ lotId, quantity }) => [lotId, quantity]), input.excludeLotIds],
      ],
      holds: holdsAsset,
      otherwise: 'not-splittable',
      plan: (product, sealed, _at, today, show): SplitPlan =>
        planOf(product, sealed, input, today, show),
      shows: ['asset'],
    },
  );
}

function planOf(
  product: Product,
  sealed: SealedProduct,
  given: Omit<SplitToRecord, 'id' | 'name' | 'cursor'>,
  today: CalendarDate,
  show: ShowPrices,
): SplitPlan {
  const { on: givenOn, from, to, counts = [], excludeLotIds = [], ...others } = given;
  const { keepsDividends, checked, ...rest } = others;
  allRead(rest);
  if (!takesStockSplits(product.asset)) return { refusal: 'not-splittable' };
  if (product.disposedOn !== undefined) return { refusal: 'disposed-asset' };
  const ratio = splitRatio(from, to);
  if (!ratio) return { refusal: 'invalid-split' };
  const on = givenOn as CalendarDate;
  const isPlain = counts.length + excludeLotIds.length === 0;
  const isPlanned = splitPriceDay(product, { on }) > today;
  if (isPlanned && !isPlain) return { refusal: 'split-lots-later' };
  const shown = show(sealed.id, product);
  const summary = { product: summaryOf(sealed, shown, today) };

  const input = splitInput(
    product,
    { ...ratio, on, keepsDividends },
    { counts, excludeLotIds },
    today,
  );
  if (typeof input === 'string') return { refusal: input };
  const written = { today, now: product.editedAt, shown };
  const found = product.stockSplits?.find((split) => split.on === on);
  if (found) {
    const isSameRatio = found.from === ratio.from && found.to === ratio.to;
    // 送り直しなら、端数を入れたものも、もうその通りになっている
    const isSame =
      isSameRatio &&
      ((isPlain && keepsDividends === undefined) ||
        replaceStockSplit(product, found.id, input, written) === product);
    return isSame
      ? { answer: { status: 'unchanged', split: shownSplit(found), ...summary } }
      : { refusal: 'split-exists' };
  }
  const after = splitProblemOr(addStockSplit(product, input, written));
  if (typeof after === 'string') return { refusal: after };
  if (!checked) {
    // 先の日付なら、いまの持ち分に当てたとしたときのもの
    const start = isPlanned ? withDueSplits(product, on) : product;
    const tried = isPlanned
      ? splitProblemOr(addStockSplit(start, input, { ...written, today: on }))
      : after;
    if (typeof tried === 'string') return { refusal: tried };
    return {
      answer: { status: 'unchecked', ...previewOf(start, tried, on, isPlanned), ...summary },
    };
  }
  return { after, done: (each) => recordedOf(each, product, on, today, show) };
}

function splitInput(
  product: Product,
  split: Omit<StockSplitInput, 'lots'>,
  { counts = [], excludeLotIds = [] }: Pick<SplitToRecord, 'counts' | 'excludeLotIds'>,
  today: CalendarDate,
): StockSplitInput | SplitRefusal {
  if (splitPriceDay(product, split) > today) return split;
  const lots = (product.lots ?? []).filter((lot) => isBeforeSplit(product, lot, split));
  const named = [...counts.map(({ lotId }) => lotId), ...excludeLotIds];
  if (named.some((id) => !lots.some((lot) => lot.id === id))) return 'unknown-split-lot';
  const quantities = new Map<string, number>();
  for (const { lotId, quantity, ...rest } of counts) {
    allRead(rest);
    // 0 株になることもある。0 は、記録の単位にできない
    const entered = quantity === 0 ? { quantity } : inUnits(product, { quantity });
    if (typeof entered === 'string') return entered;
    quantities.set(lotId, entered.quantity);
  }
  return {
    ...split,
    lots: lots
      .filter(({ id }) => !excludeLotIds.includes(id))
      .map(({ id }) => {
        const quantity = quantities.get(id);
        return quantity === undefined ? { id } : { id, quantity };
      }),
  };
}

const findSplit = ({ stockSplits = [] }: Product, on: CalendarDate): StockSplit | undefined =>
  stockSplits.find((split) => split.on === on);

/** 持ち分ごとの、直す前と後の、いまの数と平均の買値 */
function changesOf(before: Product, after: Product, on: CalendarDate) {
  const split = findSplit(after, on);
  if (!split) return { lots: [] };
  const numbersOf = (product: Product, id: string) => {
    const lot = product.lots?.find((each) => each.id === id);
    if (!lot) return undefined;
    const { quantity, cost } = shownLot(product, heldLot(product, lot));
    return { quantity, cost };
  };
  const lots = (before.lots ?? [])
    .filter((lot) => isBeforeSplit(before, lot, split) && !isEmptied(heldLot(before, lot)))
    .slice(0, SHOWN_LOTS)
    .map((lot) => {
      const { id, holder, account, wrapper } = lot;
      const isExcluded = split.done && !split.lots?.some((each) => each.id === id);
      const held = splitResults(after, lot).find((each) => each.split.id === split.id)?.held;
      return {
        ...{ id, holder, account, wrapper, before: numbersOf(before, id) },
        after: numbersOf(after, id),
        ...(isExcluded && { excluded: true }),
        // 比率どおりなら切り捨てる
        ...(held !== undefined && isCutBySplit(held, split) && { hasFraction: true }),
      };
    });
  const dividends = (split.dividends ?? []).map(({ id, before: old, after: next }) => ({
    month: before.dividends?.find((dividend) => dividend.id === id)?.month,
    before: priceShown(before.asset, old),
    after: priceShown(before.asset, next),
  }));
  return { lots, ...(dividends.length > 0 && { dividends }) };
}

/** 書かずに、直す前と後を返す */
function previewOf(before: Product, after: Product, on: CalendarDate, isPlanned: boolean) {
  const { from, to } = findSplit(after, on) ?? {};
  return {
    split: { on, from, to, ...(isPlanned && { planned: true }) },
    ...changesOf(before, after, on),
  };
}

function recordedOf(
  written: Pick<SealedProduct, 'id' | 'version'> & { readonly product: Product },
  before: Product,
  on: CalendarDate,
  today: CalendarDate,
  show: ShowPrices,
) {
  const { product } = written;
  const split = findSplit(product, on);
  return {
    status: split?.done ? 'recorded' : 'planned',
    split: split && shownSplit(split),
    ...(split?.done && changesOf(before, product, on)),
    ...(needsBenefitCheck(product) && { benefitsToCheck: true }),
    product: summaryOf(written, show(written.id, product), today),
  } as const;
}
