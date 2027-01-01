import type { DetachReason, EmailAddress, ResetRequest } from '@torisetsu/domain/identity';
import type { KeyPendingSession, OpenSession, Session } from './session.ts';

/** サーバーの鍵で守る値。鍵は用途ごとに別のものを使う */
export interface EmailProtector {
  /** アドレスを探すための値 */
  lookupHmac(email: EmailAddress): Promise<string>;
  /** 申し込みの ID と結び付けた、コードの HMAC */
  codeHmac(requestId: string, code: string): Promise<string>;
  /**
   * アドレスを変えるためのコードの HMAC。ログインのコードとは混ぜて使えない。アカウントと、申し込んだ
   * ときのアドレスにも結び付け、間に別の変更が済んでいたら使えなくする
   */
  changeCodeHmac(
    use: { requestId: string; accountId: string; currentHmac: string },
    code: string,
  ): Promise<string>;
  encrypt(email: EmailAddress, accountId: string): Promise<EncryptedEmail>;
  /** アドレスを開く。メールを送るときと、本人か運営者に見せるときだけに使う */
  decrypt(email: EncryptedEmail, accountId: string): Promise<EmailAddress>;
  /** 画面から足した人のアドレス。アカウントのものとは、入れ替えて使えない */
  encryptAllowed(email: EmailAddress, id: string): Promise<EncryptedEmail>;
  decryptAllowed(email: EncryptedEmail, id: string): Promise<EmailAddress>;
  /** 待機リストのアドレス。ほかのものとは、入れ替えて使えない */
  encryptWaiting(email: EmailAddress, id: string): Promise<EncryptedEmail>;
  decryptWaiting(email: EncryptedEmail, id: string): Promise<EmailAddress>;
}

export interface EncryptedEmail {
  readonly ciphertext: string;
  readonly keyVersion: number;
}

/**
 * アドレスを許しているもの。`command` は、コマンドで入れる秘密の値 (`EMAIL_RECIPIENT_ALLOWLIST`)、
 * `screen` は、運営者が画面から足したもの
 */
export type AllowedBy = 'command' | 'screen';

/** 画面から足した人 */
export interface AddedPerson extends EncryptedEmail {
  readonly id: string;
  readonly emailHmac: string;
}

/** アドレスを持っている、残しておく間のアカウント */
export interface AddressHolder extends EncryptedEmail {
  readonly accountId: string;
  readonly emailHmac: string;
  /** `leaving` は、退会や作り直しで切り離され、消えるのを待っている */
  readonly state: 'using' | 'leaving' | 'stopped';
}

/** 待機リストの 1 つの申し込み */
export interface WaitingPerson extends AddedPerson {
  readonly requestedAt: number;
}

/**
 * - `listed`: もう許している
 * - `crowded`: 人数の上限に達している
 * - `not-waiting`: 待機リストから足そうとしたが、もう載っていない
 */
export type AddPersonOutcome =
  'added' | 'listed' | 'crowded' | 'daily-limit' | 'refused' | 'not-waiting';

/** `in-use` は、アカウントがあって外せない。もういない人は `removed` にする */
export type RemovePersonOutcome = 'removed' | 'in-use' | 'daily-limit' | 'refused';

