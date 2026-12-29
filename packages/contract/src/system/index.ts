import * as z from 'zod';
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
    // 運営者が足そうとした人を、もう許している
    'already_listed',
    // 登録できる人の数が、上限に達した
    'people_limit_reached',
    // 使えるようにしようとした人は、もう待機リストにいない
    'not_waiting',
    // もうアカウントがあるので、許可を外せない
    'person_in_use',
    // 作り直しを申し込めない・確定できない。待つ間・取り消した・期限切れなど
    'reset_refused',
    // 元にした版が、いまの版ではない。完全に消した製品への書き込みも同じ
    'version_conflict',
    // 端末の知っている世代が違う。はじめから受け取り直す
    'generation_changed',
    // 記録を暗号化した鍵が、保管庫のいまの鍵ではない
    'vault_key_changed',
    // 記録を移す先の保管庫がないか、書けない
    'destination_unavailable',
    // 保管庫の製品の数が上限に達した
    'product_limit_reached',
    // 記録の合計が、1 人か全体の上限に達した。消すときに、記録を 1 KiB より大きくしたときも返す
    'record_storage_full',
    // ファイルの量か数が、1 人か全体の上限に達した
    'file_storage_full',
    // ファイルの ID がもう使われている。新しい ID と鍵で暗号化し直す
    'file_id_taken',
    // 製品に付いているファイルは、直接は消せない
    'file_in_use',
    // 運営者が、新しいファイルを止めている
    'uploads_paused',
    // 断片を置けたか分からない。同じものを送り直す
    'upload_failed',
    // 1 人が使えるエージェントのトークンの数に達した
    'agent_token_limit_reached',
    // エージェントのいつもの国の数が、上限に達した
    'agent_country_limit_reached',
    // 共有の保管庫では「見るだけ」の人。`forbidden` (書けないアカウント) とは分ける
    'view_only',
    // ほかの人が入れたもの。すぐに完全に消すことと、外へ移すことは、入れた本人とオーナーだけができる
    'not_creator',
    // 記録に、ほかの人が入れたファイルが付いている。完全に消すことと移すことは、オーナーだけができる
    'others_files',
    // もうその保管庫に入っている。1 人 1 つだった `/api/household` では、ほかに入っているときも返す
    'already_in_household',
    // 1 人が入れる共有の保管庫の数に達した
    'household_limit_reached',
    // 1 人がオーナーになれる共有の保管庫の数に達した
    'owned_household_limit_reached',
    // ほかの端末が、先に別の鍵の組を作っていた。受け取り直す
    'key_pair_changed',
    // 招待は使えるが、もう申し込んだ人がいる。招待の秘密を知っている人にだけ返す
    'invite_taken',
    // 同時に使える招待の数に達した
    'invite_limit_reached',
    // 保管庫の人数が上限に達した
    'household_full',
    // 控えか名札か人の並びが、読んだときから変わっている。受け取り直す
    'household_changed',
    // ほかの人が残っている保管庫は、なくせない
    'household_has_members',
    // 中身が残っている保管庫は、なくせない
    'household_not_empty',
    // 通知を使えない。機能を止めているか、送るための鍵がない
    'reminder_unavailable',
    // 通知を受ける人がいないので、知らせる日を置かない
    'reminder_not_wanted',
    // 1 つの保管庫のリマインダーの数が、上限に達した
    'too_many_reminders',
    // リマインダーを使えない。端末は、合図を外して記録だけを送り直す
    'signal_unavailable',
    'internal_error',
  ]),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;
