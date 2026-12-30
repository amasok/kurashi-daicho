import type { AgentToken } from '@torisetsu/crypto';
import {
  kindOf,
  matchesSearch,
  type Product,
  PRODUCT_FORMAT,
  sameContent,
  sameToAgent,
  type Schedule,
  searchKeys,
  similarTo,
} from '@torisetsu/domain/library';
import {
  FINISHED_SIGNAL_DAYS,
  isDoable,
  latestRound,
  nextRound,
  readRound,
  readSignalSchedule,
  roundText,
  type SignalSchedule,
} from '@torisetsu/domain/reminder';
import { type AddProductRefusal, insert, sealAdded } from './add-product.ts';
import { allRead } from './all-read.ts';
import { compact } from './change-items.ts';
import { openCursor, sealCursor } from './cursor.ts';
import { type EditProductRefusal, isEditable, writeEdit } from './edit-product.ts';
import type { AgentSession, SealedReminder, ToolDependencies } from './ports.ts';
import type { ReadRefusal } from './products.ts';
import { type AnyProduct, HIDDEN, openProduct } from './records.ts';
import { enterCall, enterToWrite, openVaultKeys, type VaultKeys } from './session.ts';

// リマインダーの道具 (docs/stage-8.md の「権限」)。返す項目は 1 つずつ選ぶ。
// 相手のアカウントの ID は、数も含めて、エージェントに見せない

type To = 'me' | 'everyone';
type Repeat = SignalSchedule['repeat'];

/** 形と組み合わせは、もう確かめてある */
interface Timing {
  readonly date?: string | undefined;
  readonly weekdays?: readonly number[] | undefined;
  readonly day?: number | undefined;
}

interface ReminderFields extends Timing {
  readonly again?: number | undefined;
  readonly to?: To | undefined;
  readonly hidesText?: boolean | undefined;
}

interface ReminderToAdd extends ReminderFields {
  readonly name: string;
  readonly note?: string | undefined;
  readonly repeat: Repeat;
  readonly time: string;
  /** 似ていても、別のものだと分かっているものの ID */
  readonly notDuplicateOf?: readonly string[] | undefined;
}

/** 渡さなかった項目は変えない。`note` の null は「空にする」 */
interface ReminderChange extends ReminderFields {
  readonly id: string;
  /** エージェントが読んだときの版 */
  readonly version: number;
  readonly name?: string | undefined;
  readonly note?: string | null | undefined;
  readonly repeat?: Repeat | undefined;
  readonly time?: string | undefined;
}

type ReminderFieldsToChange = Omit<ReminderChange, 'id' | 'version' | 'name' | 'note'>;

export type ReminderRefusal =
  | Exclude<ReadRefusal | AddProductRefusal | EditProductRefusal, 'not-found' | 'unreadable'>
  /** ないか、リマインダーではない。ほかの人のものも同じ */
  | 'no-reminder'
  | 'unreadable-reminder'
  /** これから知らせる回が 1 つもない */
  | 'past-time'
  /** これからの回が、どれも、もう済んだことになっている */
  | 'already-done'
  | 'future-round'
  | 'no-round'
  | 'done-daily-limit';

const refuse = (refusal: ReminderRefusal) => ({ refusal });

const DAY = 24 * 60 * 60_000;
/** 渡されなかったときの、知らせ直す回数 */
const USUAL_AGAIN = 1;
/** 確かめた後にほかの書き込みが挟まったら、もう 1 度だけ試す */
const MAX_ATTEMPTS = 2;

