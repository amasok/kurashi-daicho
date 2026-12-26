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
import type { NewDevice, RegistrationRequest, RememberedDevice } from './ports.ts';

/**
 * 作りかけの登録。メモリだけに置く。
 *
 * 一度送ったら、結果が分かるまで中身を変えない。サーバーは、前とまったく同じ内容のときだけ
 * 送り直しと見なす。新しい鍵を作ると、控えてもらった復旧キーと食い違う。
 */
export class RegistrationDraft {
  readonly email: EmailAddress;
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
    email: EmailAddress,
    accountId: string,
    accountKey: AccountKey,
    recoveryKey: RecoveryKey,
    authKey: AuthKey,
    recoveryKeyWrap: Bytes,
    vault: { wrapped: VaultKeyWrap; opened: OpenedVault },
  ) {
    this.email = email;
    this.accountId = accountId;
    this.#accountKey = accountKey;
    this.#recoveryKey = recoveryKey;
    this.#authKey = authKey;
    this.#recoveryKeyWrap = recoveryKeyWrap;
    this.#vault = vault;
  }

  static async create(email: EmailAddress): Promise<RegistrationDraft> {
    const accountId = crypto.randomUUID();
    const recoveryKey = generateRecoveryKey();
    const accountKey = generateAccountKey();
    const recoveryKeyWrap = await wrapSecret(
      await wrappingKeyFromRecoveryKey(recoveryKey),
      { account: accountId, target: accountId, version: FIRST_RECOVERY_KEY_VERSION },
      accountKey,
    );
    return new RegistrationDraft(
      email,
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

  /** 送る内容を受け取る。何度でも同じものを返す */
  send(): RegistrationRequest {
    this.#sent = true;
    this.#recoveryKey.fill(0);
    return {
      registrationId: this.#registrationId,
      email: this.email,
      accountId: this.accountId,
      authKey: this.#authKey,
      recoveryKeyWrap: this.#recoveryKeyWrap,
      vault: this.#vault.wrapped,
      device: this.#device?.request ?? null,
    };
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