/** コードと知らせを受け取り、登録できる人 (docs/stage-2.md の「許可リスト」) */
export interface AllowedPeople {
  /** 許していなければ undefined。どの答えでも、DB を同じ回数だけ読む */
  find(emailHmac: string): Promise<AllowedBy | undefined>;
  /** いまのアドレスが秘密の値にあるアカウントの、開いたセッションか */
  isOperator(session: OpenSession, now: number): Promise<boolean>;
  /** 運営者のアカウント。何人もいれば、いちばん先に登録した人。いなければ undefined */
  findOperator(): Promise<string | undefined>;
  list(now: number): Promise<{
    readonly commanded: readonly { readonly email: EmailAddress; readonly emailHmac: string }[];
    /** 足した順 */
    readonly added: readonly AddedPerson[];
    readonly holders: readonly AddressHolder[];
    /** 人数の上限 */
    readonly limit: number;
  }>;
  /**
   * 運営者であること、鍵の証し、人数と 1 日の回数を、書く文の条件で確かめる。
   * 足せたら、同じアドレスの待機リストの申し込みを消す。
   * @param notice 待機リストから足すとき。その申し込みがまだあることも確かめ、知らせを一緒に書く
   */
  add(
    person: AddedPerson,
    proof: KeyProof,
    from?: { readonly waitingId: string; readonly notice: Notice },
  ): Promise<AddPersonOutcome>;
  /** 運営者であることと、使っているアカウントがないことを、書く文の条件で確かめる */
  remove(id: string, session: OpenSession, now: number): Promise<RemovePersonOutcome>;
  /** 待っている人。もう許している人は除き、同じアドレスは、いちばん古い申し込みにまとめる */
  waiting(
    now: number,
    limit: number,
  ): Promise<{
    /** `limit` で切らない数 */
    readonly count: number;
    /** 申し込みの古い順 */
    readonly people: readonly WaitingPerson[];
    /** 待機リストから足したが、まだ知らせを送れていない人の ID (`AddedPerson` の `id`) */
    readonly unsent: readonly string[];
    /** 合計の上限に達していて、新しい申し込みを断っている */
    readonly full: boolean;
  }>;
  /** `waiting` の `count` だけ */
  countWaiting(now: number): Promise<number>;
  /**
   * 運営者に見せない行 (もう許している人のものと、同じアドレスの 2 つ目から) のうち、古いものを消す。
   * 見えない行だけで合計の上限が埋まり、だれも申し込めなくなるのを防ぐ
   */
  tidyWaiting(now: number): Promise<void>;
  findWaiting(id: string, now: number): Promise<WaitingPerson | undefined>;
  /**
   * 同じアドレスの申し込みを、まとめて消す。運営者であることを、書く文の条件で確かめる。もういなければ、何もしない。
   * 消せるのは、申し込みで書いた行だけなので、回数は数えない
   */
  dismiss(id: string, session: OpenSession, now: number): Promise<void>;
}

/** 使えるようになるのを待つ人の申し込み (docs/stage-2.md の「待機リスト」) */
export interface Waitlist {
  /**
   * 1 行足す。もう載っている人も、許している人も、確かめずに同じ文で足す。
   * 1 日の数か、合計の上限に達していたら、だれの申し込みでも 1 行も書かずに false を返す
   */
  join(person: WaitingPerson & { readonly expiresAt: number }): Promise<boolean>;
}

export interface Mailer {
  /** 送れなかったときは例外にする */
  sendCode(to: EmailAddress, code: string, purpose: CodePurpose): Promise<void>;
  sendNotice(to: EmailAddress, notice: Notice): Promise<void>;
}

/** コードの用途。`email-change` は、新しいアドレスに送る */
export type CodePurpose = 'login' | 'email-change';

export interface EmailLimits {
  /** アプリ全体で、1 日 (UTC) に送るコードの数 */
  readonly perDay: number;
  /** アプリ全体で、1 か月 (UTC) に送るコードの数 */
  readonly perMonth: number;
  /** 知らせのメールの数。コードで使い切られないように、別に数える */
  readonly noticesPerDay: number;
  readonly noticesPerMonth: number;
}

/** ログインしていない人の要求で DB に書くもの */
export type AnonymousWrite = 'email-code' | 'challenge';

/** アプリ全体で、1 日 (UTC) に受け付ける数 */
export type AnonymousWriteLimits = Readonly<Record<AnonymousWrite, number>>;

export interface AnonymousWrites {
  /**
   * 1 回分の枠を取る。だれの要求でも同じに数える。達していたら、1 行も書かずに false を返す。
   * DB の無料の枠を、だれでも呼べる API だけで使い切られないようにするため (docs/cost.md)。
   */
  reserve(write: AnonymousWrite, now: number): Promise<boolean>;
}

/** ログインした人の、小さな書き込みの枠。達していたら、1 行も書かずに false を返す */
export interface OwnWrites {
  /** 鍵待ちの間の書き込み。ほかの人の書き込みでは断らない */
  reservePending(
    session: KeyPendingSession,
    write: 'unlock-challenge' | 'select-account',
    now: number,
  ): Promise<boolean>;
  /** 署名を確かめた後に呼ぶ。パスキーを持たない人には、減らせない */
  reservePasskeyLogin(accountId: string, now: number): Promise<boolean>;
  reservePasskeyChallenge(session: OpenSession, now: number): Promise<boolean>;
}

