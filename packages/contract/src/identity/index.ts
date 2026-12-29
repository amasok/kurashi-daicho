import { EMAIL_CODE } from '@torisetsu/domain/identity';
import * as z from 'zod';
import {
  base64Url,
  base64UrlBetween,
  idSchema,
  timestampSchema,
  wrappedKeySchema,
} from '../encoding/index.ts';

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

/** 作り直しを確定する。アドレスは、申し込んだアカウントのものを使う。送り直しの決まりは登録と同じ */
export const confirmResetRequestSchema = registerRequestSchema.omit({ email: true });
export type ConfirmResetRequest = z.infer<typeof confirmResetRequestSchema>;

/** 作り直しの申し込みの様子。鍵待ちのセッションにだけ返す */
export const resetResponseSchema = z.discriminatedUnion('phase', [
  /** 切り離したアカウント。申し込みの対象ではない */
  z.strictObject({ phase: z.literal('not-applicable') }),
  /** パスキーだけで入っている。申し込むには、メールのコードで入り直す */
  z.strictObject({ phase: z.literal('email-code-required') }),
  z.strictObject({ phase: z.literal('available') }),
  /** 知らせを、まだ送れていない */
  z.strictObject({ phase: z.literal('requested') }),
  z.strictObject({
    phase: z.literal('waiting'),
    confirmableAt: timestampSchema,
    expiresAt: timestampSchema,
  }),
  z.strictObject({ phase: z.literal('confirmable'), expiresAt: timestampSchema }),
  z.strictObject({
    phase: z.literal('cancelled'),
    cancelledAt: timestampSchema,
    blockedUntil: timestampSchema,
  }),
]);
export type ResetResponse = z.infer<typeof resetResponseSchema>;

/**
 * 切り離したアカウントは、`deletedAt` に消える。`restore` は、見ることだけができる。
 * `withdrawal` は、`cancelWithdrawal` を付けて鍵を開くまで、見ることもできない
 */
const detachmentSchema = z.strictObject({
  reason: z.enum(['reset', 'restore', 'withdrawal']),
  deletedAt: timestampSchema,
});

/** 同じアドレスの、鍵を開けばよいアカウント。鍵待ちのセッションにだけ返す */
export const openableAccountsResponseSchema = z.strictObject({
  accounts: z.array(z.strictObject({ accountId: idSchema, detached: detachmentSchema.nullable() })),
});
export type OpenableAccountsResponse = z.infer<typeof openableAccountsResponseSchema>;

export const selectAccountRequestSchema = z.strictObject({ accountId: idSchema });
export type SelectAccountRequest = z.infer<typeof selectAccountRequestSchema>;

/** 切り離しと作り直しの様子。鍵を開けることを示した人にだけ返す */
export const accountStandingSchema = z.strictObject({
  detached: detachmentSchema.nullable(),
  /** 作り直す前のアカウントが残っていれば、それが消える日時 */
  previousDeletedAt: timestampSchema.nullable(),
  /** 申し込まれているか、取り消してからまだ受け付けない間 */
  reset: z
    .discriminatedUnion('state', [
      z.strictObject({ state: z.literal('requested') }),
      z.strictObject({ state: z.literal('cancelled'), cancelledAt: timestampSchema }),
    ])
    .nullable(),
});
export type AccountStandingResponse = z.infer<typeof accountStandingSchema>;

/** 付け戻すのに、メールのコードで入り直すことが要るか。パスキーで入ったセッションでは要る */
export const restoreStatusResponseSchema = z.strictObject({ emailCodeRequired: z.boolean() });
export type RestoreStatusResponse = z.infer<typeof restoreStatusResponseSchema>;

export const restoreAccountRequestSchema = z.strictObject({ authKey: authKeySchema });
export type RestoreAccountRequest = z.infer<typeof restoreAccountRequestSchema>;

export const recoveryKeyWrapResponseSchema = z.strictObject({
  version: z.int().positive(),
  wrap: wrappedKeySchema,
});
export type RecoveryKeyWrapResponse = z.infer<typeof recoveryKeyWrapResponseSchema>;

/**
 * 復旧キーを替える。`version` は、画面が読んだいまの版。`wrap` は、その次の版として包む。
 * ほかの端末が先に替えていたら断る。
 */
export const replaceRecoveryKeyRequestSchema = z.strictObject({
  authKey: authKeySchema,
  version: z.int().positive(),
  wrap: wrappedKeySchema,
});
export type ReplaceRecoveryKeyRequest = z.infer<typeof replaceRecoveryKeyRequestSchema>;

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
  /** 退会したアカウントを、取り消して開く。付けなければ、退会したものは開けない */
  cancelWithdrawal: z.literal(true).optional(),
});
export type UnlockWithAuthKeyRequest = z.infer<typeof unlockWithAuthKeyRequestSchema>;

