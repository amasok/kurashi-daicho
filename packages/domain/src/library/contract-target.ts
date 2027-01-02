import { withBeforeId } from './agent-before.ts';
import { markItemChecked, uncheckedItems } from './agent-mark.ts';
import { without } from './entries.ts';
import { itemKey, listOfKey } from './items.ts';
import { accepts, type Kind, kindOf } from './kinds.ts';
import { type ContractTarget, MAX_TARGETS, type NewerProduct, type Product } from './product.ts';

// 契約と消耗品の対象 (docs/contract-targets.md)。付ける側にだけ置き、対象の名前は、出すときに対象の記録から読む

type AnyProduct = Product | NewerProduct;

/** ひも付ける側の種類ごとの、対象になれる種類 */
export const TARGET_KINDS = {
  contract: ['product', 'car', 'home', 'person'],
  supply: ['product', 'car', 'home'],
} as const satisfies Partial<Record<Kind, readonly Kind[]>>;
/** 対象を付けられる種類 */
export type LinkingKind = keyof typeof TARGET_KINDS;
const LINKING_KINDS = Object.keys(TARGET_KINDS) as LinkingKind[];

/** この記録を対象にできる種類。「関連する契約」と「使う消耗品」を出すかを決める。消してあるかは見ない */
export const linkingKindsOf = (target: Pick<AnyProduct, 'kind'>): readonly LinkingKind[] =>
  LINKING_KINDS.filter((kind) => canBeTargetOf(kind, target));

/** `from` の種類の記録の、対象になれるか。消してあるかは見ない */
export const canBeTargetOf = (from: Kind, target: Pick<AnyProduct, 'kind'>): boolean =>
  LINKING_KINDS.some(
    (kind) => kind === from && TARGET_KINDS[kind].some((each) => each === kindOf(target)),
  );

/** `targets` に入れる形。人だけ、種類も入れる。必ずこれで作る */
export const targetOf = (id: string, target: Pick<AnyProduct, 'kind'>): ContractTarget =>
  kindOf(target) === 'person' ? { id, kind: 'person' } : { id };

/** 人を指す対象か。対象の記録を開かなくても分かる */
export const isPersonTarget = ({ kind }: ContractTarget): boolean => kind === 'person';

/** 付いている対象の ID。記録の順。付けられない種類なら空 */
export const targetIdsOf = (product: Pick<AnyProduct, 'kind' | 'targets'>): readonly string[] =>
  accepts(kindOf(product), 'targets') ? (product.targets ?? []).map(({ id }) => id) : [];

/** その対象の契約か消耗品か。解約したものと、買わなくなったものも入る */
export const isLinkedTo = (
  product: Pick<AnyProduct, 'kind' | 'targets'>,
  targetId: string,
): boolean => targetIdsOf(product).includes(targetId);

/**
 * 対象を足すか外す。もう付いているものは足さず、付いていないものは外さない。外したものは、確かめたことにする。
 * 2 台の分をまとめて上限を超えていても、減らすことはできる。対象になれる種類かは、`canBeTargetOf` で先に確かめる
 * @param add `targetOf` で作ったもの
 * @returns 何も変わらなければ、渡した記録のまま
 */
export function changeTargets(
  product: Product,
  {
    add = [],
    remove = [],
  }: { readonly add?: readonly ContractTarget[]; readonly remove?: readonly string[] },
  now: number,
): Product | 'not-linkable' | 'too-many-targets' {
  if (!accepts(kindOf(product), 'targets')) return 'not-linkable';
  const before = product.targets ?? [];
  const kept = before.filter(({ id }) => !remove.includes(id));
  const added = [...new Map(add.map((target) => [target.id, target])).values()].filter(
    ({ id }) => !kept.some((target) => target.id === id),
  );
  if (added.length === 0 && kept.length === before.length) return product;
  const targets = [...kept, ...added];
  if (targets.length > MAX_TARGETS && targets.length > before.length) return 'too-many-targets';
  const marked = remove.reduce((each, id) => markItemChecked(each, itemKey('target', id)), product);
  return {
    ...without(marked, ['targets']),
    ...(targets.length > 0 && { targets }),
    editedAt: now,
  };
}

/**
 * 別の保管庫へ移すとき、対象の ID を付け替える。付け替える先のないものは外す。人が直したのではないので、
 * `editedAt` は変えない。エージェントの印と前の内容が指す ID も、一緒に替える
 * @param arrivedAt 移した先の対象。`targetOf` で作ったもの。なければ undefined
 * @returns 何も変わらなければ、渡した記録のまま
 */
export function carryTargets(
  product: Product,
  arrivedAt: (id: string) => ContractTarget | undefined,
): Product {
  if (!accepts(kindOf(product), 'targets')) return product;
  const before = product.targets ?? [];
  // エージェントが外して、まだ確かめていないものも入れる。戻したときに、前の保管庫の ID が付かないように
  const marked = uncheckedItems(product).flatMap((key) =>
    listOfKey(key) === 'target' ? [key.slice(key.indexOf(':') + 1)] : [],
  );
  const ids = [...new Set([...before.map(({ id }) => id), ...marked])];
  const arrived = new Map(ids.map((id) => [id, arrivedAt(id)]));
  if (ids.every((id) => arrived.get(id)?.id === id)) return product;
  const carried = ids.reduce((each, id) => {
    const to = arrived.get(id);
    if (!to) return markItemChecked(each, itemKey('target', id));
    if (!each.agent || to.id === id) return each;
    const [old, fresh] = [itemKey('target', id), itemKey('target', to.id)];
    const unchecked = each.agent.unchecked.map((key) => (key === old ? fresh : key));
    const mark = withBeforeId(each.agent, 'target', id, to.id);
    return { ...each, agent: { ...mark, unchecked: [...new Set(unchecked)] } };
  }, product);
  const targets = new Map(
    before.flatMap((target) => {
      const to = arrived.get(target.id);
      return to ? [[to.id, to.id === target.id ? target : to] as const] : [];
    }),
  );
  return {
    ...without(carried, ['targets']),
    ...(targets.size > 0 && { targets: [...targets.values()] }),
  };
}

/**
 * 契約か消耗品の名前に、対象を添える。「遠隔操作アプリ（ファミリーカー ほか 1 件）」
 * @param first 消していない対象のうち、記録の順ではじめのもの。なければ、渡した名前だけ
 * @param others そのほかの、消していない対象の数
 */
export function nameWithTarget(
  name: string,
  first: Pick<AnyProduct, 'name' | 'nickname'> | undefined,
  others = 0,
): string {
  if (!first) return name;
  const rest = others > 0 ? ` ほか ${String(others)} 件` : '';
  return `${name}（${first.nickname ?? first.name}${rest}）`;
}
