import { parseCalendarDate } from '@torisetsu/domain/library';
import {
  isPushEndpoint,
  MAX_REMINDER_DAYS,
  MAX_SIGNAL_PEOPLE,
  readSignalSchedule,
  type SignalSchedule,
} from '@torisetsu/domain/reminder';
import * as z from 'zod';
import { idSchema, timestampSchema } from '../encoding/index.ts';

/** 切った保管庫の数の上限。抜けた保管庫が残っていてもよいように、入れる数より多くする */
export const MAX_MUTED_VAULTS = 50;

const mutedVaultIdsSchema = z
  .array(idSchema)
  .max(MAX_MUTED_VAULTS)
  .refine((ids) => new Set(ids).size === ids.length);
const generationSchema = z.int().positive();
const changeSchema = z.int().nonnegative();

/** この端末の通知の宛先と、切った保管庫 */
export const putSubscriptionRequestSchema = z.strictObject({
  // 長い文字列を、読む前に断る
  endpoint: z.string().refine(isPushEndpoint),
  mutedVaultIds: mutedVaultIdsSchema,
  /**
   * リマインダーの合図も受けられるか。1 つ前の Service Worker は、何が届いても期限の文を出すので、
   * 新しいものが動いている端末だけが付ける。なければ受けない
   */
  signals: z.boolean().optional(),
});
export type PutSubscriptionRequest = z.infer<typeof putSubscriptionRequestSchema>;

export const removeSubscriptionRequestSchema = z.strictObject({});

/** 1 つの保管庫の、知らせる日。並びと範囲は、サーバーがいまの日付で確かめる */
export const putReminderDaysRequestSchema = z.strictObject({
  generation: generationSchema,
  /** 計算に使った、記録の変更の番号。記録がまだなければ 0 */
  change: changeSchema,
  days: z
    .array(z.string().refine((text) => parseCalendarDate(text) !== undefined))
    .max(MAX_REMINDER_DAYS),
});
export type PutReminderDaysRequest = z.infer<typeof putReminderDaysRequestSchema>;

export const reminderResponseSchema = z.strictObject({
  /** 通知を使えるか。使えない間も、宛先は消せる */
  enabled: z.boolean(),
  /** 宛先を作るときに使う公開鍵。使えなければ null */
  publicKey: z.string().nullable(),
  /** この端末の宛先。サーバーが消したときも null になる */
  subscription: z.strictObject({ mutedVaultIds: z.array(idSchema) }).nullable(),
  /** 書ける保管庫。使えなければ空 */
  vaults: z.array(
    z.strictObject({
      id: idSchema,
      /** 通知を受ける人がいて、知らせる日が要るか */
      wanted: z.boolean(),
      /** サーバーにある並びの番号。なければ null で、前に送っていても、もう一度送る */
      current: z.strictObject({ generation: generationSchema, change: changeSchema }).nullable(),
    }),
  ),
});
export type ReminderResponse = z.infer<typeof reminderResponseSchema>;

const scheduleShape = {
  repeat: z.string().max(20),
  time: z.string().max(5),
  date: z.string().max(10).optional(),
  weekdays: z.array(z.int()).max(7).optional(),
  day: z.int().optional(),
  from: timestampSchema,
  again: z.int().nonnegative(),
  to: z.union([z.literal('all'), z.array(idSchema).min(1).max(MAX_SIGNAL_PEOPLE)]),
};

/** 決まりとして使える値だけを通し、同じ決まりなら同じ形にそろえる */
const readable = (
  value: Parameters<typeof readSignalSchedule>[0],
  context: z.RefinementCtx,
): SignalSchedule => {
  const schedule = readSignalSchedule(value);
  if (schedule) return schedule;
  context.addIssue({ code: 'custom', message: 'unusable schedule' });
  return z.NEVER;
};

/** 合図の決まり。記録の `schedule` から、文を出すかどうかを除いたもの (docs/stage-8.md) */
export const signalScheduleSchema = z.strictObject(scheduleShape).transform(readable);

/**
 * いま開ける保管庫の合図。受け取る形は、知らない項目を捨てて読む。後から項目を足しても、
 * 1 つ前の画面と Service Worker を止めないため
 */
export const signalsResponseSchema = z.object({
  /** リマインダーを使えるか。使えなければ、ほかは空 */
  enabled: z.boolean(),
  accountId: idSchema,
  vaults: z.array(
    z.object({
      id: idSchema,
      signals: z.array(
        z.object({
          /** 記録の ID */
          id: idSchema,
          /** 知らない決まりなら null */
          schedule: z.object(scheduleShape).transform(readable).nullable().catch(null),
          /** どの回まで済んだか */
          doneThrough: timestampSchema.nullable(),
        }),
      ),
    }),
  ),
});
export type SignalsResponse = z.infer<typeof signalsResponseSchema>;

/** `now=1` なら、いま知らせているものだけを返す。Service Worker が、出す文を決めるのに使う */
export const signalsQuerySchema = z.strictObject({ now: z.literal('1').optional() });

export const currentSignalsResponseSchema = z.object({
  enabled: z.boolean(),
  accountId: idSchema,
  vaults: z.array(
    z.object({
      id: idSchema,
      /** 自分あてで、いま知らせているもの */
      signals: z.array(z.object({ id: idSchema, version: z.int().positive() })),
    }),
  ),
  /** 期限の通知の日か */
  deadlines: z.boolean(),
});
export type CurrentSignalsResponse = z.infer<typeof currentSignalsResponseSchema>;

/** 「やった」。どの回までか。応答に中身はない */
export const completeSignalRequestSchema = z.strictObject({ through: timestampSchema });
export type CompleteSignalRequest = z.infer<typeof completeSignalRequestSchema>;
