import {
  type Asset,
  assetTypeName,
  type AssetInput,
  type Bond,
  type BondInput,
  bondOf,
  type CalendarDate,
  canChangeCurrency,
  coinPerOf,
  currencyOf,
  type HeldLot,
  heldLots,
  isBarCount,
  INITIAL_MATURITY_NOTICE,
  isBarWeight,
  isBond,
  isBondRate,
  isCheapCoin,
  isCrypto,
  isDollar,
  isGold,
  isMmf,
  isPaidYen,
  isUnsorted,
  isYieldRate,
  keepsBalance,
  kindOf,
  type Lot,
  type LotInput,
  MAX_ASSET_TEXT_LENGTH,
  type MmfInput,
  namesOf,
  parseCalendarDate,
  perOf,
  priceDecimals,
  type Product,
  quantityDecimals,
  type Quote,
  shownPrice,
  shownQuantity,
  type Split,
  type SplitInput,
  type SplitPlan,
  splitSourceOf,
  storedPrice,
  storedQuantity,
  takesCurrency,
  totalWeight,
  wrappersFor,
} from '@torisetsu/domain/library';
import type { Currency, UsdRate } from '@torisetsu/domain/rates';
import {
  parseDecimal,
  parseMoney,
  parsePrice,
  parseRate,
  parseUsdRate,
  rateText,
  usdRateText,
} from './price.ts';
import { type RateEntry, rateTextOf, shownRate } from './rate-input.ts';
import { isDeleted, type ProductEntry } from './state.ts';

// 資産の、銘柄のこと・持ち分・精錬分割・値段の入力 (docs/assets.md)。どれも文字列のまま持つ

export type AssetFields = Readonly<
  Record<'type' | 'code' | 'sector' | 'region' | 'purity' | 'holder', string>
> &
  BondFields & {
    /** `type` が海外株で、ETF と分ける前のまま、選び直していない */
    readonly isUnsorted: boolean;
    /** 選べない種類でも、選び直したときのために持っておく。使うかどうかは `type` で決める */
    readonly currency: Currency;
    /** 暗号資産だけ。1 枚の値段が安いので、値段を細かく、枚数を大きく入れられるようにする */
    readonly cheapCoin: boolean;
  } & MmfFields;
/** MMF のこと */
export interface MmfFields {
  /** 年の利回り (%) */
  readonly yieldRate: string;
  /** 円で払った額 */
  readonly paidYen: string;
  /** 額はそのままで、いまの残高の分とする */
  readonly rebindsPaid: boolean;
}
/** 債券のこと */
export interface BondFields {
  readonly issue: 'retail' | 'other';
  readonly rateKind: 'fixed' | 'floating';
  /** 年の利率 (%) */
  readonly rate: string;
  /** 利子の入る月 */
  readonly months: readonly number[];
  readonly maturesOn: string;
  /** 満期の何日前に知らせるか */
  readonly notice: readonly number[];
}
export type LotFields = Readonly<
  Record<
    'holder' | 'account' | 'wrapper' | 'quantity' | 'weight' | 'cost' | 'boughtOn' | 'shop',
    string
  >
> & {
  /** 買った日の、1 ドルの円。ドル建てだけ */
  readonly usdRate: RateEntry;
};
/** 精錬分割したものを直すとき。`weight` と `quantity` は、分割する前 */
export type SplitFields = Readonly<
  Record<'on' | 'shop' | 'fee' | 'weight' | 'quantity' | 'into', string>
>;
/** 精錬分割を足すとき。`weight` と `into` は、受け取ったもの */
export type SplitPlanFields = Readonly<
  Record<'id' | 'count' | 'on' | 'shop' | 'fee' | 'weight' | 'into', string>
>;
export type QuoteFields = Readonly<Record<'on' | 'price', string>>;

export const isAsset = ({ product }: Pick<ProductEntry, 'product'>): boolean =>
  kindOf(product) === 'asset';

/** 欄に入れておく文。とても小さい数も、「1e-8」のようにしない */
export const textOf = (value: number | undefined): string => {
  const text = value === undefined ? '' : String(value);
  return value !== undefined && text.includes('e-')
    ? value.toFixed(10).replace(/\.?0+$/, '')
    : text;
};

