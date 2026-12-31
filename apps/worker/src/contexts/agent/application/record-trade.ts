import type { AgentToken } from '@torisetsu/crypto';
import {
  addTrade,
  type CalendarDate,
  dateInJapan,
  heldLot,
  isDollar,
  keepsBalance,
  isGold,
  type Lot,
  type Product,
  shownQuantity,
} from '@torisetsu/domain/library';
import { type Currency, rateOn, type UsdRate } from '@torisetsu/domain/rates';
import { allRead } from './all-read.ts';
import {
  type AssetRefusal,
  assetProblemOr,
  currencyProblem,
  holdsAsset,
  inUnits,
  priceShown,
  shownLot,
} from './assets.ts';
import { newCareId } from './care.ts';
import { chooseLot } from './lot-choice.ts';
import { senOf } from './rates.ts';
import { type AssetsRefusal, refusesAssets } from './records.ts';
import { duplicatesSince, type RecordPlan, recordToNamed } from './named-target.ts';
import type { AgentSession, SealedProduct, ToolDependencies } from './ports.ts';
import type { ShowPrices } from './price-sheets.ts';
import { summaryOf } from './products.ts';
import { tradeOf } from './trades.ts';

/** 形と長さは、もう確かめてある。`id` か `name` の片方だけと、`price` か `priceUnknown` の片方だけがある */
export interface TradeToRecord {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly kind: 'buy' | 'sell';
  /** なければ、日本の今日 */
  readonly on?: string | undefined;
  readonly quantity: number;
  readonly price?: number | undefined;
  /** `price` の通貨 */
  readonly currency?: Currency | undefined;
  /** ドル建てだけ。その日の、1 ドルの円 */
  readonly usdRate?: number | undefined;
  readonly priceUnknown?: true | undefined;
  readonly lotId?: string | undefined;
  readonly holder?: string | undefined;
  readonly account?: string | undefined;
  readonly wrapper?: string | undefined;
  readonly weight?: number | undefined;
  /** 同じ日・数・値段でも、別の売買だと分かっている記録の ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
  readonly cursor?: string | undefined;
}

export type TradeRefusal =
  AssetRefusal | AssetsRefusal | 'no-asset' | 'disposed-asset' | 'weight-required';

type TradeAnswer = { readonly product: ReturnType<typeof summaryOf> } & (
  | {
      readonly status: 'ambiguous-lot' | 'missing-lot';
      readonly lots: readonly ReturnType<typeof shownLot>[];
    }
  | {
      /** `unpriced-duplicate` は、今回は分かる値段が、記録のほうにない */
      readonly status: 'duplicate' | 'unpriced-duplicate';
      readonly duplicates: readonly Duplicate[];
      readonly lot: ReturnType<typeof shownLot>;
    }
);
type TradePlan = RecordPlan<TradeRefusal, TradeAnswer, ReturnType<typeof recordedOf>>;

/** 株・投資信託・金の、買い増しか、一部を売ったことを 1 つ足す (docs/assets.md の「売買の記録」) */
export async function recordTrade(
  dependencies: ToolDependencies,
  session: AgentSession,
  token: AgentToken,
  input: TradeToRecord,
) {
  const closed = refusesAssets(session);
  if (closed) return { refusal: closed };
  const used = await ratesFor(dependencies, input);
  return recordToNamed(dependencies, session, token, input, {
    asked: [
      ...['record_trade', input.name, input.kind, input.on, input.quantity, input.price],
      ...[input.priceUnknown, input.lotId, input.holder, input.account, input.wrapper],
      ...[input.weight, [...(input.notDuplicateOf ?? [])].sort()],
      // 円なら、前の版が渡した cursor と同じ並びにする
      ...(input.currency === undefined ? [] : [input.currency, input.usdRate]),
    ],
    holds: holdsAsset,
    otherwise: 'no-asset',
    plan: (product, sealed, at, today, show): TradePlan =>
      planOf(product, sealed, input, at, today, used, show),
    shows: ['asset'],
  });
}

type Chosen = 'id' | 'name' | 'cursor' | 'lotId' | 'holder' | 'account' | 'wrapper';

interface UsedRates {
  /** 買ったか売った日の、1 ドルの銭 */
  readonly usdSen?: number | undefined;
  readonly now?: UsdRate | undefined;
}

/** ドル建ての値段なら、その日と、いまのレートを読む。1 行ずつ */
async function ratesFor(
  { rates, now }: ToolDependencies,
  { currency, on, price, usdRate }: TradeToRecord,
): Promise<UsedRates> {
  if (currency !== 'usd') return {};
  const today = dateInJapan(now());
  const day = (on ?? today) as CalendarDate;
  const [latest, then] = await rates.on([today, day]);
  const usdSen = usdRate === undefined ? then && rateOn([then], day)?.sen : senOf(usdRate);
  return { now: latest, usdSen: price === undefined ? undefined : usdSen };
}