export interface EmailCodeRequest {
  readonly requestId: string;
  /** 申し込んだブラウザ。アドレスを変えるときは、申し込んだセッション */
  readonly cookieHash: string;
  readonly emailHmac: string;
  readonly codeHmac: string;
  readonly sent: boolean;
  readonly expiresAt: number;
}

/** 入れられたコード */
export interface CodeAttempt {
  readonly requestId: string;
  readonly cookieHash: string;
  readonly codeHmac: string;
  readonly now: number;
}

export interface EmailCodeStore {
  /**
   * 送る枠を 1 つ取る。上限を確かめるのと数えるのを、1 つの文で行う。
   * 許可していないアドレスでも同じ文を流す。その分は、全体の数には入れない。
   */
  reserveSend(emailHmac: string, allowed: boolean, now: number): Promise<boolean>;
  /** 同じブラウザの前の申し込みを消し、新しい申し込みを置く */
  replaceRequest(request: EmailCodeRequest, previousCookieHash: string): Promise<void>;
  /** 間違いを数えながら確かめる。合っていたら使い捨てにする */
  consumeCode(attempt: CodeAttempt): Promise<CheckedCode>;
  /** `consumeCode` と同じだが、合っていても使い捨てにしない。使うのは `AccountStore.changeEmail` */
  checkCode(attempt: CodeAttempt): Promise<CheckedCode>;
}

export interface CheckedCode {
  /** コードを申し込んだアドレス。合っていなければ undefined */
  readonly emailHmac: string | undefined;
  /** 間違いが、運営者に知らせる数に達した。アプリ全体で、1 日 (UTC) に 1 度だけ true になる */
  readonly alarming: boolean;
}

export interface AccountSummary {
  readonly id: string;
  readonly disabled: boolean;
  readonly detached: boolean;
  readonly registrationId: string;
  readonly authKeyHash: string;
}

/** 切り離したアカウント */
export interface Detachment {
  readonly reason: DetachReason;
  readonly detachedAt: number;
}

export interface OpenableAccount {
  readonly id: string;
  readonly detachment: Detachment | null;
}

/** 切り離しと作り直しの様子 */
export interface AccountRecord {
  readonly detachment: Detachment | null;
  /** 同じアドレスで、付け戻せるアカウントのうち、いちばん後に切り離したものの日時 */
  readonly previousDetachedAt: number | null;
  /** 同じアドレスのアカウントが、最後に切り離された日時。付け戻しは、この後にコードで入った人に限る */
  readonly lastDetachedAt: number | null;
  readonly reset: ResetRequest | undefined;
}

export interface AccountStore {
  /** アドレスを持つアカウント。なければ、切り離して残しておく間のもののうち、最後に切り離したもの */
  findByEmail(emailHmac: string, now: number): Promise<AccountSummary | undefined>;
  findEmail(accountId: string): Promise<(EncryptedEmail & { hmac: string }) | undefined>;
  findRecord(accountId: string, now: number): Promise<AccountRecord | undefined>;
  /**
   * 鍵待ちの人が、鍵を開けばよいアカウント。メールのコードで入った人には、同じアドレスの
   * 切り離したものも返す。パスキーで入った人には、そのパスキーの持ち主だけを返す。
   */
  listOpenable(session: KeyPendingSession, now: number): Promise<OpenableAccount[]>;
  /**
   * 作り直しで切り離されたアカウントに、アドレスを付け戻す。いまアドレスを持っているほうは、
   * 奪い返せないように切り離す。メールのコードで入ったセッションだけができる。
   * 付け戻せなければ、何も変えずに false を返す。
   */
  restore(change: KeyChange): Promise<boolean>;
  /**
   * メールアドレスを替える。コードが合っていること、いまのアドレスが `from` のままなこと、新しいアドレスを
   * だれも持っていないこと、許されたままなこと、切り離していないことを、書く文の条件で確かめる。
   * まだ送れていない知らせは、この知らせも含めて、前のアドレスに送る。前のアドレスのコードで入った鍵待ちのセッションは消す。
   */
  changeEmail(
    replacement: {
      readonly from: string;
      readonly to: EncryptedEmail & { readonly hmac: string; readonly allowedBy: AllowedBy };
      readonly code: CodeAttempt;
    },
    change: KeyChange,
  ): Promise<boolean>;
  /** 残しておく間の、切り離したものも含めて、アドレスを持つアカウントがあるか */
  isEmailTaken(emailHmac: string, now: number): Promise<boolean>;
  /**
   * 退会する。すべてのセッションを消し、端末を外し、エージェントを止める。30 日の間は取り消せる
   * (`SessionStore.open`)。切り離したアカウントではできない。
   */
  withdraw(change: KeyChange): Promise<boolean>;
  /** いまの版の復旧キーで包んだ AK */
  findRecoveryKeyWrap(
    accountId: string,
  ): Promise<{ version: number; wrap: string; createdAt: number } | undefined>;
  /**
   * 復旧キーを次の版に替え、前の版の包みを消す。いまの版が `version` のときだけ替える。
   * 替えられなければ、どの版も変えない。
   */
  replaceRecoveryKey(
    replacement: { version: number; wrap: string },
    change: KeyChange,
  ): Promise<LimitedOutcome>;
}

