import {
  accepts,
  addEntry,
  type Deadline,
  type HistoryEntry,
  isEqual,
  itemKey,
  itemValue,
  kindOf,
  type Payment,
  type Product,
  removeDeadline,
  removeHistory,
  removeNote,
  removePayment,
  type Renewal,
  renewDeadline,
  replaceEntry,
  withNotice,
} from '@torisetsu/domain/library';
import type { WriteProblem } from './state.ts';

type Item = 'deadline' | 'payment' | 'history' | 'warranty';
type Result = Promise<WriteProblem | null>;

/** 見せていたものが、そのまま残っているか。ほかで変わっていたら、上書きしない */
const isSeen = (product: Product, item: Item, seen: { readonly id: string }): boolean =>
  isEqual(itemValue(product, itemKey(item, seen.id)).value, seen);

const isTaken = (product: Product, item: Item, id: string): boolean =>
  itemValue(product, itemKey(item, id)).value !== undefined;

/** 期限・支払い・更新と金額の記録を、1 つずつ変える。種類に合わないものは、画面が渡しても断る */
export function createEntries({
  amend,
  now,
}: {
  /** いま端末にある記録を変えて、送信待ちに置く */
  readonly amend: (
    productId: string,
    decide: (product: Product) => Product | WriteProblem,
  ) => Result;
  readonly now: () => number;
}) {
  /** 見せていたものから変わっていなければ変える */
  const change = (
    productId: string,
    item: Item,
    seen: { readonly id: string },
    decide: (product: Product) => Product | WriteProblem,
  ): Result =>
    amend(productId, (product) => (isSeen(product, item, seen) ? decide(product) : 'changed'));

  return {
    addDeadline: (productId: string, deadline: Deadline): Result =>
      amend(productId, (product) =>
        isTaken(product, 'deadline', deadline.id)
          ? 'changed'
          : addEntry(product, 'deadline', deadline, now()),
      ),

    editDeadline: (productId: string, seen: Deadline, deadline: Deadline): Result =>
      change(productId, 'deadline', seen, (product) =>
        replaceEntry(product, 'deadline', deadline, now()),
      ),

    removeDeadline: (productId: string, seen: Deadline): Result =>
      change(productId, 'deadline', seen, (product) => removeDeadline(product, seen.id, now())),

    /** @param notice undefined なら、初めの値に戻す */
    setNotice: (
      productId: string,
      item: 'deadline' | 'warranty',
      seen: { readonly id: string },
      notice: readonly number[] | undefined,
    ): Result =>
      change(productId, item, seen, (product) =>
        withNotice(product, { item, id: seen.id }, notice, now()),
      ),

    /** 「更新した」。次の日付に替えて、記録を 1 つ足す */
    renew: (productId: string, seen: Deadline, renewal: Renewal): Result =>
      change(productId, 'deadline', seen, (product) => {
        if (isTaken(product, 'history', renewal.id)) return 'changed';
        const renewed = renewDeadline(product, withinKind(product, renewal), now());
        return renewed === 'not-renewable' ? 'changed' : renewed;
      }),

    /** @param price はじめの金額 */
    addPayment: (productId: string, payment: Payment, price: HistoryEntry): Result =>
      amend(productId, (product) => {
        if (!accepts(kindOf(product), 'payments')) return 'invalid';
        if (isTaken(product, 'payment', payment.id)) return 'changed';
        const added = addEntry(product, 'payment', payment, now());
        return typeof added === 'string' ? added : addEntry(added, 'history', price, now());
      }),

    editPayment: (productId: string, seen: Payment, payment: Payment): Result =>
      change(productId, 'payment', seen, (product) =>
        accepts(kindOf(product), 'payments')
          ? replaceEntry(product, 'payment', payment, now())
          : 'invalid',
      ),

    removePayment: (productId: string, seen: Payment): Result =>
      change(productId, 'payment', seen, (product) => removePayment(product, seen.id, now())),

    /** 金額が変わった。前の金額は消さない */
    addPrice: (productId: string, seen: Payment, price: HistoryEntry): Result =>
      change(productId, 'payment', seen, (product) => {
        if (!accepts(kindOf(product), 'payments')) return 'invalid';
        return isTaken(product, 'history', price.id)
          ? 'changed'
          : addEntry(product, 'history', price, now());
      }),

    editHistory: (productId: string, seen: HistoryEntry, entry: HistoryEntry): Result =>
      change(productId, 'history', seen, (product) =>
        replaceEntry(product, 'history', withinKind(product, entry), now()),
      ),

    /** 「人」に、前の画面で入れたメモを消す */
    removeNote: (productId: string, seen: string): Result =>
      amend(productId, (product) =>
        product.note === seen ? removeNote(product, now()) : 'changed',
      ),

    removeHistory: (productId: string, seen: HistoryEntry): Result =>
      change(productId, 'history', seen, (product) => removeHistory(product, seen.id, now())),
  };
}

/** 「人」には、更新のメモも金額も入れない */
function withinKind<T extends Partial<HistoryEntry>>(product: Product, entry: T): T {
  const kind = kindOf(product);
  const refused = [
    ...(accepts(kind, 'note') ? [] : ['note']),
    ...(accepts(kind, 'payments') ? [] : ['amount', 'paymentId', 'every']),
  ];
  return Object.fromEntries(
    Object.entries(entry).filter(([name]) => !refused.includes(name)),
  ) as unknown as T;
}
