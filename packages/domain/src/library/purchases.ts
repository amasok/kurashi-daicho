import { markItemChecked } from './agent-mark.ts';
import { addDays, type CalendarDate, daysBetween } from './calendar-date.ts';
import { without } from './entries.ts';
import { itemKey } from './items.ts';
import { accepts, kindOf } from './kinds.ts';
import { oneLine } from './links.ts';
import {
  isPrice,
  recentSpending,
  soonLead,
  type Spending,
  spendingAfter,
  withinDays,
} from './estimate.ts';
import {
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_PURCHASES,
  MAX_SHOP_LENGTH,
  MAX_UNIT_LENGTH,
  type NewerProduct,
  type Product,
  type Purchase,
  type Standard,
  type Stock,
} from './product.ts';
import { fits, sized } from './record-input.ts';
import { oldestOf } from './purchase-limit.ts';
import { isQuantity, unitKey } from './quantity.ts';
import { boughtIn, countedStocks, stockSpans } from './stocks.ts';

// 消耗品の、買った記録と、そこから求める目安 (docs/supplies.md)

type AnyProduct = Product | NewerProduct;

/** 目安のしきい値。仮の値なので、変えるときはここだけを直す */
const RULES = {
  /** 間隔と単価の中央値に使う、直近の回数 */
  recent: 6,
  /** 見込みの何倍の日数がたったら「買わなくなった？」にするか */
  lapsedTimes: 2,
  /** 在庫を使うのは、その後に買った日がこれまでの間。ペースのずれが、買うたびに積もるため */
  stockPurchases: 3,
  /** 値上がりとみなす、上がった割合 */
  rise: 0.15,
  /** 値上がりを見るのに要る、前の記録の数 */
  previousPrices: 2,
} as const;

/** 買った記録。古い順で、同じ日なら並びの順。範囲を外れた値も、そのまま返す */
export const purchasesOf = ({ purchases = [] }: Pick<AnyProduct, 'purchases'>): Purchase[] =>
  [...purchases].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));

/** 今日までの分。先の日付は、まだ買っていないものとして、計算に入れない */
const boughtBy = (product: AnyProduct, today: CalendarDate): Purchase[] =>
  purchasesOf(product).filter(({ on }) => on <= today);

/** 画面と道具で入れるもの。まだ確かめていない */
export interface PurchaseInput {
  /** 新しく作るか、直す記録の ID */
  readonly id: string;
  readonly on: CalendarDate;
  /** 分からなければ省く。目安には使い、値上がりと月の平均には入れない */
  readonly price?: number | undefined;
  /** 足すときに省けば、標準の量と単位になる */
  readonly quantity?: number | undefined;
  /** 足すときに、量だけを入れて単位を省けば、標準の単位になる。単位をなくすなら '' */
  readonly unit?: string | undefined;
  readonly shop?: string | undefined;
  readonly note?: string | undefined;
}

export type PurchaseProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、直す記録がない */
  | 'changed'
  /** 上限までいっぱいで、残っているどれよりも古い。足しても、すぐに外れる */
  | 'too-old'
  /** 記録の大きさの上限を超える */
  | 'too-large';

/** 買った記録を足す。上限を超えるなら、いちばん古いものを外す */
export function addPurchase(
  product: Product,
  input: PurchaseInput,
  now: number,
): Product | PurchaseProblem {
  const { purchases = [] } = product;
  if (!accepts(kindOf(product), 'purchases')) return 'invalid';
  if (purchases.some(({ id }) => id === input.id)) return 'changed';
  const purchase = toPurchase(
    withDefaults(input, product.standard),
    undefined,
    product.standard?.unit,
  );
  if (!purchase) return 'invalid';
  const oldest = purchases.length >= MAX_PURCHASES ? oldestOf(purchases) : undefined;
  if (oldest && purchase.on < oldest.on) return 'too-old';
  const kept = purchases.filter((each) => each !== oldest);
  const marked = oldest ? markItemChecked(product, itemKey('purchase', oldest.id)) : product;
  return sized(product, withPurchases(marked, [...kept, purchase], now));
}

/** 買った記録を直す。省いた項目は、なくす。標準の量は書き込まない。知らない項目は残す */
export function replacePurchase(
  product: Product,
  input: PurchaseInput,
  now: number,
): Product | PurchaseProblem {
  const { purchases = [] } = product;
  const found = purchases.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const purchase = toPurchase(input, found, found.unit);
  if (!purchase) return 'invalid';
  const replaced = {
    ...without(found, ['price', 'quantity', 'unit', 'shop', 'note']),
    ...purchase,
  };
  const marked = markItemChecked(product, itemKey('purchase', input.id));
  return sized(
    product,
    withPurchases(
      marked,
      purchases.map((each) => (each === found ? replaced : each)),
      now,
    ),
  );
}

