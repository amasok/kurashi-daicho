import { isEqual } from './equal.ts';
import type { Balance, Product, Quote } from './product.ts';
import { enteredQuotes, isSplitCopy } from './stock-split.ts';

/** 値が 1 つだけの項目。重なったときに、選んでもらう順に並べる */
export const SINGLE_FIELDS = [
  'name',
  'nickname',
  'maker',
  'model',
  'place',
  'purchasedOn',
  'price',
  'shop',
  'orderNumber',
  'note',
  'siteUrl',
  'disposedOn',
  'picture',
  'cancellation',
  'disposal',
  'standard',
  'vehicle',
  'vehicleNumbers',
  'asset',
  'schedule',
] as const;
export type SingleField = (typeof SINGLE_FIELDS)[number];

/** ID ごとに 1 つの項目とみなす並び。消すと、印を残さずに並びからなくなる */
export const LISTS = {
  warranty: 'warranties',
  link: 'links',
  deadline: 'deadlines',
  payment: 'payments',
  history: 'history',
  purchase: 'purchases',
  stock: 'stocks',
  care: 'care',
  careLog: 'careLog',
  fuel: 'fuel',
  lot: 'lots',
  dividend: 'dividends',
  dividendLog: 'dividendLog',
  benefit: 'benefits',
  trade: 'trades',
  stockSplit: 'stockSplits',
  target: 'targets',
} as const satisfies Record<string, keyof Product>;
export type ListItem = keyof typeof LISTS;
const LIST_ITEMS = Object.keys(LISTS) as ListItem[];

/**
 * 数か額の意味が、暗号資産の持ち方 (`coin.ts`) で変わるか。持ち方の違う 2 つをまとめるときは、選んだ側のものだけを
 * 残す。`Product` に項目を足したら、どちらかを必ず書く
 */
const HAS_COIN_UNIT = {
  asset: true,
  lots: true,
  trades: true,
  tradeSums: true,
  tradeFolded: true,
  // 数は持たないが、`tradeSums` に入れた売買の ID なので、合計と一緒に動かす
  tradeFoldedIds: true,
  stockSplits: true,
  quotes: true,
  dividends: true,
  dividendLog: true,
  // 消した印は、日付と時刻だけ
  quotesGone: false,
  // 済んだ月だけ
  rounds: false,
  balances: false,
  benefits: false,
  format: false,
  kind: false,
  name: false,
  nickname: false,
  maker: false,
  model: false,
  place: false,
  purchasedOn: false,
  price: false,
  shop: false,
  orderNumber: false,
  note: false,
  siteUrl: false,
  disposedOn: false,
  warranties: false,
  documents: false,
  links: false,
  deadlines: false,
  payments: false,
  history: false,
  standard: false,
  purchases: false,
  stocks: false,
  care: false,
  careLog: false,
  vehicle: false,
  vehicleNumbers: false,
  fuel: false,
  fuelYears: false,
  fuelFolded: false,
  targets: false,
  cancellation: false,
  disposal: false,
  schedule: false,
  picture: false,
  agent: false,
  manual: false,
  sitePicture: false,
  editedAt: false,
  deletedAt: false,
} as const satisfies Record<keyof Product, boolean>;
type CoinUnitField = {
  [Name in keyof Product]-?: (typeof HAS_COIN_UNIT)[Name] extends true ? Name : never;
}[keyof Product];
export const COIN_UNIT_FIELDS = (Object.keys(HAS_COIN_UNIT) as (keyof Product)[]).filter(
  (name): name is CoinUnitField => HAS_COIN_UNIT[name],
);

type Items = Pick<
  Product,
  SingleField | (typeof LISTS)[ListItem] | 'documents' | 'manual' | 'quotes' | 'balances'
>;

/** エージェントが渡した、説明書の URL の項目の名前 */
export const MANUAL_ITEM = 'manual';

/** 説明書の取得元。取ってくる前も後も、同じ URL を返す */
export const manualSource = ({
  documents,
  manual,
}: Pick<Items, 'documents' | 'manual'>): string | undefined =>
  manual?.url ??
  documents.find(
    ({ type, deletedAt, sourceUrl }) =>
      type === 'manual' && deletedAt === undefined && sourceUrl !== undefined,
  )?.sourceUrl;

export const itemKey = (item: ListItem, id: string): string => `${item}:${id}`;

/** 値段の項目の名前。ID がなく、日付で 1 つに決まる */
const QUOTE_ITEM = 'quote:';
export const quoteKey = ({ on }: Pick<Quote, 'on'>): string => `${QUOTE_ITEM}${on}`;

/** 残高の項目の名前。値段と同じく、日付で決まる */
const BALANCE_ITEM = 'balance:';
export const balanceKey = ({ on }: Pick<Balance, 'on'>): string => `${BALANCE_ITEM}${on}`;

/** 次に調べれば直るので、エージェントが入れても、それだけでは人に確かめてもらわない項目か */
export const isRoutineKey = (key: string): boolean =>
  key.startsWith(QUOTE_ITEM) || key.startsWith(BALANCE_ITEM);