/** 触っていない欄は、範囲を外れた値でも、前のまま残す */
const read = (
  text: string,
  before: number | undefined,
  parse: (text: string) => number | undefined,
): number | undefined => (text === textOf(before) ? before : parse(text));

/** @returns 空なら undefined、読めなければ null */
const readOptional = (...args: Parameters<typeof read>): number | null | undefined =>
  args[0].trim() === '' ? undefined : (read(...args) ?? null);

const dateOrBlank = (text: string): CalendarDate | null | undefined =>
  text === '' ? undefined : (parseCalendarDate(text) ?? null);

const isTooLong = (text: string, before: string | undefined): boolean =>
  text.trim().length > MAX_ASSET_TEXT_LENGTH && text !== before;

export const assetFields = (asset: Asset | undefined): AssetFields => ({
  type: asset?.type ?? 'stock-jp',
  isUnsorted: isUnsorted(asset),
  currency: currencyOf(asset) ?? 'jpy',
  cheapCoin: isCheapCoin(asset),
  code: asset?.code ?? '',
  sector: asset?.sector ?? '',
  region: asset?.region ?? '',
  purity: asset?.purity ?? '',
  holder: asset?.holder ?? '',
  ...bondFields(bondOf(asset)),
  ...{ yieldRate: yieldText(asset), paidYen: textOf(asset?.paid?.yen), rebindsPaid: false },
});
const yieldText = (asset: Asset | undefined): string =>
  asset?.yieldRate === undefined ? '' : rateText(asset.yieldRate);

/** はじめに選んでおく通貨。海外株はドル、ETF は国内のものもあるので円 */
const INITIAL_CURRENCIES: Partial<Record<string, Currency>> = { 'stock-foreign': 'usd' };

/**
 * 種類を選んだときの通貨。人が選んだものと、前から入っているものは、選べる種類の間なら替えない
 * @param before 直す前の記録。新しく登録するときは null
 */
export function currencyFor(
  type: string,
  fields: Pick<AssetFields, 'type' | 'currency'>,
  isChosen: boolean,
  before: Parameters<typeof canChangeCurrency>[0] | null,
): Currency {
  const isKept = isChosen || (before !== null && takesCurrency(before.asset ?? { type: '' }));
  const currency = isKept ? fields.currency : (INITIAL_CURRENCIES[type] ?? 'jpy');
  return before === null || canChangeCurrency(before, currency) ? currency : 'jpy';
}

const bondFields = (bond: Bond | undefined): BondFields => ({
  // はじめは、いちばん多い、個人向け国債の変動 10 年
  issue: bond && !bond.retail ? 'other' : 'retail',
  rateKind: bond && !bond.floating ? 'fixed' : 'floating',
  rate: bond ? rateText(bond.rate) : '',
  months: bond?.months ?? [],
  maturesOn: bond?.maturesOn ?? '',
  notice: bond?.notice ?? INITIAL_MATURITY_NOTICE,
});

/** 登録と編集で選んでいる途中のものも含めて、個人向け国債か */
export const isRetailBond = ({ type, issue }: Pick<AssetFields, 'type' | 'issue'>): boolean =>
  isBond({ type }) && issue === 'retail';

/** @returns 決まりに合わなければ、直してもらう欄 */
function readBond(fields: BondFields, before: Bond | undefined): BondInput | keyof BondFields {
  const { issue, rateKind, months } = fields;
  const rate =
    before && fields.rate === rateText(before.rate) ? before.rate : parseRate(fields.rate);
  if (rate === undefined) return 'rate';
  if (rate > 0 && months.length === 0 && !(before?.months.length === 0 && rate === before.rate)) {
    return 'months';
  }
  const maturesOn = parseCalendarDate(fields.maturesOn);
  if (!maturesOn) return 'maturesOn';
  const notice = [...new Set(fields.notice)].sort((a, b) => b - a);
  // 初めの値のままなら、記録に入れない
  const isInitial = notice.join() === INITIAL_MATURITY_NOTICE.join();
  return {
    ...{ rate, maturesOn, months },
    ...(issue === 'retail' && { retail: true }),
    ...(rateKind === 'floating' && { floating: true }),
    ...(!isInitial && { notice }),
  };
}