function planOf(
  product: Product,
  sealed: SealedProduct,
  given: TradeToRecord,
  at: number,
  today: CalendarDate,
  { usdSen, now }: UsedRates,
  show: ShowPrices,
): TradePlan {
  if (keepsBalance(product.asset)) return { refusal: 'only-balance' };
  const input = inUnits(product, given);
  if (typeof input === 'string') return { refusal: input };
  // どれに足すかは、`recordToNamed` と `chooseLot` が使う。値段が分からないことは、`price` がないことで分かる
  const own: Omit<TradeToRecord, Chosen | 'priceUnknown'> = input;
  const { kind, on: givenOn, quantity, price, currency, usdRate, weight, ...others } = own;
  const { notDuplicateOf, ...rest } = others;
  allRead(rest);
  const wrong = currencyProblem(product, currency, (price ?? usdRate) !== undefined);
  if (wrong) return { refusal: wrong };
  // ドルのつもりの値段を、円として足さない
  if (usdRate !== undefined && !isDollar(product.asset)) return { refusal: 'wrong-currency-jpy' };
  const hasBars = isGold(product.asset);
  // 重さの違うバーを、同じ持ち分に足さないように、必ず確かめる
  if (hasBars && weight === undefined) return { refusal: 'weight-required' };
  if (!hasBars && weight !== undefined) return { refusal: 'invalid-asset' };
  const shown = { product: summaryOf(sealed, show(sealed.id, product), today, now) };
  const chosen = chooseLot(product, input);
  if (!('lot' in chosen)) return { answer: { ...chosen, ...shown } };
  const { lot } = chosen;

  const on = (givenOn ?? today) as CalendarDate;
  const since = duplicatesSince(givenOn, at);
  const known = new Set(notDuplicateOf);
  const duplicates = duplicatesOf(product, lot, input, since, on);
  const unsure = duplicates.filter(({ id }) => !known.has(id));
  if (unsure.length > 0) {
    // 同じ値段のものが 1 つでもあれば、送り直しとみるほうが確か
    const isSame = price === undefined || unsure.some((each) => each.price === price);
    const status = isSame ? 'duplicate' : 'unpriced-duplicate';
    return {
      answer: {
        status,
        duplicates: duplicates.map((each) => shownDuplicate(product, each)),
        lot: shownLot(product, heldLot(product, lot)),
        ...shown,
      },
    };
  }
  if (product.disposedOn !== undefined) return { refusal: 'disposed-asset' };
  const id = newCareId();
  const trade = { id, lotId: lot.id, on, kind, quantity, price, usdSen, weight };
  const after = assetProblemOr(addTrade(product, trade, product.editedAt));
  if (typeof after === 'string') return { refusal: after };
  return { after, done: (written) => recordedOf(written, lot.id, id, today, now, show) };
}

interface Duplicate {
  readonly id: string;
  /** まとめた古いものは、日付が残っていない */
  readonly on?: string | undefined;
  readonly quantity: number;
  readonly price?: number | undefined;
}

const shownDuplicate = (
  { asset }: Pick<Product, 'asset'>,
  { quantity, price, ...each }: Duplicate,
): Duplicate => ({
  ...each,
  ...{ quantity: shownQuantity(asset, quantity), price: priceShown(asset, price) },
});

/** 同じ日に、同じ数だけ、同じことをした記録。値段は、同じか、どちらかが分からないもの */
function duplicatesOf(
  { trades = [], tradeSums = [], tradeFolded = [] }: Product,
  { id: lotId }: Lot,
  { kind, quantity, price }: TradeToRecord,
  since: CalendarDate,
  on: CalendarDate,
): Duplicate[] {
  const isAlike = (each: Omit<Duplicate, 'on'>) =>
    each.quantity === quantity &&
    (price === undefined || each.price === undefined || each.price === price);
  const listed = trades.filter(
    (each) =>
      each.lotId === lotId &&
      each.kind === kind &&
      each.on >= since &&
      each.on <= on &&
      isAlike(each),
  );
  // いちばん古いものとして足すと、すぐに合計に入ることがある
  const sums = tradeSums.filter(
    (sum) => sum.lotId === lotId && sum.kind === kind && sum.from <= on && sum.to >= since,
  );
  const folded = tradeFolded.filter(
    (each) => sums.some(({ id }) => id === each.sum) && isAlike(each),
  );
  return [
    ...listed.map((each) => ({
      ...{ id: each.id, on: each.on },
      ...{ quantity: each.quantity, price: each.price },
    })),
    ...folded.map((each) => ({ id: each.id, quantity: each.quantity, price: each.price })),
  ];
}

function recordedOf(
  written: Pick<SealedProduct, 'id' | 'version'> & { readonly product: Product },
  lotId: string,
  tradeId: string,
  today: CalendarDate,
  now: UsdRate | undefined,
  show: ShowPrices,
) {
  const { product } = written;
  const { trade, lot } = tradeOf(product, lotId, tradeId);
  return {
    status: 'recorded',
    trade,
    lot: lot && shownLot(product, lot),
    product: summaryOf(written, show(written.id, product), today, now),
  } as const;
}
