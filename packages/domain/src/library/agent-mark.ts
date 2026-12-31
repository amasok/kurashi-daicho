import {
  askedKeyOf,
  askKey,
  balanceKey,
  changedItems,
  enteredItems,
  isRoutineKey,
  itemKey,
  LISTS,
  lotOfPlanKey,
  MANUAL_ITEM,
  manualSource,
  quoteKey,
  roundOfKey,
} from './items.ts';
import { droppedCareRecords } from './care-limit.ts';
import { isRoutinePaid } from './paid-dividend.ts';
import type { AgentMark, NewerProduct, Product } from './product.ts';
import { droppedDividendRecords, droppedPurchases, droppedStocks } from './purchase-limit.ts';
import { droppedDated, droppedQuotes } from './quote-limit.ts';

type Marked = Product | NewerProduct;

/**
 * だれのエージェントが、いつ書いたか。`by` がなければ、前の持ち主を残さない
 * @param by トークンの持ち主のアカウントの ID。共有の保管庫だけ
 */
function signed(mark: AgentMark, name: string, at: number, by: string | undefined): AgentMark {
  // 知らない項目は残す
  const others = Object.entries(mark).filter(([key]) => key !== 'by');
  const rest = Object.fromEntries(others) as unknown as Omit<AgentMark, 'by'>;
  return { ...rest, name, at, ...(by !== undefined && { by }) };
}

/** エージェントが新しく足した製品にする。入れた項目は、どれもまだ人が確かめていない */
export const addedByAgent = (product: Product, name: string, at: number, by?: string): Product => ({
  ...product,
  editedAt: at,
  agent: signed({ name, at, action: 'added', unchecked: enteredItems(product) }, name, at, by),
});

/**
 * エージェントが直したことにする。書き換えたか空にした項目を、まだ確かめていない項目に足す。
 * 前から残っているものは、そのまま残す。数の上限で外れた、買った記録・家にある量・やった記録・値段・残高・入った配当と、合計にまとめた給油・売買は、消したことにしない。印が増え続けるため
 * 人が入れた値段と残高を書き換えたら、確かめてもらう印も足す
 * @param others 値の違いからは分からない、確かめてもらう項目
 * @param routine 頼むたびに回る更新で書いたので、確かめてもらわない項目。前からある印は残す
 */
export function editedByAgent(
  before: Product,
  after: Product,
  name: string,
  at: number,
  by?: string,
  others: readonly string[] = [],
  routine: readonly string[] = [],
): Product {
  const dropped = [
    ...(after.fuelFolded ?? []).map(({ id }) => itemKey('fuel', id)),
    ...(after.tradeFolded ?? []).map(({ id }) => itemKey('trade', id)),
    ...(after.tradeFoldedIds ?? []).map((id) => itemKey('trade', id)),
    ...droppedPurchases(before, after).map(({ id }) => itemKey('purchase', id)),
    ...droppedStocks(before, after).map(({ id }) => itemKey('stock', id)),
    ...droppedCareRecords(before, after).map(({ id }) => itemKey('careLog', id)),
    ...droppedDividendRecords(before, after).map(({ id }) => itemKey('dividendLog', id)),
    ...droppedQuotes(before, after).map(quoteKey),
    ...droppedDated(before.balances, after.balances).map(balanceKey),
    ...goneRounds(before, after),
  ];
  const marked = uncheckedItems(before);
  const changed = changedItems(before, after).filter((key) => !routine.includes(key));
  const entered = enteredItems(before);
  const overwritten = changed.filter(
    (key) => isRoutineKey(key) && entered.includes(key) && !marked.includes(key),
  );
  const unchecked = [
    ...new Set([...marked, ...changed, ...overwritten.map(askKey), ...others]),
  ].filter((key) => !dropped.includes(askedKeyOf(key) ?? key));
  const mark: AgentMark = { ...before.agent, name, at, action: 'edited', unchecked };
  return withoutGoneManual({ ...after, editedAt: at, agent: signed(mark, name, at, by) });
}

/**
 * エージェントが「消したもの」に移す。中身は変えないので、`editedAt` も、まだ確かめていない項目もそのまま。
 * 印の日時を `deletedAt` と同じにして、だれが消したかを `deleterOf` で分かるようにする
 */