/** 債券の決まりを、1 行ずつ */
export function bondTexts(
  asset: Asset | undefined,
  dateText: (on: CalendarDate) => string,
): string[] {
  const bond = bondOf(asset);
  if (!bond) return [];
  const { rate, months, maturesOn, retail, floating, notice = INITIAL_MATURITY_NOTICE } = bond;
  return [
    ...(retail ? ['個人向け国債'] : []),
    `年 ${rateText(rate)}%（${floating ? '変動金利' : '固定金利'}）`,
    ...(months.length > 0 ? [`利子の入る月 ${monthsOf(months)}`] : []),
    `満期 ${dateText(maturesOn)}`,
    notice.length > 0
      ? `満期の ${notice.map(String).join('・')} 日前に知らせる`
      : '満期を知らせない',
  ];
}

/** 「6・12月」 */
export const monthsOf = (months: readonly number[]): string => `${months.map(String).join('・')}月`;

/** 確かめた利率を読む。空にはできない */
export const toBondRate = (text: string): number | undefined => {
  const rate = parseRate(text);
  return rate !== undefined && isBondRate(rate) ? rate : undefined;
};

/** 種類に合わない欄は、画面に出さない。前から入っていれば残す */
export const toAsset = (fields: AssetFields, before: Asset | undefined): AssetInput => {
  if (keepsBalance(fields)) {
    return { type: fields.type, holder: fields.holder, currency: fields.currency };
  }
  const bond = isBond(fields) ? readBond(fields, bondOf(before)) : undefined;
  return {
    type: fields.type,
    ...(fields.type === 'stock-foreign' && { typeChosen: !fields.isUnsorted }),
    ...(takesCurrency(fields) && { currency: fields.currency }),
    ...(typeof bond === 'object' && { bond }),
    // 直していなければ渡さない。4 桁までの持ち方のままのものを、替えようとしたことにしないため
    ...(isCrypto(fields) &&
      !(isCrypto(before) && fields.cheapCoin === isCheapCoin(before)) && {
        cheapCoin: fields.cheapCoin,
      }),
    ...toTexts(fields, before),
  };
};

const toTexts = (fields: AssetFields, before: Asset | undefined) => ({
  ...(isGold(fields)
    ? {
        ...{ code: before?.code, sector: before?.sector, region: before?.region },
        purity: fields.purity,
      }
    : {
        ...(isRetailBond(fields)
          ? { code: before?.code, region: before?.region }
          : isCrypto(fields)
            ? { code: fields.code, region: before?.region }
            : { code: fields.code, region: fields.region }),
        sector: isBond(fields) || isCrypto(fields) ? before?.sector : fields.sector,
        purity: before?.purity,
      }),
});

export const assetMistake = (
  fields: AssetFields,
  before: Asset | undefined,
): keyof AssetFields | null => {
  if (keepsBalance(fields)) {
    if (isTooLong(fields.holder, before?.holder)) return 'holder';
    const mmf = isMmf(fields) ? toMmf(fields, before) : null;
    return typeof mmf === 'string' ? mmf : null;
  }
  const long = (['code', 'sector', 'region', 'purity'] as const).find((name) =>
    isTooLong(fields[name], before?.[name]),
  );
  if (long) return long;
  const bond = isBond(fields) ? readBond(fields, bondOf(before)) : undefined;
  return typeof bond === 'string' ? bond : null;
};

/** @returns 触っていない欄は渡さず、空にした欄は null にする。決まりに合わなければ、直してもらう欄 */
export function toMmf(
  { yieldRate, paidYen, rebindsPaid }: MmfFields,
  before: Asset | undefined,
): MmfInput | keyof MmfFields {
  const rate = yieldRate.trim() === '' ? null : parseRate(yieldRate);
  const paid = paidYen.trim() === '' ? null : parseMoney(paidYen, 'jpy', 0);
  const isRateKept = yieldRate === yieldText(before);
  const isPaidKept = paidYen === textOf(before?.paid?.yen) && !(rebindsPaid && paid !== null);
  if (!isRateKept && (rate === undefined || (rate !== null && !isYieldRate(rate)))) {
    return 'yieldRate';
  }
  if (!isPaidKept && (paid === undefined || (paid !== null && !isPaidYen(paid)))) return 'paidYen';
  return { ...(!isRateKept && { yieldRate: rate }), ...(!isPaidKept && { paidYen: paid }) };
}

