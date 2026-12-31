import type { Currency } from '../currency/index.ts';
import { type AssetType, isCash, isMmf, keepsBalance } from './asset.ts';
import type { Asset, HistoryEntry, NewerProduct, Payment, Product } from './product.ts';

// 額の通貨と、記録の `format` (docs/assets.md の「ドル建ての記録」、docs/usd-contracts.md)。資産の通貨は銘柄に 1 つで、
// 値段・買値・売買・配当は、どれもその通貨で読む。続く支払いの通貨は、金額の記録に 1 つずつ付ける

/** 1 つだった「海外株・ETF」を分けた、2 つの種類 */
export const FOREIGN_TYPES = ['stock-foreign', 'etf'] as const satisfies readonly AssetType[];
export type ForeignType = (typeof FOREIGN_TYPES)[number];

/** 通貨を選べる種類か */
export const takesCurrency = ({ type }: Pick<Asset, 'type'>): boolean =>
  keepsBalance({ type }) || FOREIGN_TYPES.some((each) => each === type);

/** 額を読む通貨。知らない通貨か、選べない種類に入っていれば undefined で、円とみなさない */
export const currencyOf = (
  asset: Pick<Asset, 'type' | 'currency'> | undefined,
): Currency | undefined =>
  asset?.currency === undefined
    ? 'jpy'
    : asset.currency === 'usd' && takesCurrency(asset)
      ? 'usd'
      : undefined;
export const isDollar = (asset: Pick<Asset, 'type' | 'currency'> | undefined): boolean =>
  currencyOf(asset) === 'usd';

/**
 * 額を円と読ませて直させないために、ドルがあるときだけ上げる。4 はドルの支払い。ドル建ての資産しか知らない
 * v0.6.0 も、「新しい記録」として読むだけにする。3 は値段の記録 (`price-sheet.ts`) が使っている。
 * 5 は現金・預金。前の版の画面が、持ち分のない資産とみなして、株などに替えたり、持ち分を足したりしないようにする。
 * ドルの口座も 5 のまま。円の口座しか知らない v0.8.0 は、`currency` のある現金・預金を直せる記録として読まない。
 * 6 は MMF。v0.9.0 までの画面が、持ち分と値段のある、知らない種類とみなして直さないようにする
 */
export const formatOf = ({
  asset,
  history = [],
}: Pick<Product, 'asset' | 'history'>): Product['format'] =>
  balanceFormat(asset) ??
  (history.some(({ currency }) => currency !== undefined)
    ? 4
    : asset?.currency === undefined
      ? 1
      : 2);
/** 残高で持つ種類の `format`。種類と必ず組になる */
const balanceFormat = (asset: Pick<Asset, 'type'> | undefined): 5 | 6 | undefined =>
  isCash(asset) ? 5 : isMmf(asset) ? 6 : undefined;
/** 中身に合わせて `format` を付け直す。ドルをやめれば、前の版でも読める形に戻る */
export const withFormat = (product: Product): Product => {
  const format = formatOf(product);
  return format === product.format ? product : { ...product, format };
};

/**
 * この版で直せる記録か。`format` が 2 でも、ドル建ての資産でなければ、この版の知らない使い方なので、直さない。
 * 4 は、記録の一部だけを渡されることがあるので、ドルが 1 つもなくても読む
 */
export function isKnownFormat(product: Product | NewerProduct): product is Product {
  const { asset, history = [], format } = product;
  if (currencyOf(asset) === undefined) return false;
  const own = balanceFormat(asset);
  if (own === undefined ? format === 5 || format === 6 : format !== own) return false;
  return format === 4
    ? history.every(({ currency }) => currency === undefined || currency === 'usd')
    : history.every(({ currency }) => currency === undefined) &&
        (own !== undefined || format === (isDollar(asset) ? 2 : 1));
}

/** ドルの支払いを入れられる種類か。契約だけ */
export const takesDollarPayments = ({ kind }: Pick<Product, 'kind'>): boolean =>
  kind === 'contract';

/** その支払いに、ドルの金額が 1 つでもある */
export const hasDollars = (
  { history = [] }: Pick<Product, 'history'>,
  paymentId: string,
): boolean => history.some((entry) => entry.paymentId === paymentId && isInUsd(entry));
export const isInUsd = ({ currency }: Pick<HistoryEntry, 'currency'>): boolean =>
  currency === 'usd';

/** ドルの金額を、契約でないものか、ローンの返済に入れた */
export type DollarProblem = 'dollar-kind' | 'dollar-loan';

/**
 * 変えた後に、入れられないドルの金額が増えたか。前からの重なりで入っているものは、直せるように断らない。
 * ローンの計算は円だけなので、ドルの金額と同じ支払いには入れない
 */
export function dollarProblem(
  product: Pick<Product, 'kind' | 'payments' | 'history'>,
  before: Pick<Product, 'payments' | 'history'> = {},
): DollarProblem | undefined {
  const hasAny = ({ history = [] }: Pick<Product, 'history'>) => history.some(isInUsd);
  if (!takesDollarPayments(product) && hasAny(product) && !hasAny(before)) return 'dollar-kind';
  const mixed = (each: Pick<Product, 'payments' | 'history'>) =>
    (each.payments ?? [])
      .filter(({ id, loan }: Payment) => loan !== undefined && hasDollars(each, id))
      .map(({ id }) => id);
  const known = mixed(before);
  return mixed(product).some((id) => !known.includes(id)) ? 'dollar-loan' : undefined;
}
