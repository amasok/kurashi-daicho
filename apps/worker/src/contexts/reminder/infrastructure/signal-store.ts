import {
  completeSignal,
  firstSignalAt,
  latestRound,
  MAX_SIGNALS,
  readSignalSchedule,
  type SignalSchedule,
} from '@torisetsu/domain/reminder';
import { dateInJapan } from '@torisetsu/domain/library';
import { type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1';
import type { Slots } from '../../../shared/statements.ts';
import type { Refusal, SignalStore, StoredSignal, VaultSignals } from '../application/ports.ts';
import {
  addressedTo,
  dayOf,
  firstUnmet,
  isRinging,
  ONE_ROW,
  type ReminderAccess,
  unmuted,
} from './conditions.ts';
import { hasUnsentDay } from './push-queue.ts';
import { reminderSignals, signalCounts } from './schema.ts';

export interface SignalLimits {
  /** 合図の決まりを、アプリ全体で 1 日 (UTC) に書ける回数 */
  readonly writesPerDay: number;
  /** 「やった」を、アプリ全体で 1 日に書ける回数 */
  readonly donesPerDay: number;
}

/** 読んだ後に、合図が進むか決まりが変わったら、読み直して試す回数 */
const MAX_ATTEMPTS = 3;

const usedToday = (column: 'writes' | 'dones', today: string | SQL) =>
  sql`coalesce((SELECT counted.${sql.raw(column)} FROM signal_counts AS counted WHERE counted.day = ${today}), 0)`;

const parseSchedule = (text: string): SignalSchedule | undefined =>
  readSignalSchedule(JSON.parse(text) as Record<string, never>);

const signalOf = (vaultId: string, recordId: string) =>
  sql`reminder_signals AS signal WHERE signal.vault_id = ${vaultId} AND signal.record_id = ${recordId}`;

export function signalStore(
  d1: D1Database,
  access: ReminderAccess,
  { donesPerDay }: SignalLimits,
): SignalStore {
  const db = drizzle(d1);

  return {
    async list(session, now) {
      const rows = await db.all<{
        vaultId: string;
        id: string | null;
        schedule: string;
        doneThrough: number | null;
      }>(
        sql`SELECT opened.vault_id AS vaultId, signal.record_id AS id, signal.schedule AS schedule, signal.done_through AS doneThrough FROM (${access.openableVaults(session.accountId)}) AS opened LEFT JOIN reminder_signals AS signal ON signal.vault_id = opened.vault_id WHERE ${access.sessionOpen(session, now)}`,
      );
      return byVault<StoredSignal>(
        rows.map(({ vaultId, id, schedule, doneThrough }) => [
          vaultId,
          id === null ? null : { id, schedule: parseSchedule(schedule) ?? null, doneThrough },
        ]),
      );
    },

    async ringing(session, now) {
      const { accountId, deviceId } = session;
      const vault = sql`signal.vault_id`;
      const today = dateInJapan(now);
      const opened = access.openableVaults(accountId);
      // 合図ごとに読み直さないように、行に結び付けない
      const muted = sql`COALESCE((SELECT muted FROM push_subscriptions WHERE device_id = ${deviceId}), '')`;
      const [rows, [state]] = await db.batch([
        db
          .select({
            vaultId: sql<string>`opened.vault_id`,
            id: sql<string | null>`signal.record_id`,
            version: sql<number | null>`${access.liveVersionOf(vault, sql`signal.record_id`)}`.as(
              'version',
            ),
          })
          .from(
            sql`(${opened}) AS opened LEFT JOIN reminder_signals AS signal ON ${vault} = opened.vault_id AND ${isRinging(now)} AND ${addressedTo(accountId)} AND instr(${muted}, ${vault}) = 0`,
          )
          .where(access.sessionOpen(session, now)),
        db
          .select({
            deadlines: sql<number>`EXISTS (SELECT 1 FROM push_subscriptions AS subscribed CROSS JOIN reminder_days AS stored WHERE subscribed.device_id = ${deviceId} AND stored.vault_id IN (${opened}) AND ${unmuted('subscribed', sql`stored.vault_id`)} AND (instr(stored.days, ${today}) > 0 OR ${hasUnsentDay(today)}) AND ${access.sessionOpen(session, now)})`,
          })
          .from(ONE_ROW),
      ]);
      return {
        vaults: byVault(
          rows.map(({ vaultId, id, version }) => [
            vaultId,
            id === null || version === null ? null : { id, version },
          ]),
        ),
        deadlines: state?.deadlines === 1,
      };
    },

    async complete(session, { vaultId, recordId, through }, now) {
      const { accountId } = session;
      const outcome = await completer(d1, donesPerDay)<Refusal>(
        { vaultId, recordId, through },
        [
          ['unauthenticated', access.sessionOpen(session, now)],
          ['read-only', access.sessionWritable(session, now)],
          ['not-found', access.vaultOpenable(accountId, vaultId)],
          ['not-found', sql`EXISTS (SELECT 1 FROM ${signalOf(vaultId, recordId)})`],
          // 見るだけの人も、自分あてなら押せる。預かるのは、回の日時だけ
          [
            'view-only',
            sql`${access.vaultWritable(accountId, vaultId)} OR EXISTS (SELECT 1 FROM ${signalOf(vaultId, recordId)} AND ${addressedTo(accountId)})`,
          ],
        ],
        now,
      );
      // 決めた日時より前の回しかない。時刻を変えた後に、前の回の分が届いた
      return outcome === 'no-round' ? 'done' : outcome;
    },
  };
}

/**
 * 「やった」を書く道。画面とエージェントで同じものを使い、だれが押せるかの条件だけを差し替える
 * @returns 済んだことにできる回がなければ 'no-round'
 */
function completer(d1: D1Database, donesPerDay: number) {
  const db = drizzle(d1);
  return async <Reason extends string>(
    { vaultId, recordId, through }: SignalRound,
    checks: readonly (readonly [Reason, SQL])[],
    now: number,
    /** 済ませてよい回か。`round` は、`through` までの、いちばん新しい回 */
    isAccepted: (schedule: SignalSchedule, round: number) => boolean = () => true,
  ): Promise<Reason | 'not-found' | 'daily-limit' | 'done' | 'no-round'> => {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const [[allowed], [signal]] = await db.batch([
        db.select({ outcome: firstUnmet<Reason>(checks) }).from(ONE_ROW),
        db
          .select({
            schedule: sql<string>`signal.schedule`,
            nextAt: sql<number | null>`signal.next_at`,
          })
          .from(signalOf(vaultId, recordId)),
      ]);
      if (allowed?.outcome) return allowed.outcome;
      if (!signal) return 'not-found';
      const schedule = parseSchedule(signal.schedule);
      // 後の版が書いた決まり。済んだことにせず、端末に送り直してもらう
      if (!schedule) throw new Error('unknown schedule');
      const next = completeSignal(schedule, signal, through);
      if (!next || !isAccepted(schedule, next.doneThrough)) return 'no-round';

      const [day, operationId] = [dayOf(now), crypto.randomUUID()];
      const outcome = firstUnmet<Reason | 'not-found' | 'daily-limit' | 'done' | 'changed'>([
        ...checks,
        [
          'done',
          sql`EXISTS (SELECT 1 FROM ${signalOf(vaultId, recordId)} AND coalesce(signal.done_through, -1) < ${next.doneThrough})`,
        ],
        [
          'changed',
          sql`EXISTS (SELECT 1 FROM ${signalOf(vaultId, recordId)} AND signal.schedule = ${signal.schedule} AND signal.next_at IS ${signal.nextAt})`,
        ],
        ['daily-limit', sql`${usedToday('dones', day)} < ${donesPerDay}`],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .insert(signalCounts)
          .select(sql`SELECT ${day}, 0, 1, 0, ${operationId} WHERE ${outcome} IS NULL`)
          .onConflictDoUpdate({
            target: signalCounts.day,
            set: {
              dones: sql`${signalCounts.dones} + 1`,
              operationId: sql`excluded.operation_id`,
            },
          }),
        db
          .update(reminderSignals)
          .set({ doneThrough: next.doneThrough, nextAt: next.nextAt })
          .where(
            sql`${reminderSignals.vaultId} = ${vaultId} AND ${reminderSignals.recordId} = ${recordId} AND EXISTS (SELECT 1 FROM signal_counts AS counted WHERE counted.day = ${day} AND counted.operation_id = ${operationId})`,
          ),
      ]);
      if (!decided) throw new Error('signal was not decided');
      if (decided.outcome !== 'changed') return decided.outcome ?? 'done';
    }
    // 端末は、間を空けて送り直す
    throw new Error('signal kept changing');
  };
}

