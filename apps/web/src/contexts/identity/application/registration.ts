import {
  type AccountKey,
  type AuthKey,
  type Bytes,
  deriveAuthKey,
  formatRecoveryKey,
  generateAccountKey,
  generateRecoveryKey,
  matchesRecoveryKeyEnding,
  type RecoveryKey,
  wrappingKeyFromRecoveryKey,
  wrapSecret,
} from '@torisetsu/crypto';
import { type EmailAddress, FIRST_RECOVERY_KEY_VERSION } from '@torisetsu/domain/identity';
import { createPersonalVault, type OpenedVault, type VaultKeyWrap } from '../../vault/index.ts';
import { createDevice } from './device.ts';
import type {
  IdentityApi,
  NewAccountRequest,
  NewDevice,
  RememberedDevice,
  Session,
} from './ports.ts';

/** 新しいアカウントを作る理由 */
export type RegistrationPurpose =
  /** はじめての登録。アドレスは、コードで確かめたもの */
  | { readonly kind: 'registration'; readonly email: EmailAddress }
  /** 鍵をなくしたときの作り直し。アドレスは、前のアカウントのものをサーバーが使う */
  | { readonly kind: 'reset'; readonly previousId: string };

/**
 * 作りかけの登録か作り直し。メモリだけに置く。
 *
 * 一度送ったら、結果が分かるまで中身を変えない。サーバーは、前とまったく同じ内容のときだけ
 * 送り直しと見なす。新しい鍵を作ると、控えてもらった復旧キーと食い違う。
 */
export class RegistrationDraft {
  readonly purpose: RegistrationPurpose;
  readonly accountId: string;
  readonly #registrationId = crypto.randomUUID();
  readonly #accountKey: AccountKey;
  readonly #recoveryKey: RecoveryKey;
  readonly #authKey: AuthKey;
  readonly #recoveryKeyWrap: Bytes;
  readonly #vault: { wrapped: VaultKeyWrap; opened: OpenedVault };
  #device: { remembered: RememberedDevice; request: NewDevice } | null = null;
  #sent = false;

  private constructor(
    purpose: RegistrationPurpose,
    accountId: string,
    accountKey: AccountKey,
    recoveryKey: RecoveryKey,
    authKey: AuthKey,
    recoveryKeyWrap: Bytes,
    vault: { wrapped: VaultKeyWrap; opened: OpenedVault },
  ) {
    this.purpose = purpose;
    this.accountId = accountId;
    this.#accountKey = accountKey;
    this.#recoveryKey = recoveryKey;
    this.#authKey = authKey;
    this.#recoveryKeyWrap = recoveryKeyWrap;
    this.#vault = vault;
  }

  static async create(purpose: RegistrationPurpose): Promise<RegistrationDraft> {
    const accountId = crypto.randomUUID();
    const recoveryKey = generateRecoveryKey();
    const accountKey = generateAccountKey();
    const recoveryKeyWrap = await wrapSecret(
      await wrappingKeyFromRecoveryKey(recoveryKey),
      { account: accountId, target: accountId, version: FIRST_RECOVERY_KEY_VERSION },
      accountKey,
    );
    return new RegistrationDraft(
      purpose,
      accountId,
      accountKey,
      recoveryKey,
      await deriveAuthKey(accountKey),
      recoveryKeyWrap,
      await createPersonalVault(accountId, accountKey),
    );
  }

  /** 送ったかどうか。送った後は、失敗に見えてもサーバーに届いていることがある */
  get sent(): boolean {
    return this.#sent;
  }

  get vaults(): readonly OpenedVault[] {
    return [this.#vault.opened];
  }

  /** 覚えない端末では null */
  get device(): RememberedDevice | null {
    return this.#device?.remembered ?? null;
  }

  /** 控えてもらう復旧キー。送った後は見られない */
  recoveryKeyText(): Promise<string> {
    return formatRecoveryKey(this.#recoveryKey);
  }

  endsWith(input: string): Promise<boolean> {
    return matchesRecoveryKeyEnding(this.#recoveryKey, input);
  }

  /** 覚えるかどうかを決める。送った後は変えられない */
  async decideDevice(remember: boolean): Promise<void> {
    if (this.#sent) return;
    this.#device = remember ? await createDevice(this.accountId, this.vaults) : null;
  }

  /** コードで入り直したセッションで、続きから始められるか */
  continuesWith(session: Session, email: EmailAddress): boolean {
    return this.purpose.kind === 'registration'
      ? session.state === 'registration' && this.purpose.email === email
      : session.state === 'key-pending' && session.accountId === this.purpose.previousId;
  }

  /** いまのセッションで送れるか。作り直しは、確定した後の送り直しも受け付けてもらえる */
  canSendWith(session: Session | null): boolean {
    if (this.purpose.kind === 'registration') return session?.state === 'registration';
    return (
      session?.state === 'key-pending' &&
      [this.purpose.previousId, this.accountId].includes(session.accountId)
    );
  }

  /** 何度でも同じ内容を送る */
  send(api: IdentityApi): Promise<Session> {
    this.#sent = true;
    this.#recoveryKey.fill(0);
    const request: NewAccountRequest = {
      registrationId: this.#registrationId,
      accountId: this.accountId,
      authKey: this.#authKey,
      recoveryKeyWrap: this.#recoveryKeyWrap,
      vault: this.#vault.wrapped,
      device: this.#device?.request ?? null,
    };
    return this.purpose.kind === 'registration'
      ? api.register({ ...request, email: this.purpose.email })
      : api.confirmReset(request);
  }

  /** 続けてパスキーを作るときに渡す、AK の写し。使い終わったら、受け取った側が消す */
  copyAccountKey(): AccountKey {
    return this.#accountKey.slice() as AccountKey;
  }

  /** 使い終わったので、秘密を消す */
  dispose(): void {
    this.#accountKey.fill(0);
    this.#recoveryKey.fill(0);
    this.#authKey.fill(0);
  }
}