/** 1 回で読める分だけを探す。残りがあれば、続きの `cursor` を付ける */
export async function findReminders(
  { sessions, reminders, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  input: { readonly cursor?: string | undefined; readonly query?: string | undefined },
) {
  const { cursor, query, ...rest } = input;
  allRead(rest);
  const at = now();
  const session = await enterCall(sessions, uncounted, at);
  if ('refusal' in session) return session;
  const keys = await openVaultKeys(session, token);
  const asked = ['find_reminders', query];
  const after = cursor === undefined ? 0 : await openCursor(session, keys.current, cursor, asked);
  if (after === undefined) return refuse('cursor-mismatch');
  const page = await inUse(reminders).page(session, after, at);
  if (!page) return refuse(await sessions.whyClosed(session, at));

  const { opened, unreadable } = await openReminders(session, keys, page.products);
  const last = page.products.at(-1);
  return {
    reminders: opened
      .filter(({ product }) => query === undefined || matchesSearch(searchKeys(product), query))
      .map((found) => shownReminder(session, found, at)),
    unreadable,
    cursor:
      page.more && last ? await sealCursor(session, keys.current, last.change, asked) : undefined,
  };
}

/** いまあるものと比べ、同じ時刻の似た文のものがなければ 1 つ足す。続きの `cursor` は `addProduct` と同じ */
export async function addReminder(
  { sessions, reminders, adder, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  { cursor, ...input }: ReminderToAdd & { readonly cursor?: string | undefined },
) {
  const at = now();
  const { name, note, repeat, time, date, weekdays, day, again = USUAL_AGAIN, ...others } = input;
  const { hidesText, to = 'me', notDuplicateOf, ...rest } = others;
  allRead(rest);
  const entered = compact({
    ...{ repeat, time, date, weekdays, day, from: at, again },
    ...{ to: toOf(uncounted, to), hidesText: hidesText === true ? true : undefined },
  }) as unknown as Schedule;
  const signal = readSignalSchedule(entered);
  if (!signal) throw new Error('invalid schedule');
  // 引数の間違いなので、回数に数えない
  if (nextRound(signal, at) === undefined) return refuse('past-time');
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;

  const keys = await openVaultKeys(session, token);
  const asked = [
    ...['add_reminder', name, note, repeat, time, date, weekdays, day, again],
    ...[input.to, hidesText, [...(notDuplicateOf ?? [])].sort()],
  ];
  const start = cursor === undefined ? 0 : await openCursor(session, keys.current, cursor, asked);
  if (start === undefined) return refuse('cursor-mismatch');

  const isSimilar = similarTo({ name });
  const known = new Set(notDuplicateOf);
  let after = start;
  let unreadable = 0;
  let sealed: Awaited<ReturnType<typeof sealAdded>> | undefined;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const page = await inUse(reminders).page(session, after, at);
    if (!page) return refuse(await sessions.whyClosed(session, at));
    const found = await openReminders(session, keys, page.products);
    unreadable += found.unreadable;
    const similar = found.opened.filter(
      ({ sealed: { id }, product, schedule }) =>
        !known.has(id) && isSameTime(schedule, signal) && isSimilar(product),
    );
    if (similar.length > 0) {
      const shown = similar.map((each) => shownReminder(session, each, at));
      return { status: 'similar', similar: shown, unreadable } as const;
    }
    const last = page.products.at(-1);
    if (page.more && last) {
      const next = await sealCursor(session, keys.current, last.change, asked);
      return { status: 'unfinished', cursor: next, unreadable } as const;
    }

    const product = compact({
      ...{ format: PRODUCT_FORMAT, kind: 'todo', name, note, schedule: entered },
      ...{ warranties: [], documents: [], editedAt: at },
    }) as unknown as Product;
    sealed ??= await sealAdded(session, token, keys, product, at);
    if (!sealed.fits) return refuse('too-large');
    const outcome = await insert({ sessions, adder }, session, sealed, page.latest, at, signal);
    if (typeof outcome === 'object') return outcome;
    if (outcome === 'done') {
      const added = {
        sealed: {
          ...{ id: sealed.productId, version: 1, doneThrough: null },
          signal: JSON.stringify(signal),
        },
        ...{ product: sealed.product, schedule: signal },
      };
      return { status: 'added', reminder: shownReminder(session, added, at), unreadable } as const;
    }
    after = page.latest;
  }
  return refuse('busy');
}

/** 渡した項目だけを直す。版が違えば書かず、いまの中身を返す */
export async function updateReminder(
  { sessions, reminders, editor, now }: ToolDependencies,
  uncounted: AgentSession,
  token: AgentToken,
  change: ReminderChange,
) {
  const { id, version, name, note, ...changes } = change;
  const empties = note === null;
  if (empties && !uncounted.canDelete) return refuse('cannot-delete');
  const at = now();
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;
  const keys = await openVaultKeys(session, token);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const sealed = await inUse(reminders).find(session, id, at);
    if (sealed === undefined) return refuse(await sessions.whyClosed(session, at));
    if (sealed === null) return refuse('no-reminder');
    const product = await openProduct(session, keys, sealed, undefined, ['todo']);
    if (product === HIDDEN || (product && kindOf(product) !== 'todo')) return refuse('no-reminder');
    if (sealed.deleted) return product ? ({ status: 'gone' } as const) : refuse('no-reminder');
    const { schedule } = product ?? {};
    const before = schedule && readSignalSchedule(schedule);
    if (!product || !isEditable(product) || !schedule || !before) {
      return refuse('unreadable-reminder');
    }

    const wasStopped = isStopped(sealed, before, at);
    const { entered, isMoved } = changedSchedule(
      session,
      schedule,
      before,
      changes,
      wasStopped,
      at,
    );
    const signal = readSignalSchedule(entered);
    if (!signal) throw new Error('invalid schedule');
    const after = compact({
      ...product,
      name: sameToAgent(name, product.name) ?? product.name,
      note: empties ? undefined : (sameToAgent(note, product.note) ?? product.note),
      schedule: entered,
    }) as unknown as Product;
    const current = () => shownReminder(session, { sealed, product, schedule: before }, at);
    // 送り直しなら、版は進んでいても、もうその通りになっている。合図がずれていれば、同じ中身でも書いて直す
    if (!wasStopped && sameContent(product, after)) {
      return { status: 'unchanged', reminder: current() } as const;
    }
    if (sealed.version !== version) return { status: 'stale', reminder: current() } as const;
    if (isMoved) {
      if (nextRound(signal, at) === undefined) return refuse('past-time');
      if (nextRound(signal, Math.max(at, sealed.doneThrough ?? 0)) === undefined) {
        return refuse('already-done');
      }
    }

    // 文だけを直したときは、合図がずれていなければ書かない
    const writesSignal = wasStopped || JSON.stringify(signal) !== JSON.stringify(before);
    const written = await writeEdit({ sessions, editor }, session, token, keys, {
      ...{ id, version, at, action: empties ? 'empty' : 'edit' },
      ...{ before: product, after },
      signal: writesSignal ? signal : undefined,
    });
    if (written === 'conflict') continue;
    if ('refusal' in written) {
      const { refusal } = written;
      return refuse(
        refusal === 'not-found' || refusal === 'unreadable' ? 'unreadable-reminder' : refusal,
      );
    }
    const { doneThrough } = sealed;
    const found = {
      sealed: {
        ...{ id, version: written.version, doneThrough },
        signal: writesSignal ? JSON.stringify(signal) : sealed.signal,
      },
      ...{ product: written.product, schedule: signal },
    };
    return { status: 'written', reminder: shownReminder(session, found, at) } as const;
  }
  return refuse('busy');
}