export const removePurchase = (product: Product, id: string, now: number): Product =>
  withPurchases(
    markItemChecked(product, itemKey('purchase', id)),
    (product.purchases ?? []).filter((purchase) => purchase.id !== id),
    now,
  );

/** 標準の量を替えるか、undefined でなくす。前の買った記録の量は変わらない */
export function withStandard(
  product: Product,
  input: { readonly quantity: number; readonly unit?: string | undefined } | undefined,
  now: number,
): Product | 'invalid' {
  const marked = markItemChecked(product, 'standard');
  if (!input) return { ...without(marked, ['standard']), editedAt: now };
  const unit = oneLine(input.unit ?? '').trim();
  const before = product.standard;
  if (
    !accepts(kindOf(product), 'purchases') ||
    !(isQuantity(input.quantity) || input.quantity === before?.quantity) ||
    !fits(unit, MAX_UNIT_LENGTH, before?.unit)
  ) {
    return 'invalid';
  }
  const standard: Standard = {
    ...without(before ?? {}, ['quantity', 'unit']),
    quantity: input.quantity,
    ...(unit && { unit }),
  };
  return { ...marked, standard, editedAt: now };
}

/** 省いた量と単位に、標準の量を入れる。後で標準を変えても、前の単価が変わらないように、記録に書き込む */
function withDefaults(input: PurchaseInput, standard: Standard | undefined): PurchaseInput {
  if (!standard || !isQuantity(standard.quantity)) return input;
  const { quantity, unit } = input;
  if (quantity !== undefined) return { ...input, unit: unit ?? standard.unit };
  // 量のない単位は、標準の量と食い違うので、埋めずに断らせる
  return unit?.trim() ? input : { ...input, quantity: standard.quantity, unit: standard.unit };
}

/**
 * @param knownUnit 前から入っている単位
 * @returns 決まりに合わなければ undefined。前から入っている値は、範囲を外れていても断らない
 */
function toPurchase(
  input: PurchaseInput,
  found: Purchase | undefined,
  knownUnit: string | undefined,
): Purchase | undefined {
  const { id, on, price, quantity } = input;
  const [unit, shop, note] = [
    oneLine(input.unit ?? '').trim(),
    oneLine(input.shop ?? '').trim(),
    (input.note ?? '').trim(),
  ];
  const isKeptUnit = found?.quantity === undefined && unit === oneLine(found?.unit ?? '').trim();
  const isKept = (name: 'price' | 'quantity') => found && input[name] === found[name];
  if (
    !(price === undefined || isPrice(price) || isKept('price')) ||
    !(quantity === undefined || isQuantity(quantity) || isKept('quantity')) ||
    (quantity === undefined && unit !== '' && !isKeptUnit) ||
    !fits(unit, MAX_UNIT_LENGTH, knownUnit) ||
    !fits(shop, MAX_SHOP_LENGTH, found?.shop) ||
    !fits(note, MAX_PURCHASE_NOTE_LENGTH, found?.note)
  ) {
    return undefined;
  }
  return {
    id,
    on,
    ...(price !== undefined && { price }),
    ...(quantity !== undefined && { quantity }),
    ...(unit && { unit }),
    ...(shop && { shop }),
    ...(note && { note }),
  };
}

/** 1 つもなくなったら、項目ごと外す */
const withPurchases = (
  product: Product,
  purchases: readonly Purchase[],
  editedAt: number,
): Product => ({
  ...without(product, ['purchases']),
  ...(purchases.length > 0 && { purchases }),
  editedAt,
});

/** 次に買う目安 */
export type Outlook =
  /** 使うペースが分からない。`needed` は、買った日か、家にある量を数えた日が、あと何日分要るか */
  | { readonly status: 'too-few'; readonly needed: number }
  | {
      /** `lapsed` は「買わなくなった？」。`soon` には入れない */
      readonly status: 'later' | 'soon' | 'lapsed';
      readonly dueOn: CalendarDate;
      /** 目安の日まで。過ぎていれば負の数 */
      readonly daysLeft: number;
      /** `lastOn` から、目安の日までの日数。1 以上。家にある量が 0 で、その後に買っていなければ 0 */
      readonly expectedDays: number;
      /** 最後に買った日。家にある量を使い、数えた日のほうが新しければ、その日 */
      readonly lastOn: CalendarDate;
      /** 家にある量から出したときの、いちばん新しい記録。その後に買った分は入っていない */
      readonly stock?: Pick<Stock, 'on' | 'quantity' | 'unit'>;
    };