export interface Device {
  readonly id: string;
  readonly publicKey: string;
  readonly label: string;
}

export interface DeviceSummary {
  readonly id: string;
  readonly label: string;
  readonly lastUsedAt: number;
  /** 続いているセッションがあるか */
  readonly signedIn: boolean;
}

/**
 * その場の authKey が要る、鍵の変更。どの保存の操作も、開いたセッションが続いていること、
 * アカウントが有効なこと、authKey が合うこと、端末が外されていないことを、書く文の条件で確かめ、
 * 変更と知らせを両方書くか、どちらも書かない。
 */
export interface KeyChange extends KeyProof {
  readonly notice: Notice;
}

/** その場で鍵を開いた証し */
export interface KeyProof {
  readonly session: OpenSession;
  readonly authKeyHash: string;
  readonly now: number;
}

/** 1 日の回数に上限のある変更の結果。`unchanged` は、変えるものがなかった */
export type LimitedOutcome = 'changed' | 'unchanged' | 'daily-limit' | 'refused';

export interface DeviceStore {
  /** 外した端末も返す */
  find(
    accountId: string,
    deviceId: string,
  ): Promise<{ publicKey: string; removed: boolean } | undefined>;
  /** 外していないもの。最後に使った順 */
  list(accountId: string, now: number): Promise<DeviceSummary[]>;
  /** 端末を外し、そのセッションも消す。もう外れているか、別の人の端末なら false を返す */
  remove(deviceId: string, change: KeyChange): Promise<boolean>;
  /** 外したものも含めて、端末を登録したことがあるか */
  hasAny(accountId: string): Promise<boolean>;
}

export interface SessionStore {
  /**
   * 期限切れ、無効にしたアカウント、残す日数を過ぎたアカウント、外した端末のセッションは返さない。
   * `resetPending` は、そのアカウントの作り直しが申し込まれているか。
   */
  find(
    tokenHash: string,
    now: number,
  ): Promise<{ session: Session; resetPending: boolean } | undefined>;
  /** 鍵待ちのセッションの相手を、同じアドレスの別のアカウントに替える (`listOpenable` のもの) */
  selectAccount(session: KeyPendingSession, accountId: string, now: number): Promise<boolean>;
  /** 新しいセッションを置き、前のものを消す */
  start(session: Session, previousTokenHash: string | undefined): Promise<void>;
  /**
   * 鍵待ちのセッションを、開いたものに替える。鍵待ちのセッションが続いていること、アカウントが
   * 有効なこと、証しが合うことを、書く文の条件で確かめる。書けなかったら undefined を返す。
   * 作り直しが申し込まれていれば、取り消す。書いた知らせだけを返す。
   * 退会したアカウントは、メールのコードで入り、`cancelWithdrawal` を付けて authKey を示したときだけ、
   * 退会を取り消して開く。
   */
  open(
    session: OpenSession,
    pending: KeyPendingSession,
    proof: OpenProof,
    notices: {
      readonly deviceAdded: Notice;
      readonly resetCancelled: Notice;
      readonly withdrawalCancelled: Notice;
    },
    now: number,
  ): Promise<Notice[] | undefined>;
  /** 同じ端末のセッションも、まとめて消す */
  end(tokenHash: string): Promise<void>;
  /**
   * 同じアカウントの、いまのセッション以外をすべて消す。鍵待ちのものも消し、エージェントもすべて止める。
   * 終える相手がいなければ、1 行も書かない
   */
  endOthers(change: KeyChange): Promise<LimitedOutcome>;
}