/** 「やった」。記録は開かず、書かない */
export async function completeReminder(
  { sessions, reminders, now }: ToolDependencies,
  uncounted: AgentSession,
  { id, round }: { readonly id: string; readonly round: string },
) {
  const at = now();
  const through = readRound(round);
  if (through === undefined) return refuse('no-round');
  if (!isDoable(through, at)) return refuse('future-round');
  const session = await enterToWrite(sessions, uncounted, at);
  if ('refusal' in session) return session;
  const outcome = await inUse(reminders).complete(session, { recordId: id, through }, at);
  switch (outcome) {
    case 'done':
      return { status: 'completed' } as const;
    case 'unauthenticated':
      return refuse(await sessions.whyClosed(session, at));
    case 'not-found':
      return refuse('no-reminder');
    case 'daily-limit':
      return refuse('done-daily-limit');
    case 'read-only':
    case 'view-only':
    case 'no-round':
      return refuse(outcome);
  }
}

/** 止めている間は、道具を選ぶ所で断っている */
function inUse(reminders: ToolDependencies['reminders']) {
  if (!reminders) throw new Error('reminders are off');
  return reminders;
}

interface OpenedReminder {
  readonly sealed: Pick<SealedReminder, 'id' | 'version' | 'signal' | 'doneThrough'>;
  readonly product: AnyProduct;
  readonly schedule: SignalSchedule;
}

/** 開いて、リマインダーだけを残す。この版が知らない決まりのものも、読めないものに数える */
async function openReminders(
  session: AgentSession,
  keys: VaultKeys,
  products: readonly SealedReminder[],
): Promise<{ readonly opened: readonly OpenedReminder[]; readonly unreadable: number }> {
  const found = await Promise.all(
    products.map(async (sealed) => {
      const product = await openProduct(session, keys, sealed, undefined, ['todo']);
      if (product === HIDDEN || (product && kindOf(product) !== 'todo')) return [];
      const schedule = product?.schedule && readSignalSchedule(product.schedule);
      return [product && schedule ? { sealed, product, schedule } : undefined];
    }),
  );
  const all = found.flat();
  const opened = all.filter((each) => each !== undefined);
  return { opened, unreadable: all.length - opened.length };
}

