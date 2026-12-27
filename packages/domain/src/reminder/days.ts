import {
  addDays,
  addMonths,
  type CalendarDate,
  dateInJapan,
  deadlinesOf,
  lastDayOfPeriod,
  type NewerProduct,
  nextDueOn,
  noticeDaysOf,
  type Product,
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
  const last = lastDayOfPeriod(today, AHEAD_MONTHS);
  return [...new Set(products.flatMap((product) => daysOf(product, today, last)))].sort();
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

function daysOf(
  product: Product | NewerProduct,
  today: CalendarDate,
  last: CalendarDate,
): CalendarDate[] {
  if (product.disposedOn !== undefined || product.deletedAt !== undefined) return [];
  // shownDeadlines の期限は、次の日に進めた後のもの。そこから数えると、1 月 31 日から毎月のものが
  // 3 月 28 日にずれるので、記録にある日から数える
  return deadlinesOf(product).flatMap((deadline) => {
    const notice = noticeDaysOf(product, deadline);
    const [longest] = notice;
    if (longest === undefined) return [];
    const days: CalendarDate[] = [];
    // 2 年より先の期限でも、知らせる日は 2 年の間に入ることがある
    const lastDue = addDays(last, longest);
    let due = nextDueOn(deadline, today);
    while (due <= lastDue) {
      days.push(...notice.map((before) => addDays(due, -before)));
      const following = nextDueOn(deadline, addDays(due, 1));
      // 自動で続くもののほかは、進まない
      if (following <= due) break;
      due = following;
    }
    return days.filter((day) => day >= today && day <= last);
  });
}