export type OpenProof =
  /** 端末の署名を確かめた公開鍵 */
  | { readonly kind: 'device'; readonly deviceId: string; readonly publicKey: string }
  | {
      readonly kind: 'auth-key';
      readonly authKeyHash: string;
      /** 一緒に登録する端末 */
      readonly device: Device | null;
      /** 退会したアカウントなら、取り消して開く */
      readonly cancelWithdrawal: boolean;
    };

export type ChallengeUse =
  | { readonly purpose: 'unlock' | 'passkey-registration'; readonly sessionId: string }
  | { readonly purpose: 'device-status' | 'passkey-login' };

export interface ChallengeStore {
  add(value: string, use: ChallengeUse, expiresAt: number): Promise<void>;
  /** 確かめるのと同時に消す */
  consume(value: string, use: ChallengeUse, now: number): Promise<boolean>;
}

/** 認証器の応答のうち、確かめるのに使うもの。どれも base64url */
export interface PasskeyAttestation {
  readonly id: string;
  readonly clientDataJSON: string;
  readonly attestationObject: string;
}

export interface PasskeyAssertion {
  readonly id: string;
  readonly clientDataJSON: string;
  readonly authenticatorData: string;
  readonly signature: string;
  readonly userHandle: string;
}

export interface PasskeyCredential {
  readonly publicKey: string;
  readonly signCount: number;
}

/**
 * WebAuthn の応答を確かめる。使い捨ての値・origin・rp.id・本人確認 (UV)・署名のどれかが
 * 合わなければ undefined を返し、理由は返さない。
 */
export interface PasskeyVerifier {
  /** 環境ごとに固定の値 */
  readonly rpId: string;
  verifyAttestation(
    attestation: PasskeyAttestation,
    challenge: string,
  ): Promise<PasskeyCredential | undefined>;
  /** 新しい署名の回数を返す。前から増えているかは、`PasskeyStore.logIn` が確かめる */
  verifyAssertion(
    assertion: PasskeyAssertion,
    challenge: string,
    publicKey: string,
  ): Promise<number | undefined>;
}

export interface NewPasskey extends PasskeyCredential {
  readonly id: string;
  readonly label: string;
  /** PRF の出力で包んだ AK。PRF が使えなければ null */
  readonly wrap: string | null;
}

export interface PasskeySummary {
  readonly id: string;
  readonly label: string;
  readonly wrap: string | null;
  readonly createdAt: number;
}

export interface PasskeyStore {
  /** 足した順 */
  list(accountId: string): Promise<PasskeySummary[]>;
  find(id: string): Promise<(PasskeyCredential & { accountId: string }) | undefined>;
  /** 同じ ID がもうあるときと、数の上限に達しているときは、書かずに false を返す */
  add(passkey: NewPasskey, change: KeyChange): Promise<boolean>;
  /** パスキーとその包みを消す。それで始めたセッションも消える。なければ false を返す */
  remove(id: string, change: KeyChange): Promise<boolean>;
  /**
   * 署名を確かめたパスキーで、セッションを始める。パスキーが変わっていないこと、アカウントが
   * 有効なこと、署名の回数が戻っていないことを、書く文の条件で確かめる。
   */
  logIn(
    session: KeyPendingSession,
    passkey: { id: string; publicKey: string },
    newSignCount: number,
    previousTokenHash: string | undefined,
    now: number,
  ): Promise<boolean>;
}

