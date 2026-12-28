import { MAX_PURCHASES, type Product, type Purchase } from './product.ts';

// 買った記録は、数の上限を超えたら、古いものから外す。外したことは、記録に残さない

type WithPurchases = Pick<Product, 'purchases'>;

/** いちばん古いもの。同じ日なら、ID が小さいもの。並びの順では決めない。端末ごとに違うことがあるため */
export const oldestOf = (purchases: readonly Purchase[]): Purchase | undefined =>
  purchases.reduce<Purchase | undefined>(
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
export function withinLimit(
  purchases: readonly Purchase[],
  mine: WithPurchases,
  theirs: WithPurchases,
): readonly Purchase[] {
  const limit = Math.max(MAX_PURCHASES, mine.purchases?.length ?? 0, theirs.purchases?.length ?? 0);
  let kept = purchases;
  while (kept.length > limit) {
    const oldest = oldestOf(kept);
    kept = kept.filter((each) => each !== oldest);
  }
  return kept;
}

/** 上限のために外れたもの。数が減っているか、いっぱいでなければ、人かエージェントが消したもの */
export function droppedPurchases(before: WithPurchases, after: WithPurchases): Purchase[] {
  const left = after.purchases ?? [];
  const oldest = oldestOf(left);
  const { purchases = [] } = before;
  if (!oldest || left.length < Math.max(MAX_PURCHASES, purchases.length)) return [];
  const ids = new Set(left.map(({ id }) => id));
  return purchases.filter(({ id, on }) => !ids.has(id) && on <= oldest.on);
}
