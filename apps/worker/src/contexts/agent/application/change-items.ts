import { isEqual, sameToAgent } from '@torisetsu/domain/library';

// ID のある並びを、渡された所だけ直す

/** 値が undefined の項目をなくす。残すと、中身を比べたときに違うものになる */
export const compact = (value: object): object =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));

/** 1 つもなくなれば、項目ごとなくす。はじめから空の並びなら、そのままにする */
export const listOrNone = <Item>(
  after: readonly Item[],
  before: readonly Item[] | undefined,
): readonly Item[] | undefined => (after.length > 0 || before?.length === 0 ? after : undefined);

/**
 * 渡したものだけを変え、残りは並びの順番も変えない。同じ中身のものが前からあれば、足さない。
 * 応答が届かずに送り直したものを、「変わりなし」にするため。1 度に同じものを 2 つ渡されたら、2 つにする
 * @param itemOf `found` に重ねる。新しく足すときは undefined。なくす項目は、値を undefined にして返す
 * @returns 直すものが見つからなければ undefined
 */
export function changeItems<
  Item extends { readonly id: string },
  Change extends { id?: string | undefined },
>(
  items: readonly Item[],
  changes: readonly Change[] = [],
  removed: readonly string[] = [],
  itemOf: (id: string, change: Change, found?: Item) => Item,
): readonly Item[] | undefined {
  const kept = items.filter(({ id }) => !removed.includes(id));
  for (const change of changes) {
    if (change.id === undefined) continue;
    const index = kept.findIndex(({ id }) => id === change.id);
    const found = kept[index];
    if (!found) return undefined;
    kept[index] = compact(itemOf(found.id, change, found)) as Item;
  }
  // 足すものは、直した後の中身と比べる。直す前と同じ中身のものを足しても、落とさないように
  const unmatched = [...kept];
  for (const change of changes) {
    if (change.id !== undefined) continue;
    const same = unmatched.findIndex((found) => isSubset(itemOf(found.id, change), found));
    if (same >= 0) unmatched.splice(same, 1);
    else kept.push(compact(itemOf(crypto.randomUUID(), change)) as Item);
  }
  return kept;
}

/** `part` の項目が、どれも `whole` と同じ値か。知らない項目は `whole` にだけあってもよい */
const isSubset = (part: object, whole: object): boolean =>
  Object.entries(part).every(([name, value]) => {
    const held = (whole as Record<string, unknown>)[name];
    return sameToAgent(value, held) === held || isEqual(value, held);
  });