/** 選んでいる途中の銘柄の、数と値段の読み方 */
export const enteredAsset = (fields: AssetFields): AssetUnits & Pick<Asset, 'type'> => ({
  ...{ type: fields.type, currency: fields.currency, code: fields.code },
  ...(isCrypto(fields) && { per: coinPerOf(fields.cheapCoin) }),
});

/** 記録の数を、欄に入れておく文にする */
export const quantityText = (asset: AssetType, quantity: number | undefined): string =>
  textOf(quantity && shownQuantity(asset, quantity));
/** 記録の値段を、欄に入れておく文にする */
export const unitPriceText = (asset: AssetType, price: number | undefined): string =>
  textOf(price && shownPrice(asset, price));

/** 数の欄を、記録の数にする。読めないか、範囲の外なら undefined */
export function readQuantity(text: string, asset: AssetType, before?: number): number | undefined {
  if (before !== undefined && text === quantityText(asset, before)) return before;
  const entered = parseDecimal(text, quantityDecimals(asset));
  if (isGold(asset)) return isBarCount(entered) ? entered : undefined;
  return entered === undefined ? undefined : storedQuantity(asset, entered);
}
/** 値段の欄を、記録の値段にする。読めないか、範囲の外なら undefined */
export function readUnitPrice(text: string, asset: AssetType, before?: number): number | undefined {
  if (before !== undefined && text === unitPriceText(asset, before)) return before;
  const entered = parseMoney(text, currencyIn(asset), priceDecimals(asset));
  return entered === undefined ? undefined : storedPrice(asset, entered);
}

export const lotFields = (lot?: Lot, asset?: AssetType): LotFields => ({
  holder: lot?.holder ?? '',
  account: lot?.account ?? '',
  wrapper: lot?.wrapper ?? '',
  quantity: quantityText(asset, lot?.quantity),
  weight: textOf(lot?.weight),
  cost: unitPriceText(asset, lot?.cost),
  boughtOn: lot?.boughtOn ?? '',
  shop: lot?.shop ?? '',
  usdRate: 'kept',
});

/** 欄に出ているレートを、入れたものとして保存する形にする */
export const withShownRate = (
  fields: LotFields,
  before: Lot | undefined,
  rates: readonly UsdRate[],
): LotFields => ({
  ...fields,
  usdRate: { text: shownRate(fields.usdRate, fields.boughtOn, ratedLot(before), rates).text },
});
export const ratedLot = (lot: Lot | undefined) => lot && { on: lot.boughtOn, usdSen: lot.usdSen };

/** 登録のときに、持ち分の欄に何も入れていない */
export const isBlankLot = (
  { holder, account, quantity, cost, boughtOn, wrapper, weight, shop }: LotFields,
  asset: AssetType,
): boolean =>
  // 種類を替えると見えなくなる欄は、入っていても数えない。レートは、買値がなければ使わない
  [
    holder,
    account,
    quantity,
    cost,
    boughtOn,
    ...(isGold(asset) ? [weight, shop] : wrappersFor(asset).length > 0 ? [wrapper] : []),
  ].every((text) => text.trim() === '');

/** 数と値段の読み方と、数の単位を決めるもの */
type AssetUnits = Partial<Pick<Asset, 'currency' | 'per' | 'code'>>;
export type AssetType = (Pick<Asset, 'type'> & AssetUnits) | undefined;

export const currencyIn = (asset: AssetType): Currency => (isDollar(asset) ? 'usd' : 'jpy');

function readLot(fields: LotFields, asset: AssetType, before: Lot | undefined) {
  const hasBars = isGold(asset);
  return {
    quantity: readQuantity(fields.quantity, asset, before?.quantity),
    weight: hasBars ? readWeight(fields.weight, before?.weight) : before?.weight,
    cost:
      fields.cost.trim() === ''
        ? undefined
        : (readUnitPrice(fields.cost, asset, before?.cost) ?? null),
    usdSen: isDollar(asset) ? readUsdRate(fields.usdRate, before?.usdSen) : undefined,
    boughtOn: dateOrBlank(fields.boughtOn),
  };
}

/** @returns 空なら undefined、読めなければ null */
export function readUsdRate(
  entry: RateEntry,
  before: number | undefined,
): number | null | undefined {
  const text = rateTextOf(entry);
  if (text.trim() === '') return undefined;
  return before !== undefined && text === usdRateText(before)
    ? before
    : (parseUsdRate(text) ?? null);
}

