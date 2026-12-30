import {
  addDays,
  addMonths,
  type CalendarDate,
  careNotices,
  dateInJapan,
  daysBetween,
  deadlinesOf,
  lastDayOfPeriod,
  type NewerProduct,
  nextDueOn,
  noticeDaysOf,
  type Product,
  WARRANTY_NAMES,
} from '../library/index.ts';

/** 知らせる日を、何か月先まで入れるか */
const AHEAD_MONTHS = 24;
/** 1 つの保管庫の、知らせる日の数の上限。うるう日を挟む 2 年の日数 */
export const MAX_REMINDER_DAYS = 731;

/**
 * 1 つの保管庫の、知らせる日の並び。日本の今日から 2 年の間で、重なりを除いて近い順。
 * サーバーへ送るものなので、日付のほかは何も入れない
 */
export function reminderDays(
  products: readonly (Product | NewerProduct)[],
  now: number,
): CalendarDate[] {
  const today = dateInJapan(now);
  const last = daysBetween(today, lastDayOfPeriod(today, AHEAD_MONTHS));
  const found = new Set<number>();
  for (const product of products) addDaysOf(product, today, last, found);
  return [...found].sort((a, b) => a - b).map((offset) => addDays(today, offset));
}

/** 今日が知らせる日のものの名前。1 つでもあれば、`reminderDays` に今日が入る。通知に名前を出すときに使う */
export function namesDueToday(product: Product | NewerProduct, now: number): string[] {
  const today = dateInJapan(now);
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return [];
  const deadlines = deadlinesOf(product).filter((deadline) =>
    noticeDaysOf(product, deadline).some((before) => {
      const due = addDays(today, before);
      return nextDueOn(deadline, due) === due;
    }),
  );
  const care = careNotices(product, today).filter(({ dueOn, notice }) =>
    notice.includes(daysBetween(today, dueOn)),
  );
  const typeOf = new Map(product.warranties.map(({ id, type }) => [id, type]));
  // 保証に付けた名前は、通知に出さない
  const names = deadlines.map(({ item, id, name }) => {
    const type = item === 'warranty' ? typeOf.get(id) : undefined;
    return type ? WARRANTY_NAMES[type] : name;
  });
  return [...names, ...care.map(({ name }) => name)];
}

/**
 * サーバーが受け取ってよい並びか。重なりのない近い順で、昨日から 2 年と 1 日先まで。
 * 1 日ずつ広いのは、端末の時計のずれと、日付の変わり目に届いた分のため
 */
export function isReminderRange(days: readonly CalendarDate[], now: number): boolean {
  const today = dateInJapan(now);
  const [first, last] = [addDays(today, -1), addDays(addMonths(today, AHEAD_MONTHS), 1)];
  return days.every(
    (day, index) => day >= first && day <= last && (index === 0 || day > (days[index - 1] ?? '')),
  );
}

/**
 * 今日から数えた日数で足す。壊れた記録で、知らせる日が何千とあっても、日付の計算を期限の数だけにするため
 * @param last 今日から 2 年の間の、最後の日
 */
function addDaysOf(
  product: Product | NewerProduct,
  today: CalendarDate,
  last: number,
  found: Set<number>,
): void {
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return;
  // shownDeadlines の期限は、次の日に進めた後のもの。そこから数えると、1 月 31 日から毎月のものが
  // 3 月 28 日にずれるので、記録にある日から数える
  for (const deadline of deadlinesOf(product)) {
    const notice = noticeDaysOf(product, deadline);
    const [longest] = notice;
    if (longest === undefined) continue;
    // もう、すべての日が入っている
    if (found.size > last) return;
    let due = nextDueOn(deadline, today);
    // 2 年より先の期限でも、知らせる日は 2 年の間に入ることがある
    for (let left = daysBetween(today, due); left <= last + longest;) {
      for (const before of notice) {
        const offset = left - before;
        if (offset >= 0 && offset <= last) found.add(offset);
      }
      const following = nextDueOn(deadline, addDays(due, 1));
      // 自動で続くもののほかは、進まない
      if (following <= due) break;
      due = following;
      left = daysBetween(today, due);
    }
  }
  // メンテの目安は、次にやるまで進まない (docs/care.md)
  for (const { dueOn, notice } of careNotices(product, today)) {
    const left = daysBetween(today, dueOn);
    for (const before of notice) {
      const offset = left - before;
      if (offset >= 0 && offset <= last) found.add(offset);
    }
  }
}
