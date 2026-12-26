import type { IdentityApi } from './ports.ts';
import { RegistrationDraft } from './registration.ts';
import type { Outcome, View } from './state.ts';

/** identity.ts が渡す、画面の状態と、操作の進め方 */
export interface AccountResetHost {
  readonly api: IdentityApi;
  readonly view: () => View;
  readonly act: (work: () => Promise<Outcome>) => Promise<void>;
  readonly look: () => Promise<Outcome>;
  /** 新しい復旧キーを控えてもらうところから始める */
  readonly startDraft: (draft: RegistrationDraft) => Promise<Outcome>;
  readonly dropDraft: () => void;
}

/**
 * 鍵をすべてなくしたときの作り直し。
 *
 * 申し込んでから 7 日待ち、もう一度メールのコードで入ってから確定する。新しい鍵は
 * 端末で先に作り、送るまでは前のアカウントに何も起きない。
 */
export function createAccountReset(host: AccountResetHost) {
  const { api, view, act, look } = host;

  /** 同じアカウントの鍵待ちが続いているときだけ行う */
  const whilePending = (accountId: string, work: () => Promise<Outcome>) =>
    act(async () => {
      const session = await api.session();
      return session?.state === 'key-pending' && session.accountId === accountId ? work() : look();
    });

  const show = async (accountId: string): Promise<Outcome> => ({
    view: { screen: 'lost-key', accountId, reset: await api.resetStatus() },
  });

  /** 「鍵をなくしたとき」の画面にいるときだけ行う */
  const onScreen = (work: (accountId: string) => Promise<Outcome>): Promise<void> => {
    const current = view();
    if (current.screen !== 'lost-key') return Promise.resolve();
    const { accountId } = current;
    return whilePending(accountId, () => work(accountId));
  };

  return {
    /** 「鍵を開く」画面から来る */
    show(): Promise<void> {
      const current = view();
      if (current.screen !== 'unlock') return Promise.resolve();
      const { accountId } = current;
      return whilePending(accountId, () => show(accountId));
    },

    request: (): Promise<void> =>
      onScreen(async (accountId) => {
        try {
          await api.requestReset();
        } catch (error) {
          // 前に送った分か、ほかの端末からの分で、もう申し込めているのかもしれない
          const shown = await show(accountId).catch(() => null);
          const { view: next } = shown ?? {};
          if (next?.screen !== 'lost-key' || next.reset.phase === 'available') throw error;
          return { view: next };
        }
        return show(accountId);
      }),

    /** 待ち終わった。新しい鍵を作り、復旧キーを控えてもらう */
    begin: (): Promise<void> =>
      onScreen(async (accountId) => {
        const shown = await show(accountId);
        if (shown.view.screen !== 'lost-key' || shown.view.reset.phase !== 'confirmable') {
          return { ...shown, problem: 'reset-refused' };
        }
        return host.startDraft(
          await RegistrationDraft.create({ kind: 'reset', previousId: accountId }),
        );
      }),

    /** やめて「鍵を開く」に戻る。まだ送っていなければ、前のアカウントは何も変わっていない */
    leave: (): Promise<void> =>
      act(async () => {
        const abandoned = ['recovery-key', 'recovery-key-check'].includes(view().screen);
        host.dropDraft();
        const outcome = await look();
        return abandoned ? { ...outcome, notice: 'reset-abandoned' } : outcome;
      }),
  };
}
