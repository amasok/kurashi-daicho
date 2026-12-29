import {
  type DividendRecord,
  MAX_DIVIDEND_RECORDS,
  MAX_PURCHASES,
  MAX_STOCKS,
  type Product,
  type Purchase,
  type Stock,
} from './product.ts';

// 買った記録と家にある量と、実際に入った配当は、数の上限を超えたら、古いものから外す。外したことは、記録に残さない

type WithPurchases = Pick<Product, 'purchases'>;
type WithStocks = Pick<Product, 'stocks'>;
type WithDividends = Pick<Product, 'dividendLog'>;
type Dated = Pick<Purchase, 'id' | 'on'>;

/** いちばん古いもの。同じ日なら、ID が小さいもの。並びの順では決めない。端末ごとに違うことがあるため */
export const oldestOf = <T extends Dated>(items: readonly T[]): T | undefined =>
  items.reduce<T | undefined>(
    (oldest, each) =>
      oldest && (oldest.on < each.on || (oldest.on === each.on && oldest.id < each.id))
        ? oldest
        : each,
    undefined,
  );

/**
 * 2 台の分をまとめて上限を超えたら、古いものから外す。新しい画面が上限を上げていて、片方がもう超えて
 * いれば、その数までは残す
 */
export const withinLimit = (
  purchases: readonly Purchase[],
  mine: WithPurchases,
  theirs: WithPurchases,
): readonly Purchase[] => newest(purchases, MAX_PURCHASES, mine.purchases, theirs.purchases);

/** 家にある量も、同じ決まりで外す */
export const stocksWithin = (
  stocks: readonly Stock[],
  mine: WithStocks,
  theirs: WithStocks,
): readonly Stock[] => newest(stocks, MAX_STOCKS, mine.stocks, theirs.stocks);

/** 実際に入った配当も、同じ決まりで外す */
export const dividendRecordsWithin = (
  records: readonly DividendRecord[],
  mine: WithDividends,
  theirs: WithDividends,
): readonly DividendRecord[] =>
  newest(records, MAX_DIVIDEND_RECORDS, mine.dividendLog, theirs.dividendLog);

function newest<T extends Dated>(
  items: readonly T[],
  max: number,
  mine: readonly T[] = [],
  theirs: readonly T[] = [],
): readonly T[] {
  const limit = Math.max(max, mine.length, theirs.length);
  let kept = items;
  while (kept.length > limit) {
    const oldest = oldestOf(kept);
    kept = kept.filter((each) => each !== oldest);
  }
  return kept;
}

/** 上限のために外れたもの。数が減っているか、いっぱいでなければ、人かエージェントが消したもの */
export const droppedPurchases = (before: WithPurchases, after: WithPurchases): Purchase[] =>
  dropped(MAX_PURCHASES, before.purchases, after.purchases);

export const droppedStocks = (before: WithStocks, after: WithStocks): Stock[] =>
  dropped(MAX_STOCKS, before.stocks, after.stocks);

export const droppedDividendRecords = (
  before: WithDividends,
  after: WithDividends,
): DividendRecord[] => dropped(MAX_DIVIDEND_RECORDS, before.dividendLog, after.dividendLog);

function dropped<T extends Dated>(
  max: number,
  before: readonly T[] = [],
  left: readonly T[] = [],
): T[] {
  const oldest = oldestOf(left);
  if (!oldest || left.length < Math.max(max, before.length)) return [];
  const ids = new Set(left.map(({ id }) => id));
  return before.filter(({ id, on }) => !ids.has(id) && on <= oldest.on);
}