interface SignalRound {
  readonly vaultId: string;
  readonly recordId: string;
  readonly through: number;
}

/** エージェントが「やった」を押せるかの条件。agent と vault が組み立て、app/ が渡す */
export interface AgentSignalAccess<Writer> {
  /** トークンと、使う保管庫が、まだ使える */
  readonly open: (writer: Writer, now: number) => SQL;
  /** それに加えて、「追加」の許可がある */
  readonly writable: (writer: Writer) => SQL;
  readonly vaultWritable: (accountId: string, vaultId: string) => SQL;
}

/**
 * エージェントの「やった」。見るだけの人のエージェントは、自分あてでも押せない
 * (docs/stage-8.md の「権限」)
 */
export const agentCompleter =
  <Writer extends { readonly accountId: string; readonly vaultId: string }>(
    d1: D1Database,
    access: AgentSignalAccess<Writer>,
    { donesPerDay }: SignalLimits,
  ) =>
  (writer: Writer, { recordId, through }: Omit<SignalRound, 'vaultId'>, now: number) => {
    const { accountId, vaultId } = writer;
    return completer(d1, donesPerDay)<'unauthenticated' | 'read-only' | 'view-only' | 'not-found'>(
      { vaultId, recordId, through },
      [
        ['unauthenticated', access.open(writer, now)],
        ['read-only', access.writable(writer)],
        ['view-only', access.vaultWritable(accountId, vaultId)],
        ['not-found', sql`EXISTS (SELECT 1 FROM ${signalOf(vaultId, recordId)})`],
      ],
      now,
      // 古い回を 1 つずつ済ませて、アプリ全体の 1 日の回数を使い切らせない
      (schedule, round) => round === through && round >= (latestRound(schedule, now) ?? 0),
    );
  };

