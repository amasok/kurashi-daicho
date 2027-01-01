import { withAssetConfirmed } from './agent-before.ts';
import { markItemChecked, uncheckedItems } from './agent-mark.ts';
import { isHolding, isUnitPrice } from './asset.ts';
import { isDollar } from './currency.ts';
import { holdDayOf, isDividendAmount, isMonth, paysDividends, plansDividends } from './dividend.ts';
import { without } from './entries.ts';
import { isPrice } from './estimate.ts';
import { itemKey, listOfKey } from './items.ts';
import {
  type Asset,
  type Dividend,
  type DividendRecord,
  MAX_DIVIDENDS,
  MAX_PAYOUT_RATIO,
  type Product,
} from './product.ts';
import { dividendRecordsWithin } from './purchase-limit.ts';
import { sized } from './record-input.ts';
import { shortHash } from './short-hash.ts';

// 配当の予定・実際に入った額・高配当の印を、足す・直す・消す (docs/assets.md の A-3)。知らない項目は残し、
// 前から入っている範囲を外れた値は、断らない

/** `id` を省いたら、新しく足す。`holdUntil` と `notice` は、省いたらなくす */
export type DividendInput = Pick<Dividend, 'amount' | 'month'> & {
  readonly [Name in 'id' | 'holdUntil' | 'notice']?: Dividend[Name] | undefined;
};
export type DividendRecordInput = Omit<DividendRecord, 'received'> & {
  readonly received?: number | undefined;
};
export interface DividendPlan {
  readonly dividends: readonly DividendInput[];
  /** 配当性向 (%)。省いたら、なくす */
  readonly payoutRatio?: number | undefined;
}

export type DividendProblem =
  /** 種類か、値の決まりに合わない */
  | 'invalid'
  /** 足す ID がもうあるか、直すものがない */
  | 'changed'
  /** 予定の数の上限 */
  | 'too-many'
  /** 入った額の記録がいっぱいで、足しても、すぐに外れる古い日付 */
  | 'too-old'
  /** 記録の大きさの上限を超える */
  | 'too-large';

export const isPayoutRatio = (ratio: number | undefined): ratio is number =>
  isHolding(ratio) && ratio <= MAX_PAYOUT_RATIO;

/**
 * 1 年分の予定を、まとめて入れ替える。渡さなかったものは消える。どれも、いま確かめたことにする
 */
export function setDividends(
  product: Product,
  { dividends: inputs, payoutRatio }: DividendPlan,
  now: number,
): Product | DividendProblem {
  const { asset, dividends: before = [] } = product;
  if (!plansDividends(product)) return 'invalid';
  if (inputs.length > Math.max(MAX_DIVIDENDS, before.length)) return 'too-many';
  const given = inputs.flatMap(({ id }) => (id === undefined ? [] : [id]));
  if (given.some((id) => !before.some((each) => each.id === id))) return 'changed';
  if (new Set(given).size < given.length) return 'invalid';
  const isRatio =
    payoutRatio === undefined || isPayoutRatio(payoutRatio) || payoutRatio === asset?.payoutRatio;
  if (!isRatio || (payoutRatio !== undefined && !asset)) return 'invalid';

  const next: Dividend[] = [];
  /** 消したものの ID も避ける。ほかの端末が、その予定を直しているかもしれないため */
  const taken = before.map(({ id }) => id);
  for (const input of inputs) {
    const found = before.find(({ id }) => id === input.id);
    if (!isUsable(input, found)) return 'invalid';
    const { amount, month, holdUntil, notice } = input;
    const id = found?.id ?? dividendIdOf(taken, month);
    taken.push(id);
    next.push({
      ...without(found ?? {}, ['holdUntil', 'notice']),
      ...{ id, amount, month },
      ...(holdUntil !== undefined && { holdUntil }),
      ...(notice && { notice }),
      checkedAt: now,
    });
  }
  // 1 年分をまとめて決めるので、エージェントが消した回も、もう確かめてある
  const planned = uncheckedItems(product).filter((key) => listOfKey(key) === 'dividend');
  const marked = planned.reduce(
    markItemChecked,
    asset?.payoutRatio === payoutRatio ? product : markItemChecked(product, 'asset'),
  );
  return sized(product, {
    ...without(marked, ['dividends']),
    ...(next.length > 0 && { dividends: next }),
    ...(asset && {
      asset: {
        ...without(asset, ['payoutRatio', 'dividendsCheckedAt']),
        ...(payoutRatio !== undefined && { payoutRatio }),
        // 配当のない銘柄も、確かめたことが分かるようにする
        ...(next.length === 0 && { dividendsCheckedAt: now }),
      },
    }),
    editedAt: now,
  });
}

