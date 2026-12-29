import {
  type AccountKey,
  type Bytes,
  deriveAuthKey,
  type PrfOutput,
  wrappingKeyFromPrf,
  wrapSecret,
} from '@torisetsu/crypto';
import { MAX_PASSKEYS } from '@torisetsu/domain/identity';
import {
  ApiError,
  type Authenticator,
  type IdentityApi,
  type PasskeyAttestation,
  PasskeyError,
  type PasskeyPlace,
} from './ports.ts';
import { passkeyWrapContext } from './recovery.ts';

/** 認証器には作ったが、サーバーにはまだ足せていないパスキー */
interface CreatedPasskey {
  readonly challenge: Bytes;
  readonly rpId: string;
  readonly attestation: PasskeyAttestation;
  readonly place: PasskeyPlace;
  /** 'ask-again' の間は、もう一度の認証で PRF の出力を受け取る */
  keyWrap: Bytes | 'ask-again' | null;
  sent: boolean;
}

/**
 * パスキーを作る途中。包むための AK を、終わるまでメモリだけに置く。
 *
 * 認証器の操作は人を待つので、その間はほかのタブを止めない (locked の外で行う)。
 */
export class PasskeySetup {
  readonly accountId: string;
  readonly #api: IdentityApi;
  readonly #authenticator: Authenticator;
  readonly #accountKey: AccountKey;
  #created: CreatedPasskey | null = null;
  #disposed = false;

  /** @param accountKey 受け取った後は、このオブジェクトが消す */
  constructor(
    accountId: string,
    accountKey: AccountKey,
    { api, authenticator }: { api: IdentityApi; authenticator: Authenticator },
  ) {
    this.accountId = accountId;
    this.#accountKey = accountKey;
    this.#api = api;
    this.#authenticator = authenticator;
  }

  /** 認証器には作り終えていて、続きから始められる */
  get started(): boolean {
    return this.#created !== null;
  }

  /**
   * 作って、サーバーに足す。途中で失敗したら、もう一度呼べば続きから始まる。
   * @returns 鍵も開けるパスキーなら true、ログインだけに使えるなら false
   */
  async run(locked: <T>(work: () => Promise<T>) => Promise<T>): Promise<boolean> {
    const created = (this.#created ??= await this.#create(locked));
    this.#checkNotDisposed();
    if (created.keyWrap === 'ask-again') {
      const { prf } = await this.#authenticator.get({
        // PRF の出力を受け取るだけで、応答はサーバーに送らない
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId: created.rpId,
        ids: [created.attestation.id],
      });
      created.keyWrap = await this.#wrap(created.attestation.id, prf);
      this.#checkNotDisposed();
    }
    const { keyWrap } = created;
    await locked(() => this.#send(created, keyWrap));
    this.#created = null;
    return keyWrap !== null;
  }

  /** AK を消す。足せていないパスキーは、端末からも消してもらう */
  dispose(): void {
    this.#disposed = true;
    this.#accountKey.fill(0);
    // 送った結果が分からないものは、足せているかもしれないので残す
    if (this.#created?.sent) this.#created = null;
    else this.#abandon();
  }

  async #create(locked: <T>(work: () => Promise<T>) => Promise<T>): Promise<CreatedPasskey> {
    const { challenge, rpId, registeredIds, name } = await locked(async () => {
      // 順番を待つ間にやめていたら、頼まれていない確かめの画面を出さない
      this.#checkNotDisposed();
      await this.#checkSession();
      const email = await this.#api.email();
      this.#checkNotDisposed();
      return { ...(await this.#api.passkeyRegistrationChallenge()), name: email };
    });
    if (registeredIds.length >= MAX_PASSKEYS) throw new PasskeyError('passkey-limit');
    this.#checkNotDisposed();
    const { attestation, place, prf } = await this.#authenticator.create({
      challenge,
      rpId,
      accountId: this.accountId,
      name,
      registeredIds,
    });
    if (this.#disposed) {
      // 操作を待つ間に、ログアウトした。使い道のないパスキーを端末に残さない
      if (prf instanceof Uint8Array) prf.fill(0);
      this.#authenticator.forgetUnknown(rpId, attestation.id);
      throw new PasskeyError('passkey-cancelled');
    }
    try {
      const keyWrap = prf === 'ask-again' ? prf : await this.#wrap(attestation.id, prf);
      this.#checkNotDisposed();
      return { challenge, rpId, attestation, place, keyWrap, sent: false };
    } catch (error) {
      // 包む間にやめた。まだ #created に入れていないので、dispose では消えない
      this.#authenticator.forgetUnknown(rpId, attestation.id);
      throw error;
    }
  }

  async #wrap(id: string, prf: PrfOutput | null): Promise<Bytes | null> {
    if (prf === null) return null;
    try {
      const wrappingKey = await wrappingKeyFromPrf(prf);
      this.#checkNotDisposed();
      return await wrapSecret(
        wrappingKey,
        passkeyWrapContext(this.accountId, id),
        this.#accountKey,
      );
    } finally {
      prf.fill(0);
    }
  }

  async #send(created: CreatedPasskey, keyWrap: Bytes | null): Promise<void> {
    const { challenge, attestation, place } = created;
    await this.#checkSession();
    const resending = created.sent;
    if (resending && (await this.#isRegistered(attestation.id))) return;
    this.#checkNotDisposed();
    const authKey = await deriveAuthKey(this.#accountKey);
    try {
      // 導く間にやめたら、端末からはもう消してある。サーバーにだけ足さない
      this.#checkNotDisposed();
      created.sent = true;
      await this.#api.addPasskey(authKey, challenge, { attestation, place, keyWrap });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      // 確かめる前に断られたので、足せていない
      if (!resending && (code === 'too-many-requests' || code === 'forbidden')) {
        created.sent = false;
        // 送っている間にやめていれば、もう送り直さない
        if (this.#disposed) this.#abandon(created);
      }
      if (code === 'passkey-rejected') {
        // 前に送った分か、ブラウザが自動で送り直した分が、先に届いていたのかもしれない
        if (await this.#isRegistered(attestation.id)) return;
        // サーバーがはっきり断った。作り直せるように、端末に残ったほうは消してもらう
        this.#abandon(created);
      }
      throw error;
    } finally {
      authKey.fill(0);
    }
  }

  /** 前に送った分が、応答だけ届いていなかったのか */
  async #isRegistered(id: string): Promise<boolean> {
    return (await this.#api.passkeys()).passkeys.some((passkey) => passkey.id === id);
  }

  /** ほかのタブで、ログアウトしたか別のアカウントに入っていたら、足さない */
  async #checkSession(): Promise<void> {
    const session = await this.#api.session();
    if (session?.state !== 'open' || session.accountId !== this.accountId) {
      throw new ApiError('unauthenticated');
    }
  }

  /** 消した後の AK (すべて 0) を包まない */
  #checkNotDisposed(): void {
    if (this.#disposed) throw new PasskeyError('passkey-cancelled');
  }

  #abandon(created = this.#created): void {
    this.#created = null;
    if (!created) return;
    this.#authenticator.forgetUnknown(created.rpId, created.attestation.id);
  }
}
