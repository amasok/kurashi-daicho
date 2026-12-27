import { parseCalendarDate } from '@torisetsu/domain/library';
import { isPushEndpoint, MAX_REMINDER_DAYS } from '@torisetsu/domain/reminder';
import * as z from 'zod';
import { idSchema } from '../encoding/index.ts';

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
