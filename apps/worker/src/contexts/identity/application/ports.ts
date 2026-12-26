import type { EmailAddress } from '@torisetsu/domain/identity';
import type { KeyPendingSession, OpenSession, Session } from './session.ts';

/** サーバーの鍵で守る値。鍵は用途ごとに別のものを使う */
export interface EmailProtector {
  /** アドレスを探すための値 */
  lookupHmac(email: EmailAddress): Promise<string>;
  /** 申し込みの ID と結び付けた、コードの HMAC */
  codeHmac(requestId: string, code: string): Promise<string>;
  encrypt(email: EmailAddress, accountId: string): Promise<EncryptedEmail>;
  /** アドレスを開く。メールを送るときと、本人に見せるときだけに使う */
  decrypt(email: EncryptedEmail, accountId: string): Promise<EmailAddress>;
}

export interface EncryptedEmail {
  readonly ciphertext: string;
  readonly keyVersion: number;
}

export interface Mailer {
  /** 送れなかったときは例外にする */
  sendCode(to: EmailAddress, code: string): Promise<void>;
}

export interface EmailLimits {
  /** アプリ全体で、1 日 (UTC) に送るコードの数 */
  readonly perDay: number;
  /** アプリ全体で、1 か月 (UTC) に送るコードの数 */
  readonly perMonth: number;
}

export interface EmailCodeRequest {
  readonly requestId: string;
  readonly cookieHash: string;
  readonly emailHmac: string;
  readonly codeHmac: string;
  readonly sent: boolean;
  readonly expiresAt: number;
}

export interface EmailCodeStore {
  /**
   * 送る枠を 1 つ取る。上限を確かめるのと数えるのを、1 つの文で行う。
   * 許可していないアドレスでも同じ文を流す。その分は、全体の数には入れない。
   */
  reserveSend(emailHmac: string, allowed: boolean, now: number): Promise<boolean>;
  /** 同じブラウザの前の申し込みを消し、新しい申し込みを置く */
  replaceRequest(request: EmailCodeRequest, previousCookieHash: string): Promise<void>;
  /** 間違いを数えながら確かめる。合っていたら使い捨てにし、アドレスの HMAC を返す */
  consumeCode(attempt: {
    requestId: string;
    cookieHash: string;
    codeHmac: string;
    now: number;
  }): Promise<string | undefined>;
}

export interface AccountSummary {
  readonly id: string;
  readonly disabled: boolean;
  readonly registrationId: string;
  readonly authKeyHash: string;
}

export interface AccountStore {
  findByEmail(emailHmac: string): Promise<AccountSummary | undefined>;
  findEmail(accountId: string): Promise<EncryptedEmail | undefined>;
  /** いまの版の復旧キーで包んだ AK */
  findRecoveryKeyWrap(accountId: string): Promise<{ version: number; wrap: string } | undefined>;
}

export interface Device {
  readonly id: string;
  readonly publicKey: string;
  readonly label: string;
}

export interface DeviceStore {
  /** 外した端末も返す */
  find(
    accountId: string,
    deviceId: string,
  ): Promise<{ publicKey: string; removed: boolean } | undefined>;
  /** 外したものも含めて、端末を登録したことがあるか */
  hasAny(accountId: string): Promise<boolean>;
}

export interface SessionStore {
  /** 期限切れ、無効にしたアカウント、外した端末のセッションは返さない */
  find(tokenHash: string, now: number): Promise<Session | undefined>;
  /** 新しいセッションを置き、前のものを消す */
  start(session: Session, previousTokenHash: string | undefined): Promise<void>;
  /**
   * 鍵待ちのセッションを、開いたものに替える。鍵待ちのセッションが続いていること、アカウントが
   * 有効なこと、証しが合うことを、書く文の条件で確かめる。書けなかったら false を返す。
   */
  open(
    session: OpenSession,
    pending: KeyPendingSession,
    proof: OpenProof,
    now: number,
  ): Promise<boolean>;
  /** 同じ端末のセッションも、まとめて消す */
  end(tokenHash: string): Promise<void>;
}

export type OpenProof =
  /** 端末の署名を確かめた公開鍵 */
  | { readonly kind: 'device'; readonly deviceId: string; readonly publicKey: string }
  | {
      readonly kind: 'auth-key';
      readonly authKeyHash: string;
      /** 一緒に登録する端末 */
      readonly device: Device | null;
    };

export type ChallengeUse =
  | { readonly purpose: 'unlock'; readonly sessionId: string }
  | { readonly purpose: 'device-status' };

export interface ChallengeStore {
  add(value: string, use: ChallengeUse, expiresAt: number): Promise<void>;
  /** 確かめるのと同時に消す */
  consume(value: string, use: ChallengeUse, now: number): Promise<boolean>;
}

export interface IdentityDependencies {
  readonly allowlist: readonly EmailAddress[];
  readonly protector: EmailProtector;
  readonly mailer: Mailer;
  readonly emailCodes: EmailCodeStore;
  readonly accounts: AccountStore;
  readonly devices: DeviceStore;
  readonly sessions: SessionStore;
  readonly challenges: ChallengeStore;
  readonly now: () => number;
}
