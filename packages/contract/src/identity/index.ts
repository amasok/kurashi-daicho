import { EMAIL_CODE } from '@torisetsu/domain/identity';
import { z } from 'zod';
import { base64Url, idSchema, timestampSchema, wrappedKeySchema } from '../encoding/index.ts';

const emailSchema = z.string().max(320);
const authKeySchema = base64Url(32);
const challengeSchema = base64Url(32);
const signatureSchema = base64Url(64);

/** 中身のない要求。書き込みは、どれも JSON で送る */
export const emptyRequestSchema = z.strictObject({});

/** 端末の表示名は、端末の種類だけにする。人の名前が入らないように、選べる値を決めておく */
export const deviceLabelSchema = z.enum([
  'iphone',
  'ipad',
  'android',
  'mac',
  'windows',
  'linux',
  'chromeos',
  'other',
]);

/** 「この端末を覚える」を選んだときに登録する端末 */
export const newDeviceSchema = z.strictObject({
  id: idSchema,
  /** 圧縮しない P-256 の点 (先頭は 4) */
  publicKey: base64Url(65).regex(/^B[A-P]/),
  label: deviceLabelSchema,
});
export type NewDevice = z.infer<typeof newDeviceSchema>;

export const requestEmailCodeRequestSchema = z.strictObject({ email: emailSchema });
/** 送らなかったときも、同じ応答を返す */
export const requestEmailCodeResponseSchema = z.strictObject({ requestId: idSchema });
export type RequestEmailCodeResponse = z.infer<typeof requestEmailCodeResponseSchema>;

export const verifyEmailCodeRequestSchema = z.strictObject({
  requestId: idSchema,
  code: z.string().regex(new RegExp(`^[0-9]{${String(EMAIL_CODE.digits)}}$`)),
});

/** `sessionId` は、端末の署名の対象に入れる。セッションのトークンではない */
export const sessionResponseSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('registration'), expiresAt: timestampSchema }),
  z.strictObject({
    state: z.literal('key-pending'),
    sessionId: idSchema,
    accountId: idSchema,
    expiresAt: timestampSchema,
  }),
  z.strictObject({
    state: z.literal('open'),
    sessionId: idSchema,
    accountId: idSchema,
    /** 覚えない端末では null */
    deviceId: idSchema.nullable(),
    expiresAt: timestampSchema,
  }),
]);
export type SessionResponse = z.infer<typeof sessionResponseSchema>;

/** 送り直すときは、`registrationId` も含めて前と同じ内容を送る */
export const registerRequestSchema = z.strictObject({
  registrationId: idSchema,
  email: emailSchema,
  accountId: idSchema,
  authKey: authKeySchema,
  /** 復旧キーで包んだ AK (版は 1) */
  recoveryKeyWrap: wrappedKeySchema,
  /** 自分だけの保管庫と、AK から導いた鍵で包んだ VK (版は 1) */
  vault: z.strictObject({ id: idSchema, keyWrap: wrappedKeySchema }),
  /** 覚えない端末では null */
  device: newDeviceSchema.nullable(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const recoveryKeyWrapResponseSchema = z.strictObject({
  version: z.int().positive(),
  wrap: wrappedKeySchema,
});
export type RecoveryKeyWrapResponse = z.infer<typeof recoveryKeyWrapResponseSchema>;

export const challengeResponseSchema = z.strictObject({ challenge: challengeSchema });
export type ChallengeResponse = z.infer<typeof challengeResponseSchema>;

export const unlockWithDeviceRequestSchema = z.strictObject({
  deviceId: idSchema,
  challenge: challengeSchema,
  signature: signatureSchema,
});

export const unlockWithAuthKeyRequestSchema = z.strictObject({
  authKey: authKeySchema,
  /** 覚えない端末では null */
  device: newDeviceSchema.nullable(),
});

export const deviceStatusRequestSchema = z.strictObject({
  accountId: idSchema,
  deviceId: idSchema,
  challenge: challengeSchema,
  signature: signatureSchema,
});
/** 端末のデータを消してよいのは、`removed` とはっきり返ったときだけ */
export const deviceStatusResponseSchema = z.strictObject({ status: z.enum(['active', 'removed']) });
export type DeviceStatusResponse = z.infer<typeof deviceStatusResponseSchema>;

/** 設定画面に出す、自分のアカウント */
export const accountResponseSchema = z.strictObject({ email: emailSchema });
export type AccountResponse = z.infer<typeof accountResponseSchema>;
