import {
  addMonths,
  type Asset,
  type CalendarDate,
  type Dividend,
  type DividendPlan,
  type DividendRecord,
  type DividendRecordInput,
  holdDayOf,
  holdNoticeOf,
  isDividendAmount,
  isPayoutRatio,
  isReceived,
  MAX_DIVIDENDS,
  parseCalendarDate,
  type Product,
} from '@torisetsu/domain/library';
import { currencyIn } from './asset-input.ts';
import { parseDecimal, parsePrice, parseUnitPrice } from './price.ts';

// 配当の予定と、実際に入った額の入力 (docs/assets.md の A-3)。どれも文字列のまま持つ

/** 1 回分の予定 */
export type RoundFields = Readonly<Record<'amount' | 'holdUntil' | 'month', string>> & {
  /** 直すもの。新しい回なら undefined */
  readonly id?: string;
};

export interface PlanFields {
  readonly rounds: readonly RoundFields[];
  /** 「いつまで持つか」を知らせる */
  readonly notifies: boolean;
  /** 配当性向 (%) */
  readonly payoutRatio: string;
}

/** 見せていたもの。変わっていたら上書きしない */
export type SeenDividends = Pick<Product, 'dividends'> & { readonly payoutRatio?: number };

export const seenDividends = ({
  dividends,
  asset,
}: Pick<Product, 'dividends' | 'asset'>): SeenDividends => ({
  ...(dividends && { dividends }),
  ...(asset?.payoutRatio !== undefined && { payoutRatio: asset.payoutRatio }),
});

/** 「1 年に何回」で選べるもの。ほかの数の予定が入っていれば、それも足す */
const ROUNDS = [1, 2, 4, MAX_DIVIDENDS];
export const roundChoices = (count: number): number[] =>
  [...new Set([...ROUNDS, count])].sort((a, b) => a - b);

/** 「3月29日」。暦にない日は、そのまま返す */
export function holdText(holdUntil: string): string {
  const day = holdDayOf(holdUntil);
  return day ? `${String(Number(day.slice(5, 7)))}月${String(Number(day.slice(8)))}日` : holdUntil;
}