const readWeight = (text: string, before: number | undefined): number | undefined =>
  read(text, before, (entered) => {
    const weight = parseDecimal(entered);
    return isBarWeight(weight) ? weight : undefined;
  });

/** 直してもらう欄。先の日付は、買った日にならない */
export function lotMistake(
  fields: LotFields,
  asset: AssetType,
  today: CalendarDate,
  before?: Lot,
): keyof LotFields | null {
  const { quantity, weight, cost, usdSen, boughtOn } = readLot(fields, asset, before);
  const long = (['holder', 'account', 'shop'] as const).find((name) =>
    isTooLong(fields[name], before?.[name]),
  );
  if (long) return long;
  if (isGold(asset) && weight === undefined) return 'weight';
  // 種類を替えると、選べない区分が残ることがある
  const isOffered = wrappersFor(asset).some((wrapper) => wrapper === fields.wrapper);
  if (
    wrappersFor(asset).length > 0 &&
    fields.wrapper !== '' &&
    !isOffered &&
    fields.wrapper !== before?.wrapper
  ) {
    return 'wrapper';
  }
  if (quantity === undefined) return 'quantity';
  if (cost === null) return 'cost';
  const isLater = boughtOn && boughtOn > today && boughtOn !== before?.boughtOn;
  if (boughtOn === null || isLater) return 'boughtOn';
  return usdSen === null ? 'usdRate' : null;
}

/** @returns 決まりに合わなければ undefined */
export function toLot(
  id: string,
  fields: LotFields,
  asset: AssetType,
  before?: Lot,
): LotInput | undefined {
  const { quantity, weight, cost, usdSen, boughtOn } = readLot(fields, asset, before);
  if (quantity === undefined || cost === null || boughtOn === null || usdSen === null) {
    return undefined;
  }
  const { holder, account, wrapper, shop } = fields;
  return {
    ...{ id, quantity, weight, cost, usdSen, boughtOn, holder, account },
    // 金と暗号資産に口座の区分はなく、店は金だけで聞く
    wrapper: (wrappersFor(asset).length === 0 ? before?.wrapper : wrapper) || undefined,
    shop: isGold(asset) ? shop : before?.shop,
  };
}

export const splitFields = (split: Split, quantity: number): SplitFields => ({
  on: split.on,
  shop: split.shop ?? '',
  fee: textOf(split.fee),
  weight: textOf(split.weight),
  quantity: textOf(split.quantity),
  into: textOf(split.into ?? quantity),
});

type SplitMistake = keyof SplitFields | 'heavier' | 'more';

const readCount = (text: string, before: number | undefined): number | undefined =>
  read(text, before, (entered) => {
    const count = parseDecimal(entered);
    return isBarCount(count) ? count : undefined;
  });

/** @param now いまの重さと本数 */
export function toSplit(
  fields: SplitFields,
  before: Split,
  now: Pick<LotInput, 'weight' | 'quantity'>,
  today: CalendarDate,
): SplitInput | SplitMistake {
  const on = parseCalendarDate(fields.on);
  const fee = readOptional(fields.fee, before.fee, parsePrice);
  const weight = readWeight(fields.weight, before.weight);
  const quantity = readCount(fields.quantity, before.quantity);
  const into = readCount(fields.into, before.into);
  if (!on || (on > today && on !== before.on)) return 'on';
  if (isTooLong(fields.shop, before.shop)) return 'shop';
  if (weight === undefined) return 'weight';
  if (quantity === undefined) return 'quantity';
  if (into === undefined) return 'into';
  if (fee === null) return 'fee';
  if (now.quantity > into) return 'more';
  if (totalWeight(now.weight ?? 0, into) > totalWeight(weight, quantity)) return 'heavier';
  return { on, shop: fields.shop, fee, weight, quantity, into };
}

type Held = Pick<Product, 'asset' | 'lots' | 'trades' | 'tradeSums'>;

/** 精錬分割できるバー */
export const splittableLots = (product: Held): (HeldLot & { readonly quantity: number })[] =>
  isGold(product.asset)
    ? heldLots(product).flatMap((lot) => {
        const { split, weight, quantity } = lot;
        return !split && isBarWeight(weight) && isBarCount(quantity) ? [{ ...lot, quantity }] : [];
      })
    : [];