export function deletedByAgent(product: Product, name: string, at: number, by?: string): Product {
  const { agent } = product;
  // 戻したときに、足したエージェントの名前が「直した」に変わらないようにする
  const action = agent?.name === name && agent.by === by ? agent.action : 'edited';
  const mark: AgentMark = { ...agent, name, at, action, unchecked: uncheckedItems(product) };
  return { ...product, deletedAt: at, agent: signed(mark, name, at, by) };
}

/** 製品を消したエージェント。人が消したか、消していなければ undefined */
export const deleterOf = ({ agent, deletedAt }: Marked): AgentMark | undefined =>
  deletedAt !== undefined && agent?.at === deletedAt ? agent : undefined;

/** 最後に中身を書いたエージェント。その後に人が直すか確かめていれば undefined */
export const editorOf = ({ agent, editedAt }: Marked): AgentMark | undefined =>
  agent?.at === editedAt ? agent : undefined;

/** エージェントが入れて、まだ人が確かめていない項目の名前 */
export const uncheckedItems = ({ agent }: Pick<Marked, 'agent'>): readonly string[] =>
  agent?.unchecked ?? [];

/**
 * 人に確かめてもらう項目の名前。値段と残高は、確かめてもらう印 (`askKey`) が一緒にあるときだけ。
 * 前の版が付けた印にも効くように、記録を書くときではなく、見せるときに決める
 */
export const itemsToCheck = (marked: Pick<Marked, 'agent'>): readonly string[] => {
  const all = uncheckedItems(marked);
  return all.filter((key) => {
    const asked = askedKeyOf(key);
    // 前の版の画面で人が直すと、いつもの印だけが外れる
    return asked === undefined ? !isRoutineKey(key) : all.includes(asked);
  });
};

/** 持ち分がなくなって、もう確かめられない、再投資の回と、積立・再投資の設定の印 */
export const goneRounds = (
  marked: Pick<Marked, 'agent'>,
  { lots = [] }: Pick<Marked, 'lots'>,
): string[] =>
  uncheckedItems(marked).filter((key) => {
    const lotId = roundOfKey(key)?.lotId ?? lotOfPlanKey(key);
    return lotId !== undefined && !lots.some(({ id }) => id === lotId);
  });

/** 数の上限を超えると、古いものが外れる並び。給油は、合計にまとまるので入れない */
const LIMITED_LISTS = ['purchase', 'stock', 'careLog', 'dividendLog'] as const;

/**
 * 書くと、人が入れたか確かめた、買った記録・家にある量・やった記録・入った配当のどれかがなくなるか。印は、書く前の
 * 記録で見る。書いた後の印は、外れた記録の分をもう除いてある。「資産の更新」で入れたままの配当は、印がなくても
 * 人のものではない
 */
export const losesChecked = (before: Product, after: Product): boolean =>
  LIMITED_LISTS.some((item) => {
    const isRoutine = (id: string) =>
      item === 'dividendLog' &&
      (before.dividendLog ?? []).some((record) => record.id === id && isRoutinePaid(record));
    const left = new Set((after[LISTS[item]] ?? []).map(({ id }) => id));
    return (before[LISTS[item]] ?? []).some(
      ({ id }) =>
        !left.has(id) && !uncheckedItems(before).includes(itemKey(item, id)) && !isRoutine(id),
    );
  });

/** 人が、確かめてもらう項目を見た。見せていない値段と残高は、エージェントが入れたことが分かるように残す */
export const markSeen = (product: Product): Product => {
  const seen = itemsToCheck(product);
  return withUnchecked(product, (key) => isRoutineKey(key) && !seen.includes(askKey(key)));
};

/** どの項目も確かめたことにする。だれが登録したかは残す */
export const markChecked = (product: Product): Product => withUnchecked(product, () => false);

/** 人が直したか、外した項目だけを、確かめたことにする */
export const markItemChecked = (product: Product, key: string): Product =>
  withUnchecked(product, (other) => (askedKeyOf(other) ?? other) !== key);

/** 取ってきた説明書を人が消すか、別の説明書が付いたら、取得元を確かめてもらうことはもうない */
export const withoutGoneManual = (product: Product): Product =>
  uncheckedItems(product).includes(MANUAL_ITEM) && manualSource(product) === undefined
    ? markItemChecked(product, MANUAL_ITEM)
    : product;

function withUnchecked(product: Product, keeps: (key: string) => boolean): Product {
  const { agent } = product;
  if (!agent) return product;
  const marked: AgentMark = { ...agent, unchecked: agent.unchecked.filter(keeps) };
  return { ...product, agent: marked };
}
