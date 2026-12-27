import { type EmailAddress, parseEmailAddress } from '@torisetsu/domain/identity';
import type { AccountKeyOpener } from './account-key.ts';
import type { IdentityApi } from './ports.ts';
import { type Outcome, RESEND_INTERVAL, type View } from './state.ts';

/** identity.ts が渡す、画面の状態と、操作の進め方 */
export interface EmailChangeHost {
  readonly api: IdentityApi;
  readonly opener: AccountKeyOpener;
  readonly view: () => View;
  /** 開いているアカウントの ID */
  readonly accountId: () => string | null;
  readonly stillOpen: (accountId: string) => Promise<boolean>;
  readonly act: (work: () => Promise<Outcome>) => Promise<void>;
  readonly look: () => Promise<Outcome>;
  readonly now: () => number;
}

/**
 * メールアドレスを変える前の、新しいアドレスの確かめ。
 *
 * コードが合っていたら、「鍵を開く」画面に渡す。切り替えるのは、鍵を開いた後 (key-changes.ts)。
 */
export function createEmailChange(host: EmailChangeHost) {
  const { api, view, act, look, now } = host;
  let request: { id: string; from: string; to: EmailAddress; at: number; resent: number } | null =
    null;

  /** 開いたログインが続いているときだけ行う */
  const whileOpen = (work: () => Promise<Outcome>) =>
    act(async () => {
      const accountId = host.accountId();
      return accountId !== null && (await host.stillOpen(accountId)) ? work() : look();
    });

  const codeView = (): View => {
    if (!request) return view();
    const { from, to, at, resent } = request;
    const resendAt = at + RESEND_INTERVAL;
    return { screen: 'new-email-code', from, email: to, resendAt, resent };
  };

  async function send(from: string, to: EmailAddress, resent: number): Promise<Outcome> {
    request = { id: await api.requestEmailChangeCode(to), from, to, at: now(), resent };
    return { view: codeView() };
  }

  return {
    /** 設定から始める */
    start: (): Promise<void> =>
      whileOpen(async () => {
        const [from, { previousDeletedAt }] = [await api.email(), await api.standing()];
        return { view: { screen: 'new-email', from, previousDeletedAt } };
      }),

    requestCode(input: string): Promise<void> {
      const current = view();
      if (current.screen !== 'new-email') return Promise.resolve();
      const { from } = current;
      return whileOpen(() => {
        const to = parseEmailAddress(input);
        if (to === undefined) return Promise.resolve({ view: current, problem: 'invalid-email' });
        if (to === from) return Promise.resolve({ view: current, problem: 'same-email' });
        // 戻ってすぐ同じアドレスを入れたときは、前のコードをそのまま使う
        const known = request?.to === to && request.from === from;
        if (known && request && now() < request.at + RESEND_INTERVAL) {
          return Promise.resolve({ view: codeView() });
        }
        return send(from, to, 0);
      });
    },

    resendCode(): Promise<void> {
      const previous = request;
      if (view().screen !== 'new-email-code' || !previous) return Promise.resolve();
      if (now() < previous.at + RESEND_INTERVAL) return Promise.resolve();
      return whileOpen(() => send(previous.from, previous.to, previous.resent + 1));
    },

    verifyCode(code: string): Promise<void> {
      const [current, sent] = [view(), request];
      if (current.screen !== 'new-email-code' || !sent) return Promise.resolve();
      return whileOpen(async () => {
        if (!/^[0-9]{6}$/.test(code)) return { view: current, problem: 'invalid-code' };
        const { id: requestId, from, to: email } = sent;
        await api.checkEmailChangeCode(requestId, code);
        const change = { kind: 'change-email', from, email, requestId, code } as const;
        return {
          view: { screen: 'key-unlock', change, canUsePasskey: await host.opener.canUsePasskey() },
        };
      });
    },

    /** コードの入力から、アドレスの入力に戻る */
    leaveCode: (): Promise<void> =>
      whileOpen(async () => {
        const { previousDeletedAt } = await api.standing();
        const from = request?.from ?? (await api.email());
        return { view: { screen: 'new-email', from, previousDeletedAt } };
      }),
  };
}