export type SplitPlanMistake = Exclude<keyof SplitPlanFields, 'id'> | 'heavier';

/** @param lot 分割するバー */
export function toSplitPlan(
  fields: SplitPlanFields,
  lot: Pick<Lot, 'id' | 'weight' | 'quantity'>,
  today: CalendarDate,
): SplitPlan | SplitPlanMistake {
  const on = parseCalendarDate(fields.on);
  const count = readCount(fields.count, undefined);
  const weight = readWeight(fields.weight, undefined);
  const into = readCount(fields.into, undefined);
  const fee = readOptional(fields.fee, undefined, parsePrice);
  if (!on || on > today) return 'on';
  if (isTooLong(fields.shop, undefined)) return 'shop';
  if (count === undefined || count > lot.quantity) return 'count';
  if (weight === undefined) return 'weight';
  if (into === undefined) return 'into';
  if (totalWeight(weight, into) > totalWeight(lot.weight ?? 0, count)) return 'heavier';
  if (fee === null) return 'fee';
  return { id: lot.id, on, shop: fields.shop, fee, count, weight, into };
}

export const quoteFields = (
  quote: Quote | undefined,
  today: CalendarDate,
  asset?: AssetType,
): QuoteFields => ({
  on: quote?.on ?? today,
  price: unitPriceText(asset, quote?.price),
});

/** @returns 決まりに合わなければ、直してもらう欄 */
export function toQuote(
  fields: QuoteFields,
  asset: AssetType,
  today: CalendarDate,
  before?: Quote,
): Pick<Quote, 'on' | 'price'> | keyof QuoteFields {
  const on = parseCalendarDate(fields.on);
  const price = readUnitPrice(fields.price, asset, before?.price);
  if (!on || (on > today && on !== before?.on)) return 'on';
  return price === undefined ? 'price' : { on, price };
}

/** 同じ保管庫の資産に、もう入れてある名前。書き間違いで、同じ人や口座が 2 つに分かれないように、候補に出す */
export interface AssetNames {
  readonly holders: readonly string[];
  readonly accounts: readonly string[];
  readonly shops: readonly string[];
  readonly sectors: readonly string[];
  readonly regions: readonly string[];
}

/** 金の保管場所と、証券会社と、暗号資産の取引所は混ぜない */
export function assetNamesIn(
  entries: readonly ProductEntry[],
  vaultId: string | undefined,
  asset: AssetType,
): AssetNames {
  const products = entries
    .filter((entry) => entry.vaultId === vaultId && !isDeleted(entry) && isAsset(entry))
    .map(({ product }) => product);
  const lots = products.flatMap((product) => product.lots ?? []);
  const like = products
    .filter(
      (product) =>
        isGold(product.asset) === isGold(asset) && isCrypto(product.asset) === isCrypto(asset),
    )
    .flatMap((product) => product.lots ?? []);
  const sorted = (names: readonly (string | undefined)[]) =>
    namesOf(names).sort((a, b) => a.localeCompare(b, 'ja'));
  return {
    holders: sorted([...lots, ...products.map(({ asset }) => asset)].map((each) => each?.holder)),
    accounts: sorted(like.map(({ account }) => account)),
    shops: sorted(lots.flatMap(({ shop, split }) => [shop, split?.shop])),
    sectors: sorted(products.map((product) => product.asset?.sector)),
    regions: sorted(products.map((product) => product.asset?.region)),
  };
}

/** 金の、同じ買い物。一部だけを精錬分割して、持ち分が分かれていても、1 つにまとめる */
export interface GoldPurchase {
  /** 直す画面を開く持ち分 */
  readonly lotId: string;
  /** 買い増したものなら、直す画面を開く売買 */
  readonly tradeId?: string;
  /** 買ったときの姿 */
  readonly lot: Lot;
}