export const deviceStatusRequestSchema = z.strictObject({
  accountId: idSchema,
  deviceId: idSchema,
  challenge: challengeSchema,
  signature: signatureSchema,
  /** アカウントの様子も受け取る。1 つ前の画面は、知らない項目が付いた応答を読めないので、頼まれたときだけ返す */
  withStanding: z.literal(true).optional(),
});
export type DeviceStatusRequest = z.infer<typeof deviceStatusRequestSchema>;
/** 端末のデータを消してよいのは、`removed` とはっきり返ったときだけ */
export const deviceStatusResponseSchema = z.strictObject({
  status: z.enum(['active', 'removed']),
  /** 外した端末には返さない */
  standing: accountStandingSchema.optional(),
});
export type DeviceStatusResponse = z.infer<typeof deviceStatusResponseSchema>;

/** 設定画面に出す、自分のアカウント */
export const accountResponseSchema = z.strictObject({
  email: emailSchema,
  /** `?with=operator` を付けて聞いた、運営者にだけ付ける。前の版の画面は、知らない項目を読めない */
  operator: z.boolean().optional(),
});
export type AccountResponse = z.infer<typeof accountResponseSchema>;

/** 運営者が見る「使える人」。運営者でなければ、下の 3 つはどれも 404 になる */
export const peopleResponseSchema = z.strictObject({
  people: z.array(
    z.strictObject({
      email: emailSchema,
      /** コマンドで入れた人・画面から足した人・許可から外れているのに、まだアカウントがある人 */
      addedBy: z.enum(['command', 'screen', 'none']),
      /** まだ登録していない・使っている・退会などで消えるのを待っている・運営者が止めた */
      state: z.enum(['waiting', 'using', 'leaving', 'stopped']),
      /** 外すときに送る ID。外せない人では null */
      removableId: idSchema.nullable(),
    }),
  ),
  /** 人数の上限。`people` の数と比べる */
  limit: z.int().positive(),
});
export type PeopleResponse = z.infer<typeof peopleResponseSchema>;

export const addPersonRequestSchema = z.strictObject({
  authKey: authKeySchema,
  email: emailSchema,
});

export const removePersonRequestSchema = z.strictObject({ id: idSchema });

/** 使えるようになるのを待つ申し込み。もう載っていても、もう使えても、同じ応答を返す */
export const joinWaitlistRequestSchema = z.strictObject({ email: emailSchema });

/** 運営者が見る、待っている人。運営者でなければ、下の 3 つも 404 になる */
export const waitlistResponseSchema = z.strictObject({
  /** `people` に出していない人も入れた数 */
  count: z.int().nonnegative(),
  /** 申し込みの古い順 */
  people: z.array(
    z.strictObject({ id: idSchema, email: emailSchema, requestedAt: timestampSchema }),
  ),
  /** ここから使えるようにしたが、知らせのメールをまだ送れていない人。`peopleResponseSchema` の `removableId` */
  unsent: z.array(idSchema),
  /** 合計の上限に達していて、新しい申し込みを断っている */
  full: z.boolean(),
});
export type WaitlistResponse = z.infer<typeof waitlistResponseSchema>;

/** 設定の入口に出す、待っている人の数 */
export const waitingCountResponseSchema = z.strictObject({ count: z.int().nonnegative() });
export type WaitingCountResponse = z.infer<typeof waitingCountResponseSchema>;

export const approveWaitingRequestSchema = z.strictObject({ authKey: authKeySchema, id: idSchema });
export const dismissWaitingRequestSchema = z.strictObject({ id: idSchema });

/** メールアドレスを変えるためのコードを申し込む。応答は `requestEmailCodeResponseSchema` で、送ったかどうかは分からない */
export const requestEmailChangeCodeRequestSchema = requestEmailCodeRequestSchema;

/** 鍵を開いてもらう前に、コードだけを確かめる。使い捨てにはしない */
export const verifyEmailChangeCodeRequestSchema = verifyEmailCodeRequestSchema;

/** 確かめたコードをもう一度付けて、切り替える。`email` は、コードを申し込んだアドレス */
export const changeEmailRequestSchema = verifyEmailChangeCodeRequestSchema.extend({
  authKey: authKeySchema,
  email: emailSchema,
});
export type ChangeEmailRequest = z.infer<typeof changeEmailRequestSchema>;

export const withdrawRequestSchema = z.strictObject({ authKey: authKeySchema });
export type WithdrawRequest = z.infer<typeof withdrawRequestSchema>;

export const removeDeviceRequestSchema = z.strictObject({
  authKey: authKeySchema,
  deviceId: idSchema,
});
export type RemoveDeviceRequest = z.infer<typeof removeDeviceRequestSchema>;

