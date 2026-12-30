import { markItemChecked } from './agent-mark.ts';
import type { CalendarDate } from './calendar-date.ts';
import { withFormat } from './currency.ts';
import { actionOf, isPeriod, monthsBetween } from './deadlines.ts';
import { itemKey } from './items.ts';
import { type HistoryEntry, MAX_HISTORY, type NewerProduct, type Product } from './product.ts';

type WithHistory = Pick<Product | NewerProduct, 'history'>;

/**
 * 更新と金額の記録。古い順で、同じ日なら並びの順。2 台が別々に「更新した」を押して 2 つ残ったものは、
 * ID が小さいほうだけを返す
 */
export function historyOf({ history = [] }: WithHistory): HistoryEntry[] {
  const keys = samenessIn(history);
  return smallestOf(history, (entry) => keys.get(entry) ?? entry.id).sort((a, b) =>
    a.on < b.on ? -1 : a.on > b.on ? 1 : 0,
  );
}

/** 同じ記録とみなす、ほかのものの ID。`historyOf` が隠しているもの */
export function twinsOf({ history = [] }: WithHistory, id: string): string[] {
  const found = history.find((entry) => entry.id === id);
  if (!found) return [];
  const keys = samenessIn(history);
  return history.flatMap((entry) =>
    entry.id !== id && keys.get(entry) === keys.get(found) ? [entry.id] : [],
  );
}

/** 直すと、見えていたほかの記録が隠れるか。隠れたものは、次に直すか消すと、一緒に消える */
export function hidesShown(before: WithHistory, after: WithHistory): boolean {
  // 数では比べない。隠れていたものが 1 つ見えると、同じになった記録と差し引きされる
  const shown = new Set(historyOf(after).map(({ id }) => id));
  return historyOf(before).some(({ id }) => !shown.has(id));
}

/** `keyOf` が同じものの中で、ID がいちばん小さいものだけを、並びの順のまま残す */
export function smallestOf<T extends HistoryEntry>(
  entries: readonly T[],
  keyOf: (entry: T) => string,
): T[] {
  const kept = new Map<string, string>();
  for (const entry of entries) {
    const [key, { id }] = [keyOf(entry), entry];
    const other = kept.get(key);
    if (other === undefined || id < other) kept.set(key, id);
  }
  return entries.filter((entry) => kept.get(keyOf(entry)) === entry.id);
}

/**
 * 同じ記録とみなすものに、同じ印を付ける。更新なら、押した日が違ってもよい。金額だけの記録は、日も比べる。
 * 値上げの後に前の金額へ戻したものを、同じ記録にしないため。同じ日の中でも、間に違う金額があれば、
 * 戻したものとみなす。2 台が別々に入れた同じ金額は、並びの中で続いている
 */
function samenessIn(history: readonly HistoryEntry[]): ReadonlyMap<HistoryEntry, string> {
  /** 支払いと日ごとの、最後の金額と、その日に変わった回数 */
  const days = new Map<string, { readonly price: string; readonly changes: number }>();
  return new Map(
    history.map((entry) => {
      const { on, deadlineId, previousDueOn, paymentId, amount, every, note } = entry;
      const { currency } = entry;
      const day = JSON.stringify([paymentId, on]);
      const price = JSON.stringify([amount, every, currency]);
      const last = days.get(day);
      const changes = !last ? 0 : last.changes + (last.price === price ? 0 : 1);
      days.set(day, { price, changes });
      const isRenewal = deadlineId !== undefined && previousDueOn !== undefined;
      const key = [deadlineId, previousDueOn, paymentId, amount, every, note, currency];
      return [entry, JSON.stringify([...key, ...(isRenewal ? [] : [on, changes])])];
    }),
  );
}

/** 「更新した」で入れるもの */
export interface Renewal extends Pick<
  HistoryEntry,
  'paymentId' | 'amount' | 'currency' | 'every' | 'note'
> {
  /** 新しく作る、記録の ID */
  readonly id: string;
  readonly deadlineId: string;
  /** 次の期限。はじめの値は、前の期限から長さの分だけ進めた日 */
  readonly dueOn: CalendarDate;
  /** 更新した日 */
  readonly on: CalendarDate;
}

/**
 * 期限を次へ進め、記録を 1 つ足す。長さがまだなければ、前の期限との差にする。長さのない `auto` は、
 * 見せていたとおり `renew` にする。長さが入って自動で続くものに変わり、画面から消えないように。
 * 人が見て進めるので、期限は確かめたことにする
 */
export function renewDeadline(
  product: Product,
  { dueOn, ...renewal }: Renewal,
  now: number,
): Product | 'not-renewable' | 'not-later' | 'too-many-history' {
  const { deadlines = [], history = [] } = product;
  const deadline = deadlines.find(({ id }) => id === renewal.deadlineId);
  if (!deadline || actionOf(deadline) !== 'renew') return 'not-renewable';
  if (dueOn <= deadline.dueOn) return 'not-later';
  if (history.length >= MAX_HISTORY) return 'too-many-history';
  const previousDueOn = deadline.dueOn;
  const months = isPeriod(deadline.months) ? undefined : monthsBetween(previousDueOn, dueOn);
  const next = { ...deadline, action: 'renew', dueOn, ...(months !== undefined && { months }) };
  return withFormat({
    ...markItemChecked(product, itemKey('deadline', deadline.id)),
    deadlines: deadlines.map((found) => (found === deadline ? next : found)),
    history: [...history, { ...renewal, previousDueOn }],
    editedAt: now,
  });
}
