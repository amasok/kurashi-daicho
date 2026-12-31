import { dollarAmountInYen, inCents, isMmf, ratioOf } from './asset.ts';
import { balancesOf, isBalance } from './balance.ts';
import type { CalendarDate } from './calendar-date.ts';
import { currencyOf, isDollar } from './currency.ts';
import { afterTax, isDividendAmount } from './dividend.ts';
import { isReceived } from './dividend-record.ts';
import { isPaidYen } from './mmf-record.ts';
import type { Asset, DividendRecord, NewerProduct, Product } from './product.ts';

// MMF の、円での取得額 (docs/assets.md の「MMF」)。再投資された分配金は、受け取ったときに税が済んでいるので、
// 取得額に足す。足さないと、売ったときの税の目安に、もう 1 度入る

export type MmfCost =
  /** 円で払った額を入れていない */
  | { readonly state: 'none' }
  | { readonly state: 'known'; readonly yen: number }
  /** 払った額を入れた後に、分配金の記録では説明できない額だけ、残高が変わった。いまの残高の取得額は分からない */
  | { readonly state: 'moved' }
  /** 足す分配金の、入った日のレートが分からない */
  | { readonly state: 'rate'; readonly on: CalendarDate };

const MOVED: MmfCost = { state: 'moved' };
/** 手取りの記録がなく、税引き後の目安で足したとき、1 件につき許すずれ (円かセント)。証券会社の端数の扱いとの違い */
const ESTIMATE_SLACK = 2;

interface Reinvested {
  readonly on: CalendarDate;
  /** 税引き後。円かセント */
  readonly net: number;
  readonly slack: number;
}

/**
 * 入れた額に、その日より後の分配金の手取りを、入った日のレートで円にして足す。いまの残高が、入れたときの残高と
 * 分配金の合計に合うときだけ返す
 * @param senOn その日の 1 ドルの銭。ドルの口座だけに使う
 */
export function mmfCost(
  product: Pick<Product | NewerProduct, 'asset' | 'balances' | 'dividendLog'>,
  today: CalendarDate,
  senOn: (on: CalendarDate) => number | undefined,
): MmfCost {
  const { asset, dividendLog = [] } = product;
  const paid = asset?.paid;
  if (!isMmf(asset) || !paid) return { state: 'none' };
  const balances = balancesOf(product, today);
  const last = balances.at(-1);
  const then = balances.find(({ on }) => on === paid.on);
  if (!last || last.on < paid.on || (then && then.amount !== paid.balance)) return MOVED;
  if (!isPaidYen(paid.yen) || !isBalance(paid.balance, currencyOf(asset))) return MOVED;

  const grown = unitsOf(asset, last.amount) - unitsOf(asset, paid.balance);
  const since = dividendLog.filter(({ on }) => on > paid.on && on <= last.on);
  const all = since.flatMap((record) => reinvestedOf(asset, record) ?? []);
  if (all.length < since.length) return MOVED;
  const added = [
    all,
    // 残高を確かめた後の、同じ日に入ったのかもしれない
    all.filter(({ on }) => on < last.on),
    // 再投資せずに、別の口座で受け取っている
    [],
  ].find((each) => Math.abs(grown - sum(each, 'net')) <= sum(each, 'slack'));
  if (!added) return MOVED;

  let { yen } = paid;
  for (const { on, net } of added) {
    const more = isDollar(asset) ? dollarAmountInYen(net / 100, senOn(on)) : net;
    if (more === undefined) return { state: 'rate', on };
    yen += more;
  }
  return { state: 'known', yen };
}

const sum = (all: readonly Reinvested[], name: 'net' | 'slack'): number =>
  all.reduce((total, each) => total + each[name], 0);

/** 小数の計算のずれを出さないように、ドルはセントにする */
const unitsOf = (asset: Asset | undefined, amount: number): number =>
  isDollar(asset) ? Math.round(amount * 100) : amount;

function reinvestedOf(
  asset: Asset,
  { on, amount, received }: DividendRecord,
): Reinvested | undefined {
  if (received !== undefined) {
    return isReceived(asset, received)
      ? { on, net: unitsOf(asset, received), slack: 0 }
      : undefined;
  }
  if (!isDividendAmount(amount)) return undefined;
  const cents = isDollar(asset) ? inCents(ratioOf([amount], [])) : Math.round(amount);
  return cents === undefined
    ? undefined
    : { on, net: afterTax(cents, asset, {}), slack: ESTIMATE_SLACK };
}