/** @returns 消耗品でないか、もう買わない (手放した) か、消していれば undefined */
export function supplyOutlook(product: AnyProduct, today: CalendarDate): Outlook | undefined {
  if (!accepts(kindOf(product), 'purchases')) return undefined;
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return undefined;
  const purchases = boughtBy(product, today);
  const days = purchaseDays(purchases);
  const stocks = countedStocks(product, today);
  const supply = supplyFromStock(stocks, purchases, days) ?? supplyFromPurchases(days);
  if (!supply) {
    return { status: 'too-few', needed: Math.max(1, 2 - Math.max(days.length, stocks.length)) };
  }
  const { cycle, ...shown } = supply;
  const dueOn = addDays(shown.lastOn, shown.expectedDays);
  const daysLeft = daysBetween(today, dueOn);
  const isLapsed = -daysLeft >= cycle * (RULES.lapsedTimes - 1);
  const status = isLapsed ? 'lapsed' : daysLeft <= soonLead(cycle) ? 'soon' : 'later';
  return { status, dueOn, daysLeft, ...shown };
}

interface Supply {
  readonly lastOn: CalendarDate;
  readonly expectedDays: number;
  /** いつもの 1 回分がもつ日数。「そろそろ」と「買わなくなった？」の境目に使う */
  readonly cycle: number;
  readonly stock?: Pick<Stock, 'on' | 'quantity' | 'unit'>;
}

/** 買った間隔だけから求める。買った日が 2 日分に満たなければ undefined */
function supplyFromPurchases(days: readonly PurchaseDay[]): Supply | undefined {
  const last = days.at(-1);
  if (!last || days.length < 2) return undefined;
  const expectedDays = expectedDaysOf(days, last);
  return { lastOn: last.on, expectedDays, cycle: expectedDays };
}

/**
 * 最後に数えた家にある量と、その後に買った量が、いつまでもつか。なくなってから買った分は、買った日から数える
 * @returns 使えるペースがないか、その後に買った量が分からないか、数えてから何度も買っていれば undefined
 */
function supplyFromStock(
  stocks: readonly Stock[],
  purchases: readonly Purchase[],
  days: readonly PurchaseDay[],
): Supply | undefined {
  const stock = stocks.at(-1);
  if (!stock) return undefined;
  const key = unitKey(stock);
  const later = purchases.filter(({ on }) => on > stock.on);
  if (boughtIn(key, later) === undefined) return undefined;
  if (days.filter(({ on }) => on > stock.on).length > RULES.stockPurchases) return undefined;
  const paces = [
    ...purchasePaces(days, key),
    ...stockSpans(stocks, purchases).flatMap(({ to, days: length, used }) =>
      used > 0 && unitKey(to) === key ? [{ on: to.on, pace: length / used }] : [],
    ),
  ].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  if (paces.length === 0) return undefined;
  const pace = recentMedian(paces.map((each) => each.pace));

  let until = stock.quantity * pace;
  for (const { on, quantity = 0 } of later) {
    until = Math.max(until, daysBetween(stock.on, on)) + quantity * pace;
  }
  const lastOn = later.at(-1)?.on ?? stock.on;
  const isGone = later.length === 0 && stock.quantity === 0;
  const expectedDays = isGone ? 0 : wholeDays(until - daysBetween(stock.on, lastOn));
  const bought = days.filter(({ quantity, unit }) => quantity !== undefined && unit === key);
  const usual =
    bought.at(-1)?.quantity ??
    Math.max(...stocks.filter((each) => unitKey(each) === key).map(({ quantity }) => quantity));
  const { on, quantity, unit } = stock;
  return {
    ...{ lastOn, expectedDays, cycle: Math.max(expectedDays, wholeDays(usual * pace)) },
    stock: { on, quantity, ...(unit !== undefined && { unit }) },
  };
}

interface PurchaseDay {
  readonly on: CalendarDate;
  /** その日に買った量の合計。1 つでも分からないか、単位が混ざっていれば undefined */
  readonly quantity: number | undefined;
  readonly unit: string;
}

/** 同じ日の分を合わせる。古い順 */
function purchaseDays(purchases: readonly Purchase[]): PurchaseDay[] {
  const days = new Map<CalendarDate, PurchaseDay>();
  for (const purchase of purchases) {
    const { on } = purchase;
    const [quantity, unit] = [
      isQuantity(purchase.quantity) ? purchase.quantity : undefined,
      unitKey(purchase),
    ];
    const day = days.get(on);
    const isKnown = quantity !== undefined && day?.quantity !== undefined && day.unit === unit;
    days.set(
      on,
      day
        ? { ...day, quantity: isKnown ? day.quantity + quantity : undefined }
        : { on, quantity, unit },
    );
  }
  return [...days.values()];
}

/** 買った日から次に買った日まで */
const purchaseSpans = (days: readonly PurchaseDay[]) =>
  days.slice(1).flatMap(({ on }, index) => {
    const from = days[index];
    return from ? [{ from, on, length: daysBetween(from.on, on) }] : [];
  });