export const endOtherSessionsRequestSchema = z.strictObject({ authKey: authKeySchema });
export type EndOtherSessionsRequest = z.infer<typeof endOtherSessionsRequestSchema>;

/** 設定画面に出す、復旧キーと端末。鍵を開いた本人にだけ返す */
export const securityResponseSchema = z.strictObject({
  recoveryKey: z.strictObject({ createdAt: timestampSchema }),
  /** 覚えた端末。外したものは入れない */
  devices: z.array(
    z.strictObject({
      id: idSchema,
      /** 知らない種類があっても、一覧は出す */
      label: z.string(),
      /** 最後に鍵を開いた日時 */
      lastUsedAt: timestampSchema,
      /** 続いているセッションがあるか。なくても、メールのコードを入れれば鍵を開ける */
      signedIn: z.boolean(),
    }),
  ),
});
export type SecurityResponse = z.infer<typeof securityResponseSchema>;

/** 使える署名の種類 (COSE の番号)。望ましい順に ES256、EdDSA、RS256 */
export const PASSKEY_ALGORITHMS = [-7, -8, -257];

/** 認証器が決める、パスキーの ID */
const passkeyIdSchema = base64UrlBetween(16, 1023);
// 要求の全体は 8 KB まで
const webAuthnDataSchema = base64UrlBetween(1, 6000);

/** 認証器を足したときの種類。`external` は、操作した端末の外にあるもの (ほかの端末、セキュリティキー) */
export const passkeyLabelSchema = z.enum([...deviceLabelSchema.options, 'external']);
export type PasskeyLabel = z.infer<typeof passkeyLabelSchema>;

export const passkeyRegistrationChallengeResponseSchema = z.strictObject({
  challenge: challengeSchema,
  rpId: z.string().min(1),
  /** 登録済みのパスキー。同じ認証器に 2 つ作らせない */
  registeredIds: z.array(passkeyIdSchema),
});
export type PasskeyRegistrationChallengeResponse = z.infer<
  typeof passkeyRegistrationChallengeResponseSchema
>;

/**
 * 認証器の応答は、確かめるのに要るものだけを決めて受け取る。PRF の結果
 * (`clientExtensionResults`) が付いていたら、形が違うものとして断る。
 */
export const addPasskeyRequestSchema = z.strictObject({
  authKey: authKeySchema,
  challenge: challengeSchema,
  passkey: z.strictObject({
    id: passkeyIdSchema,
    clientDataJSON: webAuthnDataSchema,
    attestationObject: webAuthnDataSchema,
  }),
  label: passkeyLabelSchema,
  /** PRF の出力で包んだ AK。PRF が使えないパスキーでは null */
  keyWrap: wrappedKeySchema.nullable(),
});
export type AddPasskeyRequest = z.infer<typeof addPasskeyRequestSchema>;

export const removePasskeyRequestSchema = z.strictObject({
  authKey: authKeySchema,
  passkeyId: passkeyIdSchema,
});
export type RemovePasskeyRequest = z.infer<typeof removePasskeyRequestSchema>;

export const passkeyLoginChallengeResponseSchema = z.strictObject({
  challenge: challengeSchema,
  rpId: z.string().min(1),
});
export type PasskeyLoginChallengeResponse = z.infer<typeof passkeyLoginChallengeResponseSchema>;

export const logInWithPasskeyRequestSchema = z.strictObject({
  challenge: challengeSchema,
  passkey: z.strictObject({
    id: passkeyIdSchema,
    clientDataJSON: webAuthnDataSchema,
    authenticatorData: webAuthnDataSchema,
    signature: webAuthnDataSchema,
    userHandle: base64UrlBetween(1, 64),
  }),
});
export type LogInWithPasskeyRequest = z.infer<typeof logInWithPasskeyRequestSchema>;

/** 設定画面の一覧。鍵を開いた本人にだけ返す */
export const passkeysResponseSchema = z.strictObject({
  rpId: z.string().min(1),
  passkeys: z.array(
    z.strictObject({
      id: passkeyIdSchema,
      /** 知らない種類があっても、一覧は出す */
      label: z.string(),
      createdAt: timestampSchema,
      /** 鍵も開けるか。false なら、ログインだけに使える */
      opensKeys: z.boolean(),
    }),
  ),
});
export type PasskeysResponse = z.infer<typeof passkeysResponseSchema>;

/** 鍵を開けるパスキーと、その PRF の出力で包んだ AK */
export const passkeyKeyWrapsResponseSchema = z.strictObject({
  rpId: z.string().min(1),
  passkeys: z.array(z.strictObject({ id: passkeyIdSchema, keyWrap: wrappedKeySchema })),
});
export type PasskeyKeyWrapsResponse = z.infer<typeof passkeyKeyWrapsResponseSchema>;
