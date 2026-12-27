import { enteredItems } from './items.ts';
import type { AgentMark, NewerProduct, Product } from './product.ts';

type Marked = Product | NewerProduct;

/** エージェントが新しく足した製品にする。入れた項目は、どれもまだ人が確かめていない */
export const addedByAgent = (product: Product, name: string, at: number): Product => ({
  ...product,
  editedAt: at,
  agent: { name, at, action: 'added', unchecked: enteredItems(product) },
});

/** エージェントが入れて、まだ人が確かめていない項目の名前 */
export const uncheckedItems = ({ agent }: Pick<Marked, 'agent'>): readonly string[] =>
  agent?.unchecked ?? [];

/** 人が確かめた。だれが登録したかは残す */
export const markChecked = (product: Product): Product => withUnchecked(product, () => false);

/** 人が直したか、外した項目だけを、確かめたことにする */
export const markItemChecked = (product: Product, key: string): Product =>
  withUnchecked(product, (other) => other !== key);

function withUnchecked(product: Product, keeps: (key: string) => boolean): Product {
  const { agent } = product;
  if (!agent) return product;
  const marked: AgentMark = { ...agent, unchecked: agent.unchecked.filter(keeps) };
  return { ...product, agent: marked };
}