/** 買った間隔から求めた、量 1 つ分が何日もつか。`on` は、それが分かった日 */
const purchasePaces = (days: readonly PurchaseDay[], unit: string) =>
  purchaseSpans(days).flatMap(({ from, on, length }) =>
    from.quantity !== undefined && from.unit === unit ? [{ on, pace: length / from.quantity }] : [],
  );

/**
 * 量 1 つ分が何日もつかの中央値に、最後に買った量を掛ける。最後と同じ単位の回だけを使う。
 * 1 つもなければ (単位を替えたばかりか、量が分からない)、量を見ずに、間隔の中央値にする
 */
function expectedDaysOf(days: readonly PurchaseDay[], last: PurchaseDay): number {
  const paces = purchasePaces(days, last.unit).map(({ pace }) => pace);
  return wholeDays(
    last.quantity !== undefined && paces.length > 0
      ? recentMedian(paces) * last.quantity
      : recentMedian(purchaseSpans(days).map(({ length }) => length)),
  );
}

/** 割って掛けたときの小さなずれで、日が変わらないようにする */
const wholeDays = (days: number): number => withinDays(Math.round(Number(days.toFixed(6))));

/** 直近の回の中央値。values は古い順で、1 つ以上 */
function recentMedian(values: readonly number[]): number {
  const sorted = values.slice(-RULES.recent).sort((a, b) => a - b);
  const [lower = 0, upper = 0] = [
    sorted[Math.floor((sorted.length - 1) / 2)],
    sorted[Math.floor(sorted.length / 2)],
  ];
  return (lower + upper) / 2;
}

export interface UnitPrice {
  /** 量 1 つ分の額 (円)。量を入れていなければ、1 回分の額。丸めていない */
  readonly amount: number;
  /** 同じものどうしだけを比べられる。量を入れていなければ undefined */
  readonly unit: string | undefined;
}

/** 金額か量が範囲を外れていれば undefined */
export function unitPriceOf(purchase: Purchase): UnitPrice | undefined {
  const { price, quantity } = purchase;
  if (!isPrice(price)) return undefined;
  if (quantity === undefined) return { amount: price, unit: undefined };
  return isQuantity(quantity) ? { amount: price / quantity, unit: unitKey(purchase) } : undefined;
}

export interface PriceRise {
  /** 直近の単価 */
  readonly latest: number;
  /** その前の単価の中央値 */
  readonly usual: number;
  /** 上がった割合。0.15 なら 15% */
  readonly rate: number;
}

/** 直近の単価が、その前の、同じ単位の単価より上がっていれば返す */
export function priceRise(product: AnyProduct, today: CalendarDate): PriceRise | undefined {
  const prices = boughtBy(product, today).flatMap((purchase) => unitPriceOf(purchase) ?? []);
  const latest = prices.pop();
  const previous = prices.filter(({ unit }) => unit === latest?.unit);
  if (!latest || previous.length < RULES.previousPrices) return undefined;
  const usual = recentMedian(previous.map(({ amount }) => amount));
  if (usual === 0) return undefined;
  // ちょうどしきい値のときに、割り算の小さなずれで外れないようにする
  const rate = Number((latest.amount / usual - 1).toFixed(6));
  return rate >= RULES.rise ? { latest: latest.amount, usual, rate } : undefined;
}

/**
 * 同じ買い物かもしれないか。同じ日かどうかは、呼ぶ側で見る。金額が同じか、どちらかの金額が分からなければ、
 * 人に確かめる。量は見ない。片方だけが、量を省くか、標準の量で埋まっていることがあるため
 */
export const maybeSamePurchase = (
  a: { readonly price?: number | undefined },
  b: { readonly price?: number | undefined },
): boolean => !isPrice(a.price) || !isPrice(b.price) || a.price === b.price;

export interface SupplySpending extends Spending {
  /** 平均を出した期間の、金額が分からなくて入れていない、買った記録の数 */
  readonly unpriced: number;
}

/**
 * 消耗品に払った額の、月の平均。金額のある、はじめの記録から 6 か月たっていなければ、たった月数で割り、
 * 1 か月に満たない分は 1 か月と数える。払った額なので、もう買わないものの分も入れる
 * @returns 金額のある記録が 1 つもなければ undefined
 */
export function supplySpending(
  products: readonly AnyProduct[],
  today: CalendarDate,
): SupplySpending | undefined {
  const purchases = products
    .filter((product) => product.deletedAt === undefined && accepts(kindOf(product), 'purchases'))
    .flatMap((product) => boughtBy(product, today));
  const spending = recentSpending(
    purchases.flatMap(({ on, price }) => (isPrice(price) ? [{ on, price }] : [])),
    today,
  );
  if (!spending) return undefined;
  const after = spendingAfter(today, spending.months);
  const unpriced = purchases.filter(({ on, price }) => on > after && !isPrice(price)).length;
  return { ...spending, unpriced };
}