/** 「3月29日」「3/29」「03-29」を読む。全角でもよい */
export function parseHold(text: string): string | undefined {
  const [, month = '', day = ''] =
    /^(\d{1,2})(?:\s*月\s*(?=\d+\s*日)|[/.-])(\d{1,2})\s*日?$/.exec(
      text.normalize('NFKC').trim(),
    ) ?? [];
  const found = `${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return holdDayOf(found) ? found : undefined;
}

const NO_ROUND: RoundFields = { amount: '', holdUntil: '', month: '' };

export function planFields({ dividends = [], payoutRatio }: SeenDividends): PlanFields {
  // `[]` なら、知らせないことにしてある
  const held = dividends.filter(({ holdUntil }) => holdUntil !== undefined);
  return {
    rounds:
      dividends.length > 0
        ? [...dividends]
            .sort((a, b) => a.month - b.month)
            .map(({ id, amount, month, holdUntil }) => ({
              ...{ id, amount: String(amount), month: String(month) },
              holdUntil: holdUntil === undefined ? '' : holdText(holdUntil),
            }))
        : [NO_ROUND, NO_ROUND],
    notifies: held.length === 0 || held.some((dividend) => holdNoticeOf(dividend).length > 0),
    payoutRatio: payoutRatio === undefined ? '' : String(payoutRatio),
  };
}

/** `months` か月後の回。1 株あたりの額は同じにする。読めない欄は、空にする */
function later({ amount, holdUntil, month }: RoundFields, months: number): RoundFields {
  const hold = holdDayOf(parseHold(holdUntil));
  return {
    amount,
    holdUntil: hold ? holdText(addMonths(hold, months).slice(5)) : '',
    month: month === '' ? '' : String(((Number(month) - 1 + months) % 12) + 1),
  };
}

const intervalOf = (count: number): number => Math.floor(12 / count);

/** はじめの回から作ったまま、手を付けていない回か。入っている予定は、手を付けたものとして扱う */
const isMade = (round: RoundFields, first: RoundFields, months: number): boolean => {
  const made = later(first, months);
  return (
    round.id === undefined &&
    (['amount', 'holdUntil', 'month'] as const).every(
      (name) => round[name].trim() === '' || round[name] === made[name],
    )
  );
};

/**
 * 回数を替える。はじめの回から等しい間を空けた月に置き、入っている予定と手を付けた回は、月を変えずに残す。
 * 減らすときは、等しい間に当たる回から残す
 */
export function withRounds(rounds: readonly RoundFields[], count: number): RoundFields[] {
  const [first = NO_ROUND, ...rest] = rounds;
  const made = Array.from({ length: count }, (_, index) => later(first, index * intervalOf(count)));
  const places = new Set(made.map(({ month }) => month));
  const own = rest.filter(
    (round, index) => !isMade(round, first, (index + 1) * intervalOf(rounds.length)),
  );
  const isPlaced = ({ month }: RoundFields) => places.has(month) && month !== first.month;
  const kept = [first, ...own.filter(isPlaced), ...own.filter((round) => !isPlaced(round))].slice(
    0,
    count,
  );
  const used = new Set(kept.map(({ month }) => month).filter((month) => month !== ''));
  const added = made.slice(1).filter(({ month }) => !used.has(month));
  const distance = ({ month }: RoundFields) =>
    month === '' || first.month === '' ? 0 : (Number(month) - Number(first.month) + 12) % 12;
  return [...kept, ...added.slice(0, count - kept.length)].sort(
    (x, y) => distance(x) - distance(y),
  );
}

/** はじめの回を直したら、それに合わせて入れておいた回の、まだ手を付けていない欄も替える */
export function withRound(
  rounds: readonly RoundFields[],
  index: number,
  part: Partial<Omit<RoundFields, 'id'>>,
): RoundFields[] {
  const [before] = rounds;
  const changed = rounds.map((round, at) => (at === index ? { ...round, ...part } : round));
  const [first] = changed;
  if (index !== 0 || !before || !first) return changed;
  return changed.map((round, at) => {
    if (at === 0 || round.id !== undefined) return round;
    const months = at * intervalOf(rounds.length);
    const [old, next] = [later(before, months), later(first, months)];
    const follow = (name: 'amount' | 'holdUntil' | 'month') =>
      round[name] === old[name] ? next[name] : round[name];
    return { amount: follow('amount'), holdUntil: follow('holdUntil'), month: follow('month') };
  });
}

const textOf = (value: number | undefined): string => (value === undefined ? '' : String(value));

/** 触っていない欄は、範囲を外れた値でも、前のまま残す */
const read = <T>(text: string, shown: string, before: T, parse: (text: string) => T) =>
  text === shown ? before : parse(text);

/** @returns 決まりに合わなければ、直してもらう欄。回の欄は「0 amount」のように、番号を付ける */
export function toPlan(
  input: PlanFields,
  seen: SeenDividends,
  asset: Asset | undefined,
): DividendPlan | string {
  const dividends: DividendPlan['dividends'][number][] = [];
  const isChanged = input.notifies !== planFields(seen).notifies;
  /** なくしてから、同じ月に足し直したものは、前の予定を直したことにする */
  const left = (seen.dividends ?? []).filter(
    ({ id }) => !input.rounds.some((each) => each.id === id),
  );
  for (const [index, round] of input.rounds.entries()) {
    const again = left.findIndex(
      ({ month }) => round.id === undefined && String(month) === round.month,
    );
    const found =
      again >= 0 ? left.splice(again, 1)[0] : seen.dividends?.find(({ id }) => id === round.id);
    const amount = read(round.amount, textOf(found?.amount), found?.amount, (text) =>
      parseUnitPrice(text, currencyIn(asset)),
    );
    const month = read(round.month, textOf(found?.month), found?.month, (text) =>
      /^\d{1,2}$/.test(text) ? Number(text) : undefined,
    );
    const shownHold = found?.holdUntil === undefined ? '' : holdText(found.holdUntil);
    const holdUntil = read(round.holdUntil, shownHold, found?.holdUntil, parseHold);
    if (amount === undefined || !(isDividendAmount(amount) || amount === found?.amount)) {
      return `${String(index)} amount`;
    }
    if (round.holdUntil.trim() !== '' && holdUntil === undefined) {
      return `${String(index)} holdUntil`;
    }
    if (month === undefined) return `${String(index)} month`;
    dividends.push({
      ...(found && { id: found.id }),
      ...{ amount, month, holdUntil },
      ...(holdUntil !== undefined && { notice: noticeOf(found, input.notifies, isChanged) }),
    });
  }
  const payoutRatio = read(input.payoutRatio, textOf(seen.payoutRatio), seen.payoutRatio, (text) =>
    parseDecimal(text.replace(/\s*[%％]\s*$/, '')),
  );
  const isRatio = isPayoutRatio(payoutRatio) || payoutRatio === seen.payoutRatio;
  if (input.payoutRatio.trim() !== '' && (payoutRatio === undefined || !isRatio))
    return 'payoutRatio';
  return { dividends, ...(payoutRatio !== undefined && { payoutRatio }) };
}

/** 知らせるなら、前に選んだ日数か、初めの値。初めの値は、記録に書かない。選び直していなければ、回ごとに前のまま */
function noticeOf(
  found: Dividend | undefined,
  notifies: boolean,
  isChanged: boolean,
): readonly number[] | undefined {
  if (!isChanged && found?.holdUntil !== undefined) return found.notice;
  if (!notifies) return [];
  return found?.notice && found.notice.length > 0 ? found.notice : undefined;
}

export type RecordFields = Readonly<Record<'on' | 'amount' | 'received', string>>;

export const recordFields = (
  record: DividendRecord | undefined,
  today: CalendarDate,
): RecordFields => ({
  on: record?.on ?? today,
  amount: textOf(record?.amount),
  received: textOf(record?.received),
});

/** @returns 決まりに合わなければ、直してもらう欄。先の日付は、入った日にならない */
export function toDividendRecord(
  id: string,
  input: RecordFields,
  asset: Asset | undefined,
  today: CalendarDate,
  before?: DividendRecord,
): DividendRecordInput | keyof RecordFields {
  const on = parseCalendarDate(input.on);
  const amount = read(input.amount, textOf(before?.amount), before?.amount, (text) =>
    parseUnitPrice(text, currencyIn(asset)),
  );
  // 円の手取りは整数だけ。ドルはセントまである
  const received = read(input.received, textOf(before?.received), before?.received, (text) =>
    currencyIn(asset) === 'usd' ? parseUnitPrice(text, 'usd') : parsePrice(text),
  );
  if (!on || (on > today && on !== before?.on)) return 'on';
  if (amount === undefined || !(isDividendAmount(amount) || amount === before?.amount)) {
    return 'amount';
  }
  const isAccepted = isReceived(asset, received) || received === before?.received;
  if (input.received.trim() !== '' && (received === undefined || !isAccepted)) return 'received';
  return { id, on, amount, received };
}
