import { type AccountKey, parseRecoveryKey } from '@torisetsu/crypto';
import {
  type Authenticator,
  type IdentityApi,
  PasskeyError,
  type PasskeyKeyWraps,
} from './ports.ts';
import { openAccountKey, openAccountKeyWithPrf } from './recovery.ts';
import { KeyMismatch } from './state.ts';

/** 本人が選んだ手段で AK を開く。開いた AK は、使い終わったら呼び出し側が消す */
export type AccountKeyOpener = ReturnType<typeof accountKeyOpener>;

export function accountKeyOpener({
  api,
  authenticator,
}: {
  api: IdentityApi;
  authenticator: Authenticator;
}) {
  return {
    /** 鍵を開けるパスキーがあり、このブラウザで使えるか */
    canUsePasskey: async (): Promise<boolean> =>
      authenticator.supported && (await api.passkeyKeyWraps()).passkeys.length > 0,

    async withRecoveryKey(accountId: string, text: string): Promise<AccountKey> {
      const recoveryKey = await parseRecoveryKey(text);
      try {
        const accountKey = await openAccountKey(
          recoveryKey,
          accountId,
          await api.recoveryKeyWrap(),
        );
        if (accountKey === null) throw new KeyMismatch('recovery-key-wrong');
        return accountKey;
      } finally {
        recoveryKey.fill(0);
      }
    },

    withPasskey: (accountId: string, offered: PasskeyKeyWraps, current: () => boolean) =>
      openWithPasskey(authenticator, accountId, offered, current),
  };
}

/**
 * このアカウントのパスキーで開く。応答はサーバーに送らない。鍵を開ける証しは、
 * AK から導く authKey で示すため。
 */
export async function openWithPasskey(
  authenticator: Authenticator,
  accountId: string,
  { rpId, passkeys }: PasskeyKeyWraps,
  current: () => boolean,
): Promise<AccountKey> {
  const { assertion, prf } = await authenticator.get({
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    rpId,
    ids: passkeys.map(({ id }) => id),
  });
  try {
    if (!current()) throw new PasskeyError('passkey-cancelled');
    const wrap = passkeys.find(({ id }) => id === assertion.id);
    const accountKey = prf && wrap && (await openAccountKeyWithPrf(prf, accountId, wrap));
    if (!accountKey) throw new KeyMismatch('passkey-no-keys');
    return accountKey;
  } finally {
    prf?.fill(0);
  }
}
