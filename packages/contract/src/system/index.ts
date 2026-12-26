import { z } from 'zod';
import '../encoding/index.ts';

export const environmentSchema = z.enum(['local', 'development', 'production']);

export const healthResponseSchema = z.strictObject({
  status: z.literal('ok'),
  environment: environmentSchema,
  version: z.string().min(1),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;

/** すべての API に共通の失敗の形。理由の詳しい中身は入れない。 */
export const errorResponseSchema = z.strictObject({
  error: z.enum([
    // 要求の形
    'invalid_request',
    'payload_too_large',
    'unsupported_media_type',
    'too_many_requests',
    // アプリ全体で、1 日に受け付ける数に達した。UTC の次の日まで断る
    'daily_limit_reached',
    'not_found',
    // セッションがない・切れた。端末のデータは消さない
    'unauthenticated',
    // 別のサイトからの要求か、いまのセッションではできない操作
    'forbidden',
    // コードが違う・期限切れ・回数超過・送っていない。どれなのかは返さない
    'code_rejected',
    // 端末の署名か authKey が合わない
    'proof_rejected',
    // パスキーで入れない・足せない。知らないパスキーなのか、無効なのかなどは返さない
    'passkey_rejected',
    'already_registered',
    // 作り直しを申し込めない・確定できない。待つ間・取り消した・期限切れなど
    'reset_refused',
    'internal_error',
  ]),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