/** 古い順。いつ・どこで・いくらで買ったかが 1 つも分からないものは、出さない */
export function goldPurchases(product: Held): GoldPurchase[] {
  const { trades = [] } = product;
  // 売買のある持ち分から分割したものは、元の持ち分に、買ったときのことが残っている
  const lots = (product.lots ?? []).filter(({ id }) => !splitSourceOf(product, id));
  const found = new Map<string, GoldPurchase>();
  for (const { id, holder, cost, boughtOn, shop, ...lot } of lots) {
    if (cost === undefined && boughtOn === undefined && shop === undefined) continue;
    const { weight, quantity } = lot.split ?? lot;
    const key = JSON.stringify([holder, cost, boughtOn, shop, weight]);
    const before = found.get(key);
    found.set(key, {
      lotId: before?.lotId ?? id,
      lot: {
        ...{ id, quantity: quantity + (before?.lot.quantity ?? 0) },
        ...(weight !== undefined && { weight }),
        ...(cost !== undefined && { cost }),
        ...(boughtOn !== undefined && { boughtOn }),
        ...(shop !== undefined && { shop }),
      },
    });
  }
  const added = trades.flatMap((trade): GoldPurchase[] => {
    const { id, lotId, kind, on, quantity, price, weight } = trade;
    const lot = {
      ...{ id: lotId, quantity, boughtOn: on },
      ...(weight !== undefined && { weight }),
      ...(price !== undefined && { cost: price }),
    };
    return kind === 'buy' ? [{ lotId, tradeId: id, lot }] : [];
  });
  return [...found.values(), ...added].sort((a, b) =>
    (a.lot.boughtOn ?? '').localeCompare(b.lot.boughtOn ?? ''),
  );
}

const count = (value: number, digits = 4): string =>
  value.toLocaleString('ja-JP', { maximumFractionDigits: digits });

/** 「1 kg」「100 g」 */
export const weightText = (weight: number): string =>
  weight >= 1000 && weight % 1000 === 0 ? `${count(weight / 1000)} kg` : `${count(weight)} g`;
export const gramsText = (weight: number): string => `${count(weight)} g`;

export const typeName = (asset: Pick<Asset, 'type' | 'typeChosen'> | undefined): string =>
  assetTypeName(asset ?? { type: 'other' });

const UNITS: Partial<Record<string, string>> = {
  'stock-jp': '株',
  'stock-foreign': '株',
  etf: '株',
  fund: '口',
  bond: '円',
  gold: '本',
};
/** 数の後に書ける、短い記号 */
const COIN_SYMBOL = /^[A-Za-z0-9]{1,10}$/;
/** 数の単位。暗号資産は「BTC」のような記号で、なければ「枚」。分からなければ空 */
export const unitOf = (asset: AssetType): string => {
  if (!isCrypto(asset)) return UNITS[asset?.type ?? ''] ?? '';
  const code = asset?.code?.trim() ?? '';
  return COIN_SYMBOL.test(code) ? code : '枚';
};

/** 値段がいくつ分か。「1 株」「1 万口」「1 g」 */
export function pricedUnitText(asset: Pick<Asset, 'type' | 'per'> | undefined): string {
  if (isGold(asset)) return '1 g';
  // 口数を持たないので、分配金は合計で入れる
  if (isMmf(asset)) return '税を引く前の合計';
  if (isBond(asset)) return `額面 ${count(perOf(asset))} 円`;
  if (isCrypto(asset)) return '1 枚';
  const per = perOf(asset);
  return `${per === 10_000 ? '1 万' : count(per)} ${unitOf(asset) || 'つ'}`.replace('万 ', '万');
}

/** 「1 株の値段」「1 g の値段」 */
export const priceTitle = (asset: Pick<Asset, 'type' | 'per'> | undefined): string =>
  `${pricedUnitText(asset)}${isGold(asset) ? ' ' : ''}の値段`;

/** 売買の記録と、持っている数が合わない */
export const MISMATCHED = '数が合いません';

/** 「1,000 株」。金は「100 g × 10 本」 */
export function holdingText(
  asset: AssetType,
  { quantity, weight }: Pick<HeldLot, 'quantity' | 'weight'>,
): string {
  if (quantity === undefined) return MISMATCHED;
  if (isGold(asset)) {
    return `${weight === undefined ? '' : `${weightText(weight)} × `}${count(quantity)} 本`;
  }
  if (isBond(asset)) return `額面 ${count(quantity)}円`;
  const shown = count(shownQuantity(asset, quantity), quantityDecimals(asset));
  return `${shown} ${unitOf(asset)}`.trimEnd();
}
