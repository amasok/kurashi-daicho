import { withAssetConfirmed } from './agent-before.ts';
import { goneRounds, markItemChecked } from './agent-mark.ts';
import type { Currency } from '../currency/index.ts';
import {
  initialPer,
  isAtPar,
  isBarCount,
  isBarWeight,
  isBond,
  isCrypto,
  isGold,
  isHolding,
  isKnownAssetType,
  isStock,
  isUnitPrice,
  isUnsorted,
  keepsBalance,
  perOf,
  totalWeight,
  wrappersFor,
} from './asset.ts';
import { interestMonths, isBondRate } from './bond.ts';
import type { CalendarDate } from './calendar-date.ts';
import { coinPerOf, FINE_COIN_PER, hasUnits, isCheapCoin } from './coin.ts';
import { currencyOf, type ForeignType, formatOf, takesCurrency } from './currency.ts';
import { without } from './entries.ts';
import { isEqual } from './equal.ts';
import { isPrice } from './estimate.ts';
import { heldLot, isInside, tradeRows } from './holding.ts';
import { itemKey, quoteKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import {
  type Asset,
  type AssetProfile,
  type Bond,
  type Lot,
  MAX_ASSET_TEXT_LENGTH,
  MAX_LOTS,
  MAX_PROFILE_LENGTH,
  type Product,
  type Quote,
  type Split,
  type Trade,
} from './product.ts';
import { quotesWithin } from './quote-limit.ts';
import { fits, isRateInput, sized } from './record-input.ts';
import { shortHash } from './short-hash.ts';
import { SPLIT_ORIGIN, splitSourceOf, splitTradeId } from './split-source.ts';
import {
  isTraded,
  tradableFrom,
  type TradeLimit,
  tradeLimitOf,
  withoutTradesOf,
  withTrades,
} from './trade-record.ts';
import { takesStockSplits } from './stock-split.ts';

// 資産の、銘柄のこと・持ち分・値段を、足す・直す・消す (docs/assets.md)。知らない項目は残し、
// 前から入っている範囲を外れた値は、断らない

type InputOf<T, Required extends keyof T> = Pick<T, Required> & {
  readonly [Name in Exclude<keyof T, Required>]?: T[Name] | undefined;
};
export type BondInput = InputOf<Bond, 'rate' | 'months' | 'maturesOn'>;
/** 省いた項目と、空の文字列は、なくす。`bond`・`typeChosen`・`currency` は、省いたら前のものを残す。会社のことは `withProfile`、高配当の印と配当性向は `dividend-record.ts`、約定と決算日は `round-record.ts`、MMF の利回りと払った額は `mmf-record.ts`、優待を確かめた時刻は `benefit-record.ts`、次の決算発表日は `earnings.ts` で変える */
export type AssetInput = InputOf<
  Omit<
    Asset,
    | ('per' | 'profile' | 'highDividend' | 'payoutRatio' | 'dividendsCheckedAt')
    | ('settlesNextDay' | 'distribution' | 'bond' | 'rateCheckedAt' | 'currency')
    | ('benefitsCheckedAt' | 'earningsOn' | 'earningsCheckedAt')
    | ('yieldRate' | 'paid')
  >,
  'type'
> & {
  readonly bond?: BondInput | undefined;
  readonly currency?: Currency | undefined;
  /** 暗号資産だけ。1 枚の値段が安いコインの持ち方にするか (`coin.ts`)。省いたら前のまま。数か値段が入っていれば替えられない */
  readonly cheapCoin?: boolean | undefined;
};
export type SplitInput = InputOf<Split, 'on' | 'weight' | 'quantity'>;
/** `split` を省いたら、前のものを残す。分割をやめるのは `undoSplit`。積立と再投資は `setPlan` で変える */
export type LotInput = InputOf<Omit<Lot, 'split' | 'plans' | 'reinvests'>, 'id' | 'quantity'> & {
  readonly split?: SplitInput | undefined;
};

export type AssetProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、直すものがない */
  | 'changed'
  /** 持ち分の数の上限 */
  | 'too-many'
  /** 値段がいっぱいで、足しても、すぐに間引かれる古い日付 */
  | 'too-old'
  /** 記録の大きさの上限を超える */
  | 'too-large'
  /** 売買の記録があるので、金の 1 本の重さは替えられない */
  | 'traded-weight'
  /** 始まりの日が、売買の記録より後になる */
  | 'traded-before'
  | TradeLimit;

/** 株だけのもの */
const STOCK_FIELDS = ['benefitsCheckedAt', 'earningsOn', 'earningsCheckedAt'] as const;
/** 種類を替えると、当てはまらなくなるもの */
const TYPE_FIELDS = [
  'typeChosen',
  'per',
  'settlesNextDay',
  'distribution',
  'bond',
  'rateCheckedAt',
  ...STOCK_FIELDS,
] as const satisfies readonly (keyof Asset)[];
/** 債券と暗号資産では使わないもの */
const DIVIDEND_FIELDS = ['highDividend', 'payoutRatio', 'dividendsCheckedAt'] as const;
const ASSET_TEXTS = ['code', 'sector', 'region', 'purity'] as const;

/**
 * 種類を替えると、入っている数と値段の意味が変わるか。株の数は、金の本数にも、投資信託の口数にもならない。
 * 持ち分も値段も配当もなければ、自由に替えられる。株主優待があれば、株でない種類には替えられない。
 * 現金・預金と MMF は、残高で持ち、ほかの種類とまったく違う形なので、入れた後は、どちらの向きにも替えられない。
 * 暗号資産には、「ほか」で入れたものだけを、入っている数と値段のまま替えられる。配当は使わないので、あれば替えられない
 */
export const canChangeType = (
  {
    asset,
    lots = [],
    quotes = [],
    dividends = [],
    dividendLog = [],
    trades = [],
    tradeSums = [],
    benefits = [],
    stockSplits = [],
  }: Pick<Product, 'asset' | 'benefits' | 'stockSplits'> & Amounts,
  type: string,
): boolean =>
  !asset ||
  asset.type === type ||
  // ドルの数は、円だけの種類には残せない
  (!keepsBalance(asset) &&
    !keepsBalance({ type }) &&
    (asset.currency === undefined ||
      takesCurrency({ type }) ||
      !hasAmounts({ lots, quotes, dividends, dividendLog, trades, tradeSums })) &&
    (benefits.length === 0 || !isStock(asset) || isStock({ type })) &&
    // 替えると、分割を直すことも消すこともできなくなる
    (stockSplits.length === 0 || takesStockSplits({ type })) &&
    ([lots, trades, quotes, ...(isGold(asset) ? [] : [dividends, dividendLog])].every(
      (list) => list.length === 0,
    ) ||
      (isCrypto({ type }) &&
        asset.type === 'other' &&
        perOf(asset) === 1 &&
        [dividends, dividendLog].every((list) => list.length === 0)) ||
      (!isCrypto(asset) &&
        !isCrypto({ type }) &&
        !isGold(asset) &&
        !isGold({ type }) &&
        perOf(asset) === initialPer(type))));

type Amounts = Pick<
  Product,
  'lots' | 'quotes' | 'balances' | 'dividends' | 'dividendLog' | 'trades' | 'tradeSums'
>;

/** 通貨で意味の変わる数が、1 つでも入っているか */
const hasAmounts = ({
  lots = [],
  quotes = [],
  balances = [],
  dividends = [],
  dividendLog = [],
  trades = [],
  tradeSums = [],
}: Amounts): boolean =>
  lots.some(({ cost }) => cost !== undefined) ||
  [quotes, balances, dividends, dividendLog, trades, tradeSums].some((list) => list.length > 0);

/**
 * 通貨を替えられるか。買値・値段・残高・配当・売買が 1 つでもあれば、円の数をドルと読むことになるので、替えられない。
 * 数だけの持ち分は、替えても意味が変わらない
 */
export const canChangeCurrency = (
  product: Pick<Product, 'asset'> & Amounts,
  currency: Currency,
): boolean => currencyOf(product.asset) === currency || !hasAmounts(product);

/** 銘柄のことを入れるか替える */
export function withAsset(
  product: Product,
  input: AssetInput,
  now: number,
): Product | 'invalid' | 'too-large' {
  const { asset: before } = product;
  const { type } = input;
  const isKept = type === before?.type;
  if (!accepts(kindOf(product), 'asset') || !canChangeType(product, type)) return 'invalid';
  if (!isKept && !isKnownAssetType(type)) return 'invalid';
  const texts = ASSET_TEXTS.map((name) => [name, lineOf(input[name])] as const);
  if (texts.some(([name, text]) => !fits(text, MAX_ASSET_TEXT_LENGTH, before?.[name]))) {
    return 'invalid';
  }
  const holder = lineOf(input.holder);
  if (!fits(holder, MAX_ASSET_TEXT_LENGTH, before?.holder)) return 'invalid';
  // 残高で持つものは、だれのものかと、残高の通貨だけを持つ
  if (keepsBalance({ type }) ? texts.some(([, text]) => text !== '') : holder !== '')
    return 'invalid';
  const currency = takesCurrency(input)
    ? (input.currency ?? currencyOf(before))
    : (input.currency ?? 'jpy');
  if (!currency || (currency !== 'jpy' && !takesCurrency(input))) return 'invalid';
  if (!canChangeCurrency(product, currency)) return 'invalid';
  const per = isCrypto({ type }) ? coinPer(product, input.cheapCoin) : initialPer(type);
  if (per === undefined) return 'invalid';
  const bond = isBond({ type }) ? toBond(input.bond ?? before?.bond, before?.bond) : undefined;
  if (isBond({ type }) && !bond) return 'invalid';
  const asset = {
    ...without(before ?? {}, [
      ...ASSET_TEXTS,
      ...(['currency', 'holder'] as const),
      ...(isKept ? [] : TYPE_FIELDS),
      ...(isBond({ type }) ? [...DIVIDEND_FIELDS, 'rateCheckedAt' as const] : []),
      ...(isCrypto({ type }) ? DIVIDEND_FIELDS : []),
      // 払った額は、前の通貨の残高の分
      ...(currency === currencyOf(before) ? [] : ['paid' as const]),
    ]),
    type,
    // 新しく海外株にしたときは、ETF と分けた後の種類から選んでいる
    ...(type === 'stock-foreign' && (!isKept || input.typeChosen) && { typeChosen: true }),
    ...(currency !== 'jpy' && { currency }),
    ...(bond && { bond, ...rateChecked(bond, before, now) }),
    // 前の版は、暗号資産の `per` の初めの値を知らないので、1 でも残す
    ...((isCrypto({ type }) || (!isKept && per !== 1)) && { per }),
    ...Object.fromEntries(texts.filter(([, text]) => text !== '')),
    ...(holder && { holder }),
  };
  return sized(product, {
    ...markItemChecked(product, 'asset'),
    format: formatOf({ ...product, asset }),
    asset,
    editedAt: now,
  });
}

/** 暗号資産の、値段がいくつ分か。替えられないのに替えようとしていれば undefined */
function coinPer(product: Product, isCheap: boolean | undefined): number | undefined {
  const { asset } = product;
  const chosen = isCheap === undefined ? undefined : coinPerOf(isCheap);
  const isCoin = isCrypto(asset);
  // 「ほか」から替えて 4 桁までだったものも、数と値段をすべて消せば、細かい持ち方になる
  if (!hasUnits(product)) return chosen ?? coinPerOf(isCheapCoin(asset));
  const now = perOf(asset);
  return isCoin && chosen !== undefined && chosen !== now ? undefined : now;
}

/**
 * 「ほか」だったものを、暗号資産にする。数か値段があれば、いまの単位 (`per` が 1) のままにする。数を直すと、
 * 同時に足された売買や、前の版の画面が入れた数と、単位が混ざるため
 */
export const asCrypto = (asset: Asset, amounts: Parameters<typeof hasUnits>[0]): Asset => ({
  ...without(asset, [...TYPE_FIELDS, ...DIVIDEND_FIELDS]),
  type: 'crypto',
  per: hasUnits(amounts) ? perOf(asset) : FINE_COIN_PER,
});

/** 「ほか」で入れたものを、値段・持ち分・売買を残したまま、暗号資産にする。逆には戻せない */
export function sortCrypto(product: Product, now: number): Product | 'invalid' | 'too-large' {
  const { asset } = product;
  if (asset?.type !== 'other' || !canChangeType(product, 'crypto')) return 'invalid';
  return sized(product, { ...product, asset: asCrypto(asset, product), editedAt: now });
}

/**
 * 分ける前の「海外株・ETF」を、海外株か ETF にする。選び直せるのは 1 度だけで、その後は `withAsset` で替える。
 * 種類のほかは見ていないので、エージェントが書いた銘柄のことを、確かめたことにはしない
 */
export function sortForeign(
  product: Product,
  type: ForeignType,
  now: number,
): Product | 'invalid' | 'too-large' {
  const { asset } = product;
  if (!asset || !isUnsorted(asset) || !canChangeType(product, type)) return 'invalid';
  const marked = withAssetConfirmed(product, (each) =>
    isUnsorted(each) ? withForeignType(each, type) : each,
  );
  return sized(product, { ...marked, asset: withForeignType(asset, type), editedAt: now });
}

export const withForeignType = (asset: Asset, type: ForeignType): Asset => ({
  ...without(asset, ['typeChosen', ...(isStock({ type }) ? [] : STOCK_FIELDS)]),
  type,
  ...(type === 'stock-foreign' && { typeChosen: true }),
});

/** @returns 決まりに合わなければ undefined。直していなければ、範囲を外れた値も残す */
function toBond(input: BondInput | undefined, found: Bond | undefined): Bond | undefined {
  if (!input || input === found) return found;
  const { rate, maturesOn, retail, floating, notice } = input;
  const months = isEqual(input.months, found?.months) ? input.months : interestMonths(input);
  if (!isBondRate(rate) && rate !== found?.rate) return undefined;
  // 利子のない債券は、利率を 0 にする
  if (months.length === 0 && rate > 0 && !(found?.months.length === 0 && rate === found.rate)) {
    return undefined;
  }
  return {
    ...without(found ?? {}, ['retail', 'floating', 'notice']),
    ...{ rate, months, maturesOn },
    ...(retail && { retail }),
    ...(floating && { floating }),
    ...(notice && { notice }),
  };
}

/** 変動金利だけに付ける。利率を替えていなければ、前に確かめた時刻のまま */
const rateChecked = (
  { rate, floating }: Bond,
  before: Asset | undefined,
  now: number,
): Pick<Asset, 'rateCheckedAt'> =>
  floating ? { rateCheckedAt: (rate === before?.bond?.rate && before.rateCheckedAt) || now } : {};

/** 変動金利の利率を確かめた。同じ利率でも、確かめた時刻は進む */
export function withRate(
  product: Product,
  rate: number,
  now: number,
): Product | 'invalid' | 'too-large' {
  const { asset } = product;
  if (!accepts(kindOf(product), 'asset') || !isBond(asset) || !asset?.bond?.floating) {
    return 'invalid';
  }
  const { bond } = asset;
  if (!isBondRate(rate)) return 'invalid';
  // 利子の入る月がなければ、利率だけを付けない
  if (rate > 0 && rate !== bond.rate && bond.months.length === 0) return 'invalid';
  return sized(product, {
    ...markItemChecked(product, 'asset'),
    asset: { ...asset, bond: { ...bond, rate }, rateCheckedAt: now },
    editedAt: now,
  });
}

/** 会社のことを替える。空にすると、なくす */
export function withProfile(
  product: Product,
  { text: given, on }: AssetProfile,
  now: number,
): Product | 'invalid' | 'too-large' {
  const { asset } = product;
  const text = given.trim();
  if (!asset || keepsBalance(asset) || !fits(text, MAX_PROFILE_LENGTH, asset.profile?.text))
    return 'invalid';
  return sized(product, {
    ...markItemChecked(product, 'asset'),
    asset: {
      ...without(asset, ['profile']),
      ...(text !== '' && { profile: { ...asset.profile, text, on } }),
    },
    editedAt: now,
  });
}

export function addLot(product: Product, input: LotInput, now: number): Product | AssetProblem {
  const { asset, lots = [] } = product;
  if (!accepts(kindOf(product), 'asset') || keepsBalance(asset)) return 'invalid';
  if (lots.some(({ id }) => id === input.id)) return 'changed';
  if (lots.length >= MAX_LOTS) return 'too-many';
  const lot = toLot(product, input, undefined);
  return lot ? sized(product, withLots(product, [...lots, lot], now)) : 'invalid';
}

export function replaceLot(product: Product, input: LotInput, now: number): Product | AssetProblem {
  const { lots = [] } = product;
  const found = lots.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const lot = toLot(product, input, found);
  if (!lot) return 'invalid';
  const replaced = { ...without(found, LOT_FIELDS), ...lot };
  if (isTraded(product, found.id)) {
    if (lot.weight !== found.weight) return 'traded-weight';
    const start = tradableFrom(replaced);
    if (
      start !== undefined &&
      start !== tradableFrom(found) &&
      hasTradeBefore(product, found.id, start)
    ) {
      return 'traded-before';
    }
  }
  const after = withLots(
    markLot(product, found.id),
    lots.map((each) => (each === found ? replaced : each)),
    now,
  );
  return tradeLimitOf(product, after, found.id) ?? sized(product, after);
}

const hasTradeBefore = (
  { trades = [], tradeSums = [] }: Product,
  lotId: string,
  start: CalendarDate,
): boolean =>
  trades.some((trade) => trade.lotId === lotId && trade.on < start) ||
  tradeSums.some((sum) => sum.lotId === lotId && sum.from < start);

/** 売買の記録と、積立の進み具合も、一緒に消す */
export function removeLot(product: Product, id: string, now: number): Product {
  const rounds = (product.rounds ?? []).filter((each) => each.id !== id);
  const lots = (product.lots ?? []).filter((lot) => lot.id !== id);
  const marked = goneRounds(product, { lots }).reduce(markItemChecked, markLot(product, id));
  return withLots(
    { ...without(withoutTradesOf(marked, id), ['rounds']), ...(rounds.length > 0 && { rounds }) },
    lots,
    now,
  );
}

/** 精錬分割の入力 */
export interface SplitPlan extends Pick<SplitInput, 'on' | 'shop' | 'fee'> {
  /** 分割するバーの持ち分 */
  readonly id: string;
  /** 分割する本数 */
  readonly count: number;
  /** 受け取った 1 本の重さ (g) と、本数 */
  readonly weight: number;
  readonly into: number;
}

/**
 * 一部を分割してできる持ち分の ID。乱数にせず、元の持ち分と、分割する前の本数で決める。2 台で同じ分割を
 * 入れたときに、別々の持ち分として両方が残り、金が増えるのを防ぐ。中身が違えば、重なりとして選んでもらう
 */
function splitIdOf(
  { lots = [], trades = [] }: Pick<Product, 'lots' | 'trades'>,
  id: string,
  quantity: number,
): string {
  for (let turn = 0; ; turn += 1) {
    const found = shortHash(`${id} ${String(quantity)} ${String(turn)}`);
    // 受け取った持ち分だけを消していると、出した分の売買が残っている
    if (!lots.some((lot) => lot.id === found) && !splitSourceOf({ trades }, found)) return found;
  }
}

/**
 * 精錬分割。買った日・買値・店は、分割する前のものを引き継ぐ。一部の本数だけなら、元の本数を減らして、
 * 分割した分を新しい持ち分にする。全部なら、同じ持ち分のまま替える。元を消して足すと、ほかの端末で元を
 * 直していたときに、分割の前と後の両方が残るため。
 *
 * 売買のある持ち分は、売買の履歴を残し、ほかの端末で足した売買の数え方も変えないように、全部でも元を残す。
 * 分割した分を、元から出したことを売買に足して、いつも新しい持ち分にする
 */
export function splitLot(
  product: Product,
  { id, count, weight, into, ...rest }: SplitPlan,
  now: number,
): Product | AssetProblem {
  const { lots = [] } = product;
  const found = lots.find((lot) => lot.id === id);
  if (!found || found.split) return 'changed';
  if (!isGold(product.asset) || !isBarWeight(found.weight)) return 'invalid';
  const held = heldLot(product, found).quantity;
  if (held === undefined || !isBarCount(count) || count > held) return 'invalid';
  if (isTraded(product, id))
    return splitTraded(product, found, { count, weight, into, ...rest }, now);
  const isWhole = count === held;
  if (!isWhole && lots.length >= MAX_LOTS) return 'too-many';
  const split = toSplit(
    { ...rest, weight: found.weight, quantity: count, into },
    { weight, quantity: into },
    undefined,
  );
  if (!split) return 'invalid';
  const received = {
    ...found,
    id: isWhole ? id : splitIdOf(product, id, held),
    weight,
    quantity: into,
    split,
  };
  const next = lots.flatMap((lot) => {
    if (lot !== found) return [lot];
    return isWhole ? [received] : [{ ...lot, quantity: lot.quantity - count }, received];
  });
  // 取り消してから同じように分けると、同じ ID になる。その前の、確かめていない印を残さない
  return sized(product, withLots(markLot(markLot(product, id), received.id), next, now));
}

/** その日か、後の日付で、実際の数に合わせてあるか。`@param since` なければ、いつでも */
const isAdjusted = ({ trades = [] }: Product, lotId: string, since?: CalendarDate): boolean =>
  trades.some(
    (trade) =>
      trade.lotId === lotId &&
      trade.kind === 'adjust' &&
      (since === undefined || trade.on >= since),
  );

/** 売買のある持ち分の精錬分割。平均の買値は割り切れないことがあるので、取得額を `paid` に残す */
function splitTraded(
  product: Product,
  found: Lot,
  { on, count, weight, into, ...rest }: Omit<SplitPlan, 'id'>,
  now: number,
): Product | AssetProblem {
  const { lots = [], trades = [], tradeSums = [] } = product;
  const { id, boughtOn, weight: before = 0 } = found;
  if (lots.length >= MAX_LOTS) return 'too-many';
  if (boughtOn !== undefined && on < boughtOn) return 'before-start';
  const isBetween = tradeSums.some((sum) => sum.lotId === id && isInside(sum, on, 'sell'));
  if (isBetween) return 'in-folded';
  if (isAdjusted(product, id, on)) return 'adjusted-later';
  const split = toSplit(
    { ...rest, on, weight: before, quantity: count, into },
    { weight, quantity: into },
    undefined,
  );
  if (!split) return 'invalid';
  const receivedId = splitIdOf(product, id, heldLot(product, found).quantity ?? 0);
  const trade: Trade = {
    ...{ id: splitTradeId(receivedId), lotId: id, on, kind: 'sell', quantity: count },
    ...{ weight: before, from: SPLIT_ORIGIN },
  };
  const taken = withTrades(product, [...trades, trade], now);
  const limit = tradeLimitOf(product, taken, id);
  if (limit) return limit;
  const row = tradeRows(taken, found).find(
    ({ item }) => 'trade' in item && item.trade.id === trade.id,
  );
  const received: Lot = {
    ...without(found, ['cost']),
    ...{ id: receivedId, weight, quantity: into },
    ...(row?.average !== undefined && { cost: row.average }),
    split: { ...split, ...(row?.cost !== undefined && { paid: row.cost }) },
  };
  const next = lots.flatMap((lot) => (lot === found ? [lot, received] : [lot]));
  return sized(product, withLots(markLot(markLot(taken, id), receivedId), next, now));
}

/**
 * 入れ間違えた精錬分割を取り消し、分割する前のバーに戻す。分割しなかった残りがそのままあれば、
 * 本数をそちらに足す
 */
export function undoSplit(product: Product, id: string, now: number): Product | AssetProblem {
  const { lots = [] } = product;
  const found = lots.find((lot) => lot.id === id);
  if (!found?.split) return 'changed';
  const source = splitSourceOf(product, id);
  if (source && lots.some((lot) => lot.id === source.lotId)) {
    if (isAdjusted(product, source.lotId, source.on)) return 'adjusted-later';
    const trades = (product.trades ?? []).filter((trade) => trade !== source);
    const checked = markItemChecked(product, itemKey('trade', source.id));
    const after = removeLot(withTrades(checked, trades, now), id, now);
    return tradeLimitOf(product, after, source.lotId) ?? sized(product, after);
  }
  const restored = beforeSplit(found, found.split);
  const { quantity } = restored;
  const rest = lots.find((lot) => lot !== found && isSameBar(lot, restored));
  // 残りの数を後から合わせていると、始まりの本数に足しても、いまの数には戻らない
  if (rest && isAdjusted(product, rest.id)) return 'adjusted-later';
  const next = rest
    ? lots.flatMap((lot) =>
        lot === found ? [] : [lot === rest ? { ...lot, quantity: lot.quantity + quantity } : lot],
      )
    : lots.map((lot) => (lot === found ? restored : lot));
  // 分割した後に売った記録は、分けたバーの本数なので、戻したバーには当てはまらない
  const cleared = withoutTradesOf(markLot(product, id), id);
  return sized(product, withLots(rest ? markLot(cleared, rest.id) : cleared, next, now));
}

const beforeSplit = (lot: Lot, { weight, quantity }: Split): Lot => ({
  ...without(lot, ['split']),
  weight,
  quantity,
});

/**
 * なくなった持ち分が、分割の取り消しで、元の持ち分か、残りの本数に戻されたものか
 * @param lot `before` にあった持ち分
 */
export function isUndone(
  lot: Lot,
  before: Pick<Product, 'lots' | 'trades'>,
  after: Pick<Product, 'lots' | 'trades'>,
): boolean {
  if (!lot.split) return false;
  const source = splitSourceOf(before, lot.id);
  if (source) {
    const isLeft = (after.lots ?? []).some(({ id }) => id === source.lotId);
    return isLeft && !splitSourceOf(after, lot.id);
  }
  const restored = beforeSplit(lot, lot.split);
  return (after.lots ?? []).some((rest) => {
    const found = before.lots?.find(({ id }) => id === rest.id);
    return found && isSameBar(rest, restored) && rest.quantity > found.quantity;
  });
}

/** 本数のほかは、すべて同じか */
const isSameBar = (a: Lot, b: Lot): boolean =>
  isEqual(without(a, ['id', 'quantity']), without(b, ['id', 'quantity']));

/**
 * 値段を入れる。同じ日のものがあれば、置き換える
 * @param before 日付を直すときの、前の日付。その日のものは外す
 */
export function setQuote(
  product: Product,
  quote: Quote,
  now: number,
  before?: CalendarDate,
): Product | AssetProblem {
  const { quotes = [] } = product;
  if (!accepts(kindOf(product), 'asset') || isAtPar(product.asset)) return 'invalid';
  if (keepsBalance(product.asset)) return 'invalid';
  const source = quotes.find(({ on }) => on === (before ?? quote.on));
  if (before !== undefined && !source) return 'changed';
  if (!isUnitPrice(quote.price) && quote.price !== source?.price) return 'invalid';
  const replaced = { ...source, ...quote };
  const others = quotes.filter(({ on }) => on !== quote.on && on !== before);
  const kept = quotesWithin([...others, replaced], product);
  if (!kept.includes(replaced)) return 'too-old';
  const marked = quotes
    .filter((each) => !kept.includes(each))
    .reduce((each, gone) => markItemChecked(each, quoteKey(gone)), product);
  return sized(product, withQuotes(marked, kept, now));
}

export const removeQuote = (product: Product, on: CalendarDate, now: number): Product =>
  withQuotes(
    markItemChecked(product, quoteKey({ on })),
    (product.quotes ?? []).filter((quote) => quote.on !== on),
    now,
  );

const lineOf = (text: string | undefined): string => oneLine(text ?? '').trim();

const LOT_TEXTS = ['holder', 'account', 'shop'] as const;
const LOT_FIELDS = [
  ...LOT_TEXTS,
  ...(['wrapper', 'weight', 'cost', 'usdSen', 'boughtOn', 'split'] as const),
];

/** @returns 決まりに合わなければ undefined */
function toLot(product: Product, input: LotInput, found: Lot | undefined): Lot | undefined {
  const { id, quantity, wrapper, weight, cost, usdSen, boughtOn } = input;
  const hasBars = isGold(product.asset);
  const isKept = (name: 'quantity' | 'wrapper' | 'weight' | 'cost') =>
    found !== undefined && input[name] === found[name];
  const texts = LOT_TEXTS.map((name) => [name, lineOf(input[name])] as const);
  if (
    !((hasBars ? isBarCount(quantity) : isHolding(quantity)) || isKept('quantity')) ||
    !((hasBars ? isBarWeight(weight) : weight === undefined) || isKept('weight')) ||
    !(cost === undefined || isUnitPrice(cost) || isKept('cost')) ||
    !isRateInput(product, usdSen, found?.usdSen) ||
    !(
      wrapper === undefined ||
      wrappersFor(product.asset).some((known) => known === wrapper) ||
      isKept('wrapper')
    ) ||
    texts.some(([name, text]) => !fits(text, MAX_ASSET_TEXT_LENGTH, found?.[name]))
  ) {
    return undefined;
  }
  const { split } = found ?? {};
  // 取得額を決める値を直したら、残しておいた額は使わない
  const isPaid =
    isKept('cost') &&
    (!input.split ||
      (input.split.weight === split?.weight && input.split.quantity === split.quantity));
  const before = split && !isPaid ? without(split, ['paid']) : split;
  const isMoved = input.split !== undefined || !isKept('quantity') || !isKept('weight');
  const entered = input.split ?? before;
  const next =
    before && entered && isMoved
      ? // 受け取った本数を残していなければ、直す前の本数がそれに当たる
        toSplit({ ...entered, into: entered.into ?? found?.quantity }, { weight, quantity }, before)
      : before;
  // 分割していないものを、分割したことにするのは `splitLot`
  if ((before && !next) || (input.split && !before)) return undefined;
  return {
    ...{ id, quantity },
    ...Object.fromEntries(texts.filter(([, text]) => text !== '')),
    ...(wrapper !== undefined && { wrapper }),
    ...(weight !== undefined && { weight }),
    ...(cost !== undefined && { cost }),
    // 買値が分からなければ、レートだけを残さない
    ...(cost !== undefined && usdSen !== undefined && { usdSen }),
    ...(boughtOn !== undefined && { boughtOn }),
    ...(next && { split: next }),
  };
}

/**
 * @param after いまの 1 本の重さと、本数
 * @returns 決まりに合わなければ undefined。分けた後が、前より重いものも断る
 */
function toSplit(
  { on, shop: given, fee, weight, quantity, into }: SplitInput,
  after: { readonly weight: number | undefined; readonly quantity: number },
  found: Split | undefined,
): Split | undefined {
  const shop = lineOf(given);
  const received = into ?? after.quantity;
  if (
    !isBarWeight(weight) ||
    !isBarCount(quantity) ||
    !isBarCount(received) ||
    !isBarWeight(after.weight) ||
    after.quantity > received ||
    totalWeight(after.weight, received) > totalWeight(weight, quantity) ||
    !(fee === undefined || isPrice(fee) || fee === found?.fee) ||
    !fits(shop, MAX_ASSET_TEXT_LENGTH, found?.shop)
  ) {
    return undefined;
  }
  return {
    ...without(found ?? {}, ['shop', 'fee']),
    ...{ on, weight, quantity, into: received },
    ...(shop && { shop }),
    ...(fee !== undefined && { fee }),
  };
}

const markLot = (product: Product, id: string): Product =>
  markItemChecked(product, itemKey('lot', id));

/** 1 つもなくなったら、項目ごと外す */
const withLots = (product: Product, lots: readonly Lot[], editedAt: number): Product => ({
  ...without(product, ['lots']),
  ...(lots.length > 0 && { lots }),
  editedAt,
});

const withQuotes = (product: Product, quotes: readonly Quote[], editedAt: number): Product => ({
  ...without(product, ['quotes']),
  ...(quotes.length > 0 && { quotes }),
  editedAt,
});