export const NOTICE_KINDS = [
  'passkey-added',
  'passkey-removed',
  'recovery-key-replaced',
  'device-removed',
  'other-sessions-ended',
  'device-added',
  'reset-requested',
  'reset-cancelled',
  'account-reset',
  'account-restored',
  'agent-connected',
  'email-changed',
  'withdrawn',
  'withdrawal-cancelled',
  'waitlist-approved',
  'agent-blocked',
  'code-failures',
  'takeover-requested',
  'taken-over',
] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/**
 * 共有の保管庫のオーナーの引き継ぎを、いまのオーナーに知らせるもの (docs/takeover.md)。許可リストから外れたアドレスにも送る。
 * 送らないと、使える人から外れたオーナーに知らせないまま、替わるか、申し出が進まなくなる
 */
export const TAKEOVER_NOTICES: readonly NoticeKind[] = ['takeover-requested', 'taken-over'];

/** アカウントを失うことにつながる知らせ。枠を別に取っておき、送り直すときも先に送る */
export const IMPORTANT_NOTICES: readonly NoticeKind[] = [
  'reset-requested',
  'account-reset',
  'account-restored',
  'email-changed',
  'withdrawn',
  ...TAKEOVER_NOTICES,
];

/** 鍵は変わっていない知らせ。ほかの知らせの枠を使い切らないように、数を別にし、いつも後に送る */
export const LATER_NOTICES: readonly NoticeKind[] = ['agent-blocked'];

/** 鍵の変更などを、本人に知らせるメール */
export interface Notice {
  readonly id: string;
  /** 送る相手。`waitlist-approved` では、相手にまだアカウントがないので、足した運営者 */
  readonly accountId: string;
  readonly kind: NoticeKind;
  readonly createdAt: number;
  /** これを過ぎたら、送り直すのをやめる */
  readonly expiresAt: number;
  /** 送る先。なければ、いまのアドレス */
  readonly email?: EncryptedEmail;
}

export interface NoticeStore {
  /**
   * まだ送れていないもの。大事な知らせを先に、それぞれアカウントごとに順番に、古いものから limit 件まで。
   * その日に送れる数を超える分は返さない
   */
  listUnsent(createdBefore: number, now: number, limit: number): Promise<Notice[]>;
  /**
   * 送る枠を 1 つ取る。コードの数には入れない。宛先ごとと全体の両方で数え、大事な知らせと、
   * 送り直しの分を取っておく
   * @param to.resending 1 日 1 回の送り直し。すぐに送るときより、枠を多く使える
   */
  reserveSend(
    notice: Notice,
    to: { readonly emailHmac: string; readonly resending: boolean },
    now: number,
  ): Promise<boolean>;
  remove(id: string): Promise<void>;
  /** 送れた知らせを消す。作り直しの申し込みか、引き継ぎの申し出の知らせなら、待つ日数を数え始める */
  markSent(notice: Notice, now: number): Promise<void>;
}

/** 本人の鍵の組。共有の保管庫の鍵を受け渡しする (docs/stage-5.md の「鍵」) */
export interface KeyPair {
  readonly publicKey: string;
  /** AK から導いた鍵で包んだ秘密鍵 */
  readonly wrap: string;
}

export interface KeyPairStore {
  find(accountId: string): Promise<KeyPair | undefined>;
}

/** 作り直しの申し込み。日時の条件は domain の `resetPhase` と同じで、書く文の中で確かめる */
export interface ResetStore {
  /** メールのコードで入った鍵待ちのセッションから申し込む。日時は知らせと同じにする */
  request(session: KeyPendingSession, notice: Notice): Promise<boolean>;
  /** 申し込まれていれば取り消し、知らせを書く */
  cancel(notice: Notice): Promise<boolean>;
}

export interface IdentityDependencies {
  readonly allowedPeople: AllowedPeople;
  /** 受け付けていなければ null */
  readonly waitlist: Waitlist | null;
  readonly protector: EmailProtector;
  readonly mailer: Mailer;
  readonly anonymousWrites: AnonymousWrites;
  readonly ownWrites: OwnWrites;
  readonly emailCodes: EmailCodeStore;
  readonly accounts: AccountStore;
  readonly devices: DeviceStore;
  readonly sessions: SessionStore;
  readonly challenges: ChallengeStore;
  readonly passkeys: PasskeyStore;
  readonly passkeyVerifier: PasskeyVerifier;
  readonly notices: NoticeStore;
  readonly resets: ResetStore;
  readonly keyPairs: KeyPairStore;
  readonly now: () => number;
}
