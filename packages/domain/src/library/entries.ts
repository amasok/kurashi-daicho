import { markItemChecked } from './agent-mark.ts';
import { withFormat } from './currency.ts';
import { hidesShown, twinsOf } from './history.ts';
import { itemKey, type ListItem, LISTS } from './items.ts';
import {
  type Deadline,
  type HistoryEntry,
  MAX_DEADLINES,
  MAX_HISTORY,
  MAX_PAYMENTS,
  type Payment,
  type Product,
  type Warranty,
} from './product.ts';

// 期限・支払い・更新と金額の記録を、1 つずつ足す・直す・消す。値の決まりは、入力の側で確かめる。
// 人が直したものは、確かめたことにする。知らない項目は、そのまま残す

type Entry = 'deadline' | 'payment' | 'history';
type EntryOf = { deadline: Deadline; payment: Payment; history: HistoryEntry };

const LIMITS = {
  deadline: ['too-many-deadlines', MAX_DEADLINES],
  payment: ['too-many-payments', MAX_PAYMENTS],
  history: ['too-many-history', MAX_HISTORY],
} as const;
export type EntryLimit = (typeof LIMITS)[Entry][0];

/** なくてもよい項目。直した後の値になければ、前の値も消す */
const OPTIONAL = {
  deadline: ['months', 'notice'],
  payment: ['deadlineId', 'stoppedOn', 'loan'],
  history: ['paymentId', 'amount', 'currency', 'every', 'note'],
} as const satisfies { [Name in Entry]: readonly (keyof EntryOf[Name])[] };

/** @returns 数の上限に達していれば、その名前 */
export function addEntry<Name extends Entry>(
  product: Product,
  item: Name,
  entry: EntryOf[Name],
  now: number,
): Product | EntryLimit {
  const [problem, limit] = LIMITS[item];
  const entries = product[LISTS[item]] ?? [];
  if (entries.length >= limit) return problem;
  return withEntries(product, item, [...entries, entry], now);
}

export function replaceEntry<Name extends Entry>(
  product: Product,
  item: Name,
  entry: EntryOf[Name],
  now: number,
): Product {
  const entries: readonly { readonly id: string }[] = product[LISTS[item]] ?? [];
  const replaced = entries.map((found) =>
    found.id === entry.id ? { ...without(found, OPTIONAL[item]), ...entry } : found,
  );
  // 隠れている同じ記録を残すと、直す前のものが、もう 1 つの記録として出てくる
  const hidden = item === 'history' ? twinsOf(product, entry.id) : [];
  return withEntries(
    checked(product, item, [entry.id, ...hidden]),
    item,
    replaced.filter(({ id }) => !hidden.includes(id)),
    now,
  );
}

/** 更新か金額の記録を直す。見えているほかの記録と同じになるなら断る。人が消していない記録を、隠して消さないため */
export function replaceHistory(
  product: Product,
  entry: HistoryEntry,
  now: number,
): Product | 'same-history' {
  const replaced = replaceEntry(product, 'history', entry, now);
  return hidesShown(product, replaced) ? 'same-history' : replaced;
}

/** 期限を消す。更新の記録は残し、一緒に払う支払いは、期限と切り離す */
export function removeDeadline(product: Product, id: string, now: number): Product {
  const { payments = [] } = product;
  const deadlines = (product.deadlines ?? []).filter((deadline) => deadline.id !== id);
  const removed = withEntries(checked(product, 'deadline', [id]), 'deadline', deadlines, now);
  if (!payments.some(({ deadlineId }) => deadlineId === id)) return removed;
  const detached = payments.map((payment) =>
    payment.deadlineId === id ? without(payment, ['deadlineId']) : payment,
  );
  return withEntries(removed, 'payment', detached, now);
}

/** 支払いと、その金額の記録を消す。更新の記録と一緒のものは、その 1 回に払った額として残す */
export function removePayment(product: Product, id: string, now: number): Product {
  const { payments = [], history = [] } = product;
  const isAlone = ({ paymentId, deadlineId }: HistoryEntry) =>
    paymentId === id && deadlineId === undefined;
  const marked = checked(
    checked(product, 'payment', [id]),
    'history',
    history.filter(isAlone).map((entry) => entry.id),
  );
  const left = history
    .filter((entry) => !isAlone(entry))
    .map((entry) => (entry.paymentId === id ? without(entry, ['paymentId', 'every']) : entry));
  return withEntries(
    withEntries(
      marked,
      'payment',
      payments.filter((payment) => payment.id !== id),
      now,
    ),
    'history',
    left,
    now,
  );
}

/** 記録を消す。2 台が別々に入れて、隠れているほうも一緒に消す。残すと、消したものがまた出てくる */
export function removeHistory(product: Product, id: string, now: number): Product {
  const ids = [id, ...twinsOf(product, id)];
  const history = (product.history ?? []).filter((entry) => !ids.includes(entry.id));
  return withEntries(checked(product, 'history', ids), 'history', history, now);
}

/** メモを消す。「人」に、前の画面で入れたものを片付ける */
export const removeNote = (product: Product, now: number): Product => ({
  ...without(markItemChecked(product, 'note'), ['note']),
  editedAt: now,
});

/** 保証に、対象になるものか連絡先がある */
export const hasTerms = ({ covers, contact }: Pick<Warranty, 'covers' | 'contact'>): boolean =>
  covers !== undefined || contact !== undefined;

/** 何日前に知らせるかだけを変える。undefined なら、初めの値に戻す */
export function withNotice(
  product: Product,
  { item, id }: { readonly item: 'deadline' | 'warranty'; readonly id: string },
  notice: readonly number[] | undefined,
  now: number,
): Product {
  const change = <T extends { readonly id: string }>(entries: readonly T[]): readonly T[] =>
    entries.map((found) =>
      found.id === id ? ({ ...without(found, ['notice']), ...(notice && { notice }) } as T) : found,
    );
  // 知らせる日の画面には、連絡先が出ていない。見ていないものを、確かめたことにしない
  const hidesTerms =
    item === 'warranty' &&
    product.warranties.some((warranty) => warranty.id === id && hasTerms(warranty));
  const marked = hidesTerms ? product : checked(product, item, [id]);
  return item === 'warranty'
    ? { ...marked, warranties: change(marked.warranties), editedAt: now }
    : withEntries(marked, 'deadline', change(marked.deadlines ?? []), now);
}

const checked = (product: Product, item: ListItem, ids: readonly string[]): Product =>
  ids.reduce((marked, id) => markItemChecked(marked, itemKey(item, id)), product);

/** 1 つもなくなったら、項目ごと外す */
function withEntries(
  product: Product,
  item: Entry,
  entries: readonly object[],
  editedAt: number,
): Product {
  const kept = without(product, [LISTS[item]]);
  // 並びの中身は、同じ種類の並びから作ったので、型はいつも合っている
  return withFormat({
    ...kept,
    ...(entries.length > 0 && { [LISTS[item]]: entries }),
    editedAt,
  });
}

/** 項目を除いた写し */
export const without = <T extends object, Name extends string>(
  value: T,
  names: readonly Name[],
): Omit<T, Name> =>
  Object.fromEntries(
    Object.entries(value).filter(([name]) => !names.some((other) => other === name)),
  ) as Omit<T, Name>;