const isUsable = (
  { amount, month, holdUntil }: DividendInput,
  found: Dividend | undefined,
): boolean =>
  (isDividendAmount(amount) || amount === found?.amount) &&
  (isMonth(month) || month === found?.month) &&
  (holdUntil === undefined || holdDayOf(holdUntil) !== undefined || holdUntil === found?.holdUntil);

/**
 * 予定の ID。乱数にせず、入るころの月で決める。2 台で同じ予定を入れたときに、両方が残って配当が倍に
 * なるのを防ぐ。中身が違えば、重なりとして選んでもらう
 */
function dividendIdOf(taken: readonly string[], month: number): string {
  for (let turn = 0; ; turn += 1) {
    const id = shortHash(`dividend ${String(month)} ${String(turn)}`);
    if (!taken.includes(id)) return id;
  }
}

/** 実際に入った額を足す。上限を超えるなら、いちばん古いものを外す */
export function addDividendRecord(
  product: Product,
  input: DividendRecordInput,
  now: number,
): Product | DividendProblem {
  const { dividendLog = [] } = product;
  if (!paysDividends(product)) return 'invalid';
  if (dividendLog.some(({ id }) => id === input.id)) return 'changed';
  const record = toRecord(product, input, undefined);
  if (!record) return 'invalid';
  const kept = dividendRecordsWithin([...dividendLog, record], product, product);
  if (!kept.includes(record)) return 'too-old';
  const marked = dividendLog
    .filter((each) => !kept.includes(each))
    .reduce((each, { id }) => markItemChecked(each, itemKey('dividendLog', id)), product);
  return sized(product, withLog(marked, kept, now));
}

export function replaceDividendRecord(
  product: Product,
  input: DividendRecordInput,
  now: number,
): Product | DividendProblem {
  const { dividendLog = [] } = product;
  const found = dividendLog.find(({ id }) => id === input.id);
  if (!found) return 'changed';
  const record = toRecord(product, input, found);
  if (!record) return 'invalid';
  const replaced = { ...without(found, ['received']), ...record };
  return sized(
    product,
    withLog(
      markItemChecked(product, itemKey('dividendLog', input.id)),
      dividendLog.map((each) => (each === found ? replaced : each)),
      now,
    ),
  );
}

export const removeDividendRecord = (product: Product, id: string, now: number): Product =>
  withLog(
    markItemChecked(product, itemKey('dividendLog', id)),
    (product.dividendLog ?? []).filter((record) => record.id !== id),
    now,
  );

/** 手取りの合計として使えるか。円は整数だけ。ドルは小数も入る */
export const isReceived = (asset: Asset | undefined, received: number | undefined): boolean =>
  isDollar(asset) ? isUnitPrice(received) : isPrice(received);

/** @returns 決まりに合わなければ undefined */
function toRecord(
  { asset }: Pick<Product, 'asset'>,
  { id, on, amount, received }: DividendRecordInput,
  found: DividendRecord | undefined,
): DividendRecord | undefined {
  if (
    !(isDividendAmount(amount) || amount === found?.amount) ||
    !(received === undefined || isReceived(asset, received) || received === found?.received)
  ) {
    return undefined;
  }
  return { id, on, amount, ...(received !== undefined && { received }) };
}

/** 1 つもなくなったら、項目ごと外す */
const withLog = (
  product: Product,
  dividendLog: readonly DividendRecord[],
  editedAt: number,
): Product => ({
  ...without(product, ['dividendLog']),
  ...(dividendLog.length > 0 && { dividendLog }),
  editedAt,
});

/**
 * 高配当の印を付けるか、外す。変わらなければ、そのまま返す。銘柄のほかの項目を見て確かめたわけでは
 * ないので、エージェントの印は残す
 */
export function withHighDividend(
  product: Product,
  isHigh: boolean,
  now: number,
): Product | 'invalid' | 'too-large' {
  const { asset } = product;
  if (!asset || !plansDividends(product)) return 'invalid';
  if ((asset.highDividend ?? false) === isHigh) return product;
  const marked = (each: Asset): Asset => ({
    ...without(each, ['highDividend']),
    ...(isHigh && { highDividend: true }),
  });
  return sized(product, {
    ...withAssetConfirmed(product, marked),
    asset: marked(asset),
    editedAt: now,
  });
}