/** 時刻が来て、まだ済んでいない回。30 日より前の回は、済んだとみなす。画面と同じ */
function dueRound(
  schedule: SignalSchedule,
  doneThrough: number | null,
  now: number,
): number | undefined {
  const latest = latestRound(schedule, now);
  const isDue =
    latest !== undefined &&
    latest > (doneThrough ?? -1) &&
    now - latest <= FINISHED_SIGNAL_DAYS * DAY;
  return isDue ? latest : undefined;
}

/**
 * 合図が記録とずれているか、なくなっている。サーバーは合図のとおりに知らせるので、記録の日時は知らせない。
 * これからの回も、済んでいない回もなければ、止まったとはみなさない
 */
const isStopped = (
  { signal, doneThrough }: Pick<SealedReminder, 'signal' | 'doneThrough'>,
  schedule: SignalSchedule,
  now: number,
): boolean =>
  signal !== JSON.stringify(schedule) &&
  (nextRound(schedule, now) !== undefined || dueRound(schedule, doneThrough, now) !== undefined);

function shownReminder(
  session: AgentSession,
  { sealed, product, schedule }: OpenedReminder,
  now: number,
) {
  const { id, version, doneThrough } = sealed;
  const { repeat, time, again, to } = schedule;
  const due = dueRound(schedule, doneThrough, now);
  const next = nextRound(schedule, Math.max(now, doneThrough ?? 0));
  const isRunning = sealed.signal === JSON.stringify(schedule);
  return {
    ...{ id, version, name: product.name, note: product.note },
    ...{ repeat, time },
    date: 'date' in schedule ? schedule.date : undefined,
    weekdays: 'weekdays' in schedule ? schedule.weekdays : undefined,
    day: 'day' in schedule ? schedule.day : undefined,
    again,
    to: shownTo(session, to),
    hidesText: product.schedule?.hidesText === true ? true : undefined,
    pending: isRunning && due !== undefined ? roundText(due) : undefined,
    next: isRunning && next !== undefined ? roundText(next) : undefined,
    stopped: isStopped(sealed, schedule, now) ? true : undefined,
  } as const;
}

/** アプリで選んだ人は、だれかを伝えない */
function shownTo({ accountId, isShared }: AgentSession, to: SignalSchedule['to']) {
  if (!isShared) return 'me';
  if (to === 'all') return 'everyone';
  return to.every((person) => person === accountId) ? 'me' : 'some';
}

/** 自分だけの保管庫では、どちらも同じ */
const toOf = ({ accountId, isShared }: AgentSession, to: To): Schedule['to'] =>
  isShared && to === 'me' ? [accountId] : 'all';

/** 時刻が同じか。1 回だけのものどうしなら、日も見る */
const isSameTime = (a: SignalSchedule, b: SignalSchedule): boolean =>
  a.time === b.time && (a.repeat !== 'once' || b.repeat !== 'once' || a.date === b.date);

/**
 * 直した後の `schedule`。知らない項目は残す。時刻か繰り返しが変わったら (`isMoved`)、いまより前の回をなくす。
 * 止まっていたものを書き直すときも、同じにする。ただし、過ぎた 1 回だけのものは、その回まで消えるので変えない
 */
function changedSchedule(
  session: AgentSession,
  schedule: Schedule,
  before: SignalSchedule,
  { repeat, time, date, weekdays, day, again, to, hidesText, ...rest }: ReminderFieldsToChange,
  wasStopped: boolean,
  at: number,
): { readonly entered: Schedule; readonly isMoved: boolean } {
  allRead(rest);
  const timed = compact({
    ...schedule,
    ...(repeat !== undefined && { repeat, date, weekdays, day }),
    ...(time !== undefined && { time }),
  }) as unknown as Schedule;
  const wanted = readSignalSchedule(timed);
  const isMoved = JSON.stringify(wanted) !== JSON.stringify(before);
  const restarts = isMoved || (wasStopped && nextRound(before, at) !== undefined);
  const isSameTo = to === undefined || shownTo(session, before.to) === to;
  const entered = {
    ...(isMoved ? timed : schedule),
    ...(restarts && { from: at }),
    ...(again !== undefined && { again }),
    ...(!isSameTo && { to: toOf(session, to) }),
    ...(hidesText !== undefined && hidesText !== (schedule.hidesText ?? false) && { hidesText }),
  };
  return { entered, isMoved };
}