/**
 * 値段か残高のうち、人に確かめてもらうものに、いつもの印と一緒に付ける名前。いつもの印だけでは確かめてもらわない。
 * 分からない前の版の画面では、いつもの印のほうが出る
 */
const ASK_ITEM = 'ask:';
export const askKey = (key: string): string => `${ASK_ITEM}${key}`;
export function askedKeyOf(key: string): string | undefined {
  const asked = key.startsWith(ASK_ITEM) ? key.slice(ASK_ITEM.length) : '';
  return isRoutineKey(asked) ? asked : undefined;
}

/**
 * 買い増しを足さずに済んだことにした、再投資の 1 回の名前。値を持たないので `itemValue` は知らないものとして返し、
 * まとめるときは、どちらかが確かめれば外れる
 */
const ROUND_ITEM = 'round:';
export const roundKey = ({ lotId, month }: { readonly lotId: string; readonly month: string }) =>
  `${ROUND_ITEM}${lotId}:${month}`;
const ROUND_KEY = /^round:([^:]+):((?:19|2\d)\d{2}-(?:0[1-9]|1[0-2]))$/;
/** 月の形でなければ、知らない名前とみなす。印はどんな文でも読むので、細工した月で計算が終わらなくなるのを防ぐ */
export function roundOfKey(key: string): { lotId: string; month: string } | undefined {
  const [, lotId, month] = ROUND_KEY.exec(key) ?? [];
  return lotId === undefined || month === undefined ? undefined : { lotId, month };
}

/**
 * エージェントが変えた、持ち分の積立と再投資の設定の名前。持ち分の印は、数や口座を直しても外れるので、分ける。
 * 分からない前の版の画面では、一緒に付く持ち分の印が出る
 */
const PLAN_ITEM = 'plan:';
export const planKey = (lotId: string): string => `${PLAN_ITEM}${lotId}`;
export const lotOfPlanKey = (key: string): string | undefined =>
  key.startsWith(PLAN_ITEM) ? key.slice(PLAN_ITEM.length) : undefined;

/** 入っている項目の名前。書類は、エージェントが渡した説明書だけを入れる */
export const enteredItems = (product: Items): string[] => [
  ...SINGLE_FIELDS.filter((name) => product[name] !== undefined),
  ...LIST_ITEMS.flatMap((item) =>
    // 前の版のための写しは、入れたものに数えない
    (item === 'trade'
      ? (product.trades ?? []).filter((trade) => !isSplitCopy(trade))
      : (product[LISTS[item]] ?? [])
    ).map(({ id }) => itemKey(item, id)),
  ),
  ...enteredQuotes(product).map(quoteKey),
  ...(product.balances ?? []).map(balanceKey),
  ...(manualSource(product) === undefined ? [] : [MANUAL_ITEM]),
];

/** ID ごとの並びの項目なら、その並び */
export const listOfKey = (key: string): ListItem | undefined =>
  LIST_ITEMS.find((name) => key.startsWith(itemKey(name, '')));

/** 名前の指す項目の値。`known` は、この版が知っている名前か */
export function itemValue(
  product: Items,
  key: string,
): { readonly known: boolean; readonly value?: unknown } {
  const field = SINGLE_FIELDS.find((name) => name === key);
  if (field) return { known: true, value: product[field] };
  const asked = askedKeyOf(key);
  if (asked !== undefined) return itemValue(product, asked);
  if (key === MANUAL_ITEM) return { known: true, value: manualSource(product) };
  if (key.startsWith(QUOTE_ITEM)) {
    return { known: true, value: product.quotes?.find((quote) => quoteKey(quote) === key) };
  }
  if (key.startsWith(BALANCE_ITEM)) {
    return { known: true, value: product.balances?.find((each) => balanceKey(each) === key) };
  }
  const planned = lotOfPlanKey(key);
  if (planned !== undefined) {
    const lot = product.lots?.find(({ id }) => id === planned);
    const { settlesNextDay, distribution } = product.asset ?? {};
    const { plans, reinvests } = lot ?? {};
    return { known: true, value: lot && { plans, reinvests, settlesNextDay, distribution } };
  }
  const item = listOfKey(key);
  if (item === undefined) return { known: false };
  const id = key.slice(itemKey(item, '').length);
  const list: readonly { readonly id: string }[] = product[LISTS[item]] ?? [];
  return { known: true, value: list.find((found) => found.id === id) };
}

/** 値が違う項目の名前。足したものも、空にしたか消したものも入る。確かめた時刻だけの違いは入れない */
export const changedItems = (before: Items, after: Items): string[] =>
  [...new Set([...enteredItems(before), ...enteredItems(after)])].filter(
    (key) => !isEqual(factsOf(itemValue(before, key).value), factsOf(itemValue(after, key).value)),
  );

/** 確かめた時刻と、公開の予定で、額にも数にも使わない、次の決算発表日 */
const NOT_FACTS = [
  ...['checkedAt', 'dividendsCheckedAt', 'benefitsCheckedAt', 'rateCheckedAt'],
  ...['earningsOn', 'earningsCheckedAt'],
];
/** 人に見てもらう中身 */
export function factsOf(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([name]) => !NOT_FACTS.includes(name)));
}
