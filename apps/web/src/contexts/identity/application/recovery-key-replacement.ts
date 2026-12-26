import {
  type AccountKey,
  type AuthKey,
  type Bytes,
  deriveAuthKey,
  formatRecoveryKey,
  generateRecoveryKey,
  matchesRecoveryKeyEnding,
  type RecoveryKey,
  wrappingKeyFromRecoveryKey,
  wrapSecret,
} from '@torisetsu/crypto';
import { ApiError, type ApiErrorCode, type IdentityApi } from './ports.ts';
import { openAccountKey } from './recovery.ts';

export type ReplacementResult =
  /** 新しい復旧キーで、いまの包みを開けることを確かめた */
  | { readonly result: 'replaced' }
  /** ほかの端末が先に替えた。この復旧キーが有効になることは、もうない */
  | { readonly result: 'superseded' }
  /** 替わっていないことが分かっている。前の復旧キーがそのまま使える */
  | { readonly result: 'not-replaced'; readonly problem: ApiErrorCode }
  /** 送ったものが通ったかどうかが分からない */
  | { readonly result: 'unknown'; readonly problem: ApiErrorCode };

/** 替える前に、サーバーが断ったときの答え。1 度目に返れば、替わっていない */
const REFUSED: readonly ApiErrorCode[] = [
  'too-many-requests',
  'unauthenticated',
  'forbidden',
  'proof-rejected',
];

/**
 * 作り直しの途中の、新しい復旧キー。メモリだけに置く。
 *
 * 結果が分かるまで中身を変えず、同じものを送り直す。同じ版は 1 度しか替えられないので、
 * 何度送っても、替わるのは 1 回だけになる。
 */
export class RecoveryKeyReplacement {
  readonly #accountId: string;
  /** 読んだときの、いまの版 */
  readonly #version: number;
  readonly #recoveryKey: RecoveryKey;
  readonly #authKey: AuthKey;
  readonly #wrap: Bytes;
  /** 送ったものが、届いているかもしれない */
  #sent = false;
  #disposed = false;

  private constructor(
    accountId: string,
    version: number,
    recoveryKey: RecoveryKey,
    authKey: AuthKey,
    wrap: Bytes,
  ) {
    this.#accountId = accountId;
    this.#version = version;
    this.#recoveryKey = recoveryKey;
    this.#authKey = authKey;
    this.#wrap = wrap;
  }

  /** @param accountKey 使い終わったら、呼び出し側が消す */
  static async create(
    accountId: string,
    accountKey: AccountKey,
    version: number,
  ): Promise<RecoveryKeyReplacement> {
    const recoveryKey = generateRecoveryKey();
    const context = { account: accountId, target: accountId, version: version + 1 };
    const wrappingKey = await wrappingKeyFromRecoveryKey(recoveryKey);
    const wrap = await wrapSecret(wrappingKey, context, accountKey);
    const authKey = await deriveAuthKey(accountKey);
    return new RecoveryKeyReplacement(accountId, version, recoveryKey, authKey, wrap);
  }

  get sent(): boolean {
    return this.#sent;
  }

  text(): Promise<string> {
    return formatRecoveryKey(this.#recoveryKey);
  }

  endsWith(input: string): Promise<boolean> {
    return matchesRecoveryKeyEnding(this.#recoveryKey, input);
  }

  /** 送って、どちらの復旧キーが有効かを確かめる。分からなければ、もう一度呼ぶ */
  async send(api: IdentityApi): Promise<ReplacementResult> {
    const resending = this.#sent;
    try {
      // 前に送った分が、応答だけ届いていなかったのかもしれない
      const found = resending ? await this.#check(api) : undefined;
      if (found) return found;
      if (!resending) await this.#checkSession(api);
    } catch (error) {
      return { result: resending ? 'unknown' : 'not-replaced', problem: codeOf(error) };
    }
    if (this.#disposed) return { result: 'not-replaced', problem: 'unauthenticated' };
    this.#sent = true;
    try {
      await api.replaceRecoveryKey(this.#authKey, this.#version, this.#wrap);
      return { result: 'replaced' };
    } catch (error) {
      const problem = codeOf(error);
      const refused = !resending && REFUSED.includes(problem);
      try {
        const found = await this.#check(api);
        if (found) return found;
      } catch {
        // `proof-rejected` は、ブラウザが自動で送り直した分への答えかもしれない
        if (!refused || problem === 'proof-rejected') return { result: 'unknown', problem };
      }
      if (!refused) return { result: 'unknown', problem };
      this.#sent = false;
      return { result: 'not-replaced', problem };
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#recoveryKey.fill(0);
    this.#authKey.fill(0);
  }

  /** いまの包みを受け取り直して、新しい復旧キーで開けるかを見る。まだ替わっていなければ undefined */
  async #check(api: IdentityApi): Promise<ReplacementResult | undefined> {
    await this.#checkSession(api);
    const latest = await api.recoveryKeyWrap();
    const accountKey = await openAccountKey(this.#recoveryKey, this.#accountId, latest);
    if (accountKey) {
      accountKey.fill(0);
      return { result: 'replaced' };
    }
    return latest.version === this.#version ? undefined : { result: 'superseded' };
  }

  /** ほかのタブで入った、別のアカウントの復旧キーと取り違えない */
  async #checkSession(api: IdentityApi): Promise<void> {
    const session = await api.session();
    if (session?.state !== 'open' || session.accountId !== this.#accountId) {
      throw new ApiError('unauthenticated');
    }
  }
}

function codeOf(error: unknown): ApiErrorCode {
  return error instanceof ApiError ? error.code : 'trouble';
}