function byVault<Signal>(
  rows: readonly (readonly [string, Signal | null])[],
): VaultSignals<Signal>[] {
  const vaults = new Map<string, Signal[]>();
  for (const [vaultId, signal] of rows) {
    const signals = vaults.get(vaultId) ?? [];
    if (signal) signals.push(signal);
    vaults.set(vaultId, signals);
  }
  return [...vaults].map(([id, signals]) => ({ id, signals }));
}

interface RecordKey {
  readonly vaultId: string | SQL;
  readonly productId: string | SQL;
}

type SignalValues = ReturnType<ReturnType<typeof signalValues>>;

/** 記録と一緒に書く合図の、文に渡す値。合図がなければ、`today` と `writesPerDay` のほかは空 */
export const signalValues =
  (writesPerDay: number) => (schedule: SignalSchedule | undefined, now: number) => ({
    schedule: schedule === undefined ? null : JSON.stringify(schedule),
    firstAt: schedule === undefined ? null : firstSignalAt(schedule, now),
    today: dayOf(now),
    writesPerDay,
  });

/**
 * 記録と同じ batch で、合図を書くか消す文。library の文に、app/ が渡す
 * (docs/stage-8.md の「サーバーに渡すもの」)
 */
export const recordSignals = {
  /** 決まりが同じなら、何も書かないので、上限も見ない */
  checks: (
    key: RecordKey,
    { schedule, today, writesPerDay }: Slots<SignalValues>,
  ): readonly (readonly ['too-many-reminders' | 'daily-limit', SQL])[] => [
    [
      'too-many-reminders',
      sql`(SELECT count(*) FROM reminder_signals AS held WHERE held.vault_id = ${key.vaultId} AND held.record_id <> ${key.productId}) < ${sql.raw(String(MAX_SIGNALS))}`,
    ],
    [
      'daily-limit',
      sql`(${scheduleOf(key)}) IS ${schedule} OR ${usedToday('writes', today)} < ${writesPerDay}`,
    ],
  ],

  put: (
    db: DrizzleD1Database,
    key: RecordKey,
    { schedule, firstAt, today }: Slots<SignalValues>,
    when: SQL,
  ): readonly BatchItem<'sqlite'>[] => {
    // 相手や回数だけを変えたら、いま知らせている回の進み具合を残す
    const isSameStart = sql`json_extract(${reminderSignals.schedule}, '$.from') = json_extract(excluded.schedule, '$.from')`;
    return [
      db
        .insert(signalCounts)
        .select(
          sql`SELECT ${today}, 1, 0, 0, '' WHERE ${when} AND (${scheduleOf(key)}) IS NOT ${schedule}`,
        )
        .onConflictDoUpdate({
          target: signalCounts.day,
          set: { writes: sql`${signalCounts.writes} + 1` },
        }),
      db
        .insert(reminderSignals)
        .select(
          sql`SELECT ${key.vaultId}, ${key.productId}, ${schedule}, NULL, NULL, 0, ${firstAt} WHERE ${when}`,
        )
        .onConflictDoUpdate({
          target: [reminderSignals.vaultId, reminderSignals.recordId],
          set: {
            schedule: sql`excluded.schedule`,
            nextAt: sql`excluded.next_at`,
            roundAt: sql`CASE WHEN ${isSameStart} THEN ${reminderSignals.roundAt} END`,
            sent: sql`CASE WHEN ${isSameStart} THEN ${reminderSignals.sent} ELSE 0 END`,
          },
          setWhere: sql`${reminderSignals.schedule} <> excluded.schedule`,
        }),
    ];
  },

  remove: (
    db: DrizzleD1Database,
    { vaultId, productId }: RecordKey,
    when: SQL,
  ): BatchItem<'sqlite'> =>
    db
      .delete(reminderSignals)
      .where(
        sql`${reminderSignals.vaultId} = ${vaultId} AND ${reminderSignals.recordId} = ${productId} AND ${when}`,
      ),
};

const scheduleOf = ({ vaultId, productId }: RecordKey) =>
  sql`SELECT held.schedule FROM reminder_signals AS held WHERE held.vault_id = ${vaultId} AND held.record_id = ${productId}`;
