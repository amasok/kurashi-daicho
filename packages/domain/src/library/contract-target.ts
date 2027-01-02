import { markItemChecked } from './agent-mark.ts';
import { without } from './entries.ts';
import { itemKey } from './items.ts';
import { accepts, type Kind, kindOf } from './kinds.ts';
import { MAX_TARGETS, type NewerProduct, type Product } from './product.ts';

// 契約の対象 (docs/contract-targets.md)。契約の側にだけ置き、対象の名前は、出すときに対象の記録から読む

type AnyProduct = Product | NewerProduct;

/** 契約の対象になれる種類 */
export const TARGET_KINDS = ['product', 'car', 'home'] as const satisfies readonly Kind[];

/** 契約の対象になれる種類か。消してあるかは見ない */
export const canBeTarget = (product: Pick<AnyProduct, 'kind'>): boolean =>
  TARGET_KINDS.some((kind) => kind === kindOf(product));

/** 付いている対象の ID。記録の順。契約でなければ空 */
export const targetIdsOf = (product: Pick<AnyProduct, 'kind' | 'targets'>): readonly string[] =>
  accepts(kindOf(product), 'targets') ? (product.targets ?? []).map(({ id }) => id) : [];

/** その対象の契約か。解約したものも入る */
export const isContractOf = (
  product: Pick<AnyProduct, 'kind' | 'targets'>,
  targetId: string,
): boolean => targetIdsOf(product).includes(targetId);

/**
 * 対象を足すか外す。もう付いているものは足さず、付いていないものは外さない。外したものは、確かめたことにする。
 * 2 台の分をまとめて上限を超えていても、減らすことはできる
 * @returns 何も変わらなければ、渡した記録のまま
 */
export function changeTargets(
  product: Product,
  {
    add = [],
    remove = [],
  }: { readonly add?: readonly string[]; readonly remove?: readonly string[] },
  now: number,
): Product | 'not-contract' | 'too-many-targets' {
  if (!accepts(kindOf(product), 'targets')) return 'not-contract';
  const before = product.targets ?? [];
  const kept = before.filter(({ id }) => !remove.includes(id));
  const added = [...new Set(add)].filter((id) => !kept.some((target) => target.id === id));
  if (added.length === 0 && kept.length === before.length) return product;
  const targets = [...kept, ...added.map((id) => ({ id }))];
  if (targets.length > MAX_TARGETS && targets.length > before.length) return 'too-many-targets';
  const marked = remove.reduce((each, id) => markItemChecked(each, itemKey('target', id)), product);
  return {
    ...without(marked, ['targets']),
    ...(targets.length > 0 && { targets }),
    editedAt: now,
  };
}

/**
 * 契約の名前に、対象を添える。「遠隔操作アプリ（ファミリーカー ほか 1 件）」
 * @param first 消していない対象のうち、記録の順ではじめのもの。なければ、契約の名前だけ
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
