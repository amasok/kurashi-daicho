import { type AccountKey, type AuthKey, deriveAuthKey } from '@torisetsu/crypto';
import type { HouseholdKeys } from '../../vault/index.ts';
import type { AccountKeyOpener } from './account-key.ts';
import type { AppLockKeys } from './app-lock.ts';
import {
  ApiError,
  type ApiErrorCode,
  type AccountStanding,
  type Authenticator,
  type IdentityApi,
  type IdentityPorts,
  type PasskeySummary,
  type SecuritySummary,
} from './ports.ts';
import { RecoveryKeyReplacement } from './recovery-key-replacement.ts';
import type { KeyChange, KeyChangeNotice, OpenedAccount, Outcome, View } from './state.ts';

/** identity.ts が渡す、画面の状態と、操作の進め方 */
export interface KeyChangesHost {
  readonly api: IdentityApi;
  readonly authenticator: Authenticator;
  readonly opener: AccountKeyOpener;
  readonly view: () => View;
  readonly busy: () => boolean;
  /** 開いているアカウント */
  readonly account: () => OpenedAccount | null;
  /** 開いているアカウントの、開いたセッションが続いているか */
  readonly stillOpen: (accountId: string) => Promise<boolean>;
  readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  readonly settled: (work: () => Promise<Outcome>) => Promise<Outcome>;
  readonly act: (work: () => Promise<Outcome>) => Promise<void>;
  readonly perform: (work: (current: () => boolean) => Promise<Outcome>) => Promise<void>;
  readonly look: () => Promise<Outcome>;
  /** 退会した。この端末の鍵と、消してよいと決めてもらった変更を消し、入口に出す画面を返す */
  readonly afterWithdrawal: (
    accountId: string,
    unsent: readonly string[],
    notice: 'withdrawn' | 'withdrawal-uncertain',
  ) => Promise<Outcome>;
  /** @param accountKey 呼び出し側が消す */
  readonly connectAgent: IdentityPorts['connectAgent'];
  /** @param accountKey 呼び出し側が消す */
  readonly allowAgents: IdentityPorts['allowAgents'];
  readonly loosenAgent: IdentityPorts['loosenAgent'];
  /** @param accountKey 呼び出し側が消す */
  readonly household: IdentityPorts['household'];
  /** 開いた共有の保管庫の鍵を端末に置き、画面に渡す */
  readonly withHouseholds: (
    outcome: Outcome,
    accountId: string,
    keys: readonly HouseholdKeys[],
  ) => Promise<Outcome>;
  readonly lookQuietly: () => Promise<void>;
  /** 中身の画面に戻る */
  readonly backToOpen: (notice: KeyChangeNotice | null) => Promise<void>;
  /** @param accountKey 受け取った側が消す */
  readonly startPasskeySetup: (accountId: string, accountKey: AccountKey) => View;
}

const DONE = {
  'remove-passkey': 'passkey-removed',
  'remove-device': 'device-removed',
  'end-other-sessions': 'other-sessions-ended',
  'restore-account': 'account-restored',
  'change-email': 'email-changed',
  'add-person': 'person-added',
  'approve-waiting': 'person-approved',
} as const satisfies Partial<Record<KeyChange['kind'], KeyChangeNotice>>;

/** もう一度送れば、済むかもしれない失敗 */
const RETRIABLE: readonly ApiErrorCode[] = ['unreachable', 'too-many-requests', 'trouble'];

/**
 * 設定の「ログインと鍵」からの、鍵の変更。
 *
 * AK は端末に置いていないので、どの変更も、その場でパスキーか復旧キーで開いてもらい、
 * 導いた authKey を付けて送る。使い終わった AK は、すぐに消す。
 */
export function createKeyChanges(host: KeyChangesHost) {
  const { api, authenticator, opener, exclusive, settled, act, perform, look } = host;
  let replacement: RecoveryKeyReplacement | null = null;

  function dropReplacement(): void {
    replacement?.dispose();
    replacement = null;
  }

  async function run(
    change: Exclude<KeyChange, { kind: 'add-passkey' }>,
    accountId: string,
    accountKey: AccountKey,
  ): Promise<Outcome> {
    if (!(await host.stillOpen(accountId))) return look();
    if (change.kind === 'replace-recovery-key') {
      const { version } = await api.recoveryKeyWrap();
      dropReplacement();
      replacement = await RecoveryKeyReplacement.create(accountId, accountKey, version);
      return { view: { screen: 'new-recovery-key', text: await replacement.text() } };
    }
    if (change.kind === 'household') {
      // できたかどうかは、保管庫の画面が伝える
      const keys = await host.household.change(accountId, accountKey, change.change);
      return host.withHouseholds(await look(), accountId, keys);
    }
    if (change.kind === 'connect-agent') {
      // できたかどうかは、エージェントの画面が伝える
      await host.connectAgent(accountId, accountKey, change.agent);
      return lookWithHouseholds(accountId, accountKey);
    }
    if (change.kind === 'allow-agents') {
      await host.allowAgents(accountId, accountKey, change.setting);
      return lookWithHouseholds(accountId, accountKey);
    }
    if (change.kind === 'loosen-agent') {
      await host.loosenAgent(accountId, accountKey, change.id, change.change);
      return lookWithHouseholds(accountId, accountKey);
    }
    const authKey = await deriveAuthKey(accountKey);
    try {
      if (change.kind === 'withdraw') return await withdraw(accountId, change.unsent, authKey);
      await send(change, accountId, authKey);
    } finally {
      authKey.fill(0);
    }
    // 消したパスキーで始めていれば、いまのログインも切れている
    return { ...(await lookWithHouseholds(accountId, accountKey)), notice: DONE[change.kind] };
  }

  /** 鍵を開いたついでに、共有の保管庫の鍵も開いて、確かめ直す */
  async function lookWithHouseholds(accountId: string, accountKey: AccountKey): Promise<Outcome> {
    const keys = await host.household.open(accountId, accountKey);
    return host.withHouseholds(await look(), accountId, keys);
  }

  async function withdraw(
    accountId: string,
    unsent: readonly string[],
    authKey: AuthKey,
  ): Promise<Outcome> {
    try {
      await api.withdraw(authKey);
    } catch (error) {
      // はっきり断られた。退会は済んでいないので、何も消さずに確かめ直す
      if (error instanceof ApiError && error.code === 'unauthenticated') return look();
      // 応答だけが届かなかったのなら、いまのログインも切れている。ほかの端末から切られたのかも
      // しれないので、済んだとは言わず、メールで確かめてもらう
      const session = await api.session().catch(() => undefined);
      if (session !== null) throw error;
      return host.afterWithdrawal(accountId, unsent, 'withdrawal-uncertain');
    }
    return host.afterWithdrawal(accountId, unsent, 'withdrawn');
  }

  async function send(
    change: Extract<KeyChange, { kind: keyof typeof DONE }>,
    accountId: string,
    authKey: AuthKey,
  ): Promise<void> {
    switch (change.kind) {
      case 'remove-passkey': {
        const { rpId, passkeys } = await api.passkeys();
        const has = (list: readonly PasskeySummary[]) => list.some(({ id }) => id === change.id);
        if (has(passkeys)) {
          await confirmed(
            () => api.removePasskey(authKey, change.id),
            async () => !has((await api.passkeys()).passkeys),
          );
        }
        authenticator.forgetUnknown(rpId, change.id);
        return;
      }
      case 'remove-device':
        return confirmed(
          () => api.removeDevice(authKey, change.id),
          async () => !(await api.security()).devices.some(({ id }) => id === change.id),
        );
      case 'end-other-sessions':
        return api.endOtherSessions(authKey);
      case 'restore-account':
        return confirmed(
          () => api.restoreAccount(authKey),
          async () => (await api.standing()).detached === null,
        );
      case 'change-email': {
        const { email } = change;
        await confirmed(
          () => api.changeEmail(authKey, change),
          async () => (await api.email()) === email,
        );
        // 名前は、変わらなくても困らない
        await api.passkeys().then(
          ({ rpId, passkeys }) => {
            if (passkeys.length > 0) authenticator.rename(rpId, accountId, email);
          },
          () => undefined,
        );
        return;
      }
      case 'add-person':
      case 'approve-waiting': {
        const { email } = change;
        return confirmed(
          () =>
            change.kind === 'add-person'
              ? api.addPerson(authKey, email)
              : api.approveWaiting(authKey, change.id),
          async () =>
            (await api.people()).people.some(
              // 許可から外れている人も一覧にいる。足せたとは限らない
              (person) => person.email === email && person.addedBy === 'screen',
            ),
          // はっきり断られたら、足していない。前からいた人を、いま足したとは伝えない
          (error) =>
            !(error instanceof ApiError) || ['unreachable', 'trouble'].includes(error.code),
        );
      }
    }
  }

  /** 応答が届かなかったときと、ほかの端末が先に済ませていたときは、済んだかどうかを見に行く */
  async function confirmed(
    change: () => Promise<void>,
    isDone: () => Promise<boolean>,
    isUncertain: (error: unknown) => boolean = () => true,
  ) {
    try {
      await change();
    } catch (error) {
      if (!isUncertain(error) || !(await isDone().catch(() => false))) throw error;
    }
  }

  async function submit(current: RecoveryKeyReplacement): Promise<Outcome> {
    const sent = await current.send(api);
    switch (sent.result) {
      case 'replaced':
        dropReplacement();
        return { view: { screen: 'recovery-key-replaced' } };
      case 'superseded':
        dropReplacement();
        return { view: voidView('replaced-elsewhere') };
      case 'unknown':
        // 送っている間に、ほかのタブでログアウトした。もう確かめられないので、鍵を持ち続けない
        if (!host.account()) dropReplacement();
        return { view: { screen: 'recovery-key-unknown' }, problem: sent.problem };
      case 'not-replaced':
        switch (sent.problem) {
          case 'unreachable':
          case 'too-many-requests':
          case 'daily-limit':
          case 'trouble':
            return { view: { screen: 'new-recovery-key-check' }, problem: sent.problem };
          default:
            dropReplacement();
            return { view: voidView('not-replaced') };
        }
    }
  }

  type Method = { recoveryKey: string } | 'passkey';

  /** 本人が選んだ手段で開く。開いた AK は、呼び出し側が消す */
  const openBy = async (
    method: Method,
    accountId: string,
    current: () => boolean,
  ): Promise<AccountKey> =>
    method === 'passkey'
      ? opener.withPasskey(accountId, await exclusive(() => api.passkeyKeyWraps()), current)
      : exclusive(() => opener.withRecoveryKey(accountId, method.recoveryKey));

  /** 開いているアカウントのことを、画面のために聞く */
  async function ask<T>(question: () => Promise<T>): Promise<T> {
    try {
      return await exclusive(async () => {
        const account = host.account();
        if (!account || !(await host.stillOpen(account.accountId))) {
          throw new ApiError('unauthenticated');
        }
        return question();
      });
    } catch (error) {
      // ほかの端末から外されたか、ログアウトされたのかもしれない
      if (error instanceof ApiError && error.code === 'unauthenticated') void host.lookQuietly();
      throw error;
    }
  }

  return {
    /** 控えてもらった復旧キーの行き先が、まだ決まっていない */
    pending: () => replacement !== null,

    /** 新しい復旧キーを送っている。結果を伝えるまで、途中でやめない */
    sending: () => host.busy() && (replacement?.sent ?? false),

    /**
     * ログアウトなどで、続けられなくなった。鍵を消し、控えた復旧キーをどうすればよいかを
     * 伝える画面を返す。伝えることがなければ null
     */
    interrupt(): View | null {
      const interrupted = replacement;
      dropReplacement();
      if (!interrupted) return null;
      return interrupted.sent ? { screen: 'recovery-key-unknown' } : voidView('not-replaced');
    },

    /** 設定画面から始める。まず「鍵を開く」画面を出す */
    start: (change: KeyChange): Promise<void> =>
      act(async () => {
        const account = host.account();
        if (!account || !(await host.stillOpen(account.accountId))) return look();
        if (change.kind === 'restore-account' && (await api.restoreNeedsEmailCode())) {
          return { view: { screen: 'restore-by-email' } };
        }
        return {
          view: { screen: 'key-unlock', change, canUsePasskey: await opener.canUsePasskey() },
        };
      }),

    /** 鍵を開いて、頼まれた変更を行う */
    open(method: Method): Promise<void> {
      const view = host.view();
      const account = host.account();
      if (view.screen !== 'key-unlock' || !account) return Promise.resolve();
      const { change } = view;
      const { accountId } = account;
      return perform(async (current) => {
        const accountKey = await openBy(method, accountId, current);
        try {
          if (!current()) return { view };
          if (change.kind === 'add-passkey') {
            return { view: host.startPasskeySetup(accountId, accountKey.slice() as AccountKey) };
          }
          return await settled(() => run(change, accountId, accountKey));
        } catch (error) {
          const code = error instanceof ApiError ? error.code : null;
          if (code === 'proof-rejected') return { view, problem: 'key-not-changed' };
          // 鍵を開いている間に、コードが切れたか、ほかの人がそのアドレスを使った。申し込みからやり直す
          if (
            change.kind === 'change-email' &&
            (code === 'code-rejected' || code === 'already-registered')
          ) {
            const { from } = change;
            return { view: { screen: 'new-email', from, previousDeletedAt: null }, problem: code };
          }
          // 鍵を開き直しても足せない。一覧に戻って伝える
          const adds = change.kind === 'add-person' || change.kind === 'approve-waiting';
          if (adds && code && !RETRIABLE.includes(code)) {
            return { ...(await settled(look)), problem: code };
          }
          throw error;
        } finally {
          accountKey.fill(0);
        }
      });
    },

    /** 鍵を開けるパスキーがあり、このブラウザで使えるか */
    canUsePasskey: (): Promise<boolean> => ask(() => opener.canUsePasskey()),

    /** 画面のロックを、つながっていないときも確かめるための包み */
    wraps: (): Promise<AppLockKeys> =>
      ask(async () => {
        const accountId = host.account()?.accountId;
        if (accountId === undefined) throw new ApiError('unauthenticated');
        const [wraps, recovery] = await Promise.all([api.passkeyKeyWraps(), api.recoveryKeyWrap()]);
        return { accountId, ...wraps, recovery };
      }),

    /**
     * 何も変えずに、本人が鍵を開けることだけを確かめる。画面は替えない
     * @returns 開けて、同じアカウントのままなら true。だめだった理由は `problem` に出す
     */
    async confirm(method: Method): Promise<boolean> {
      const { screen } = host.view();
      const accountId = host.account()?.accountId;
      if (screen !== 'open' || accountId === undefined) return false;
      let isConfirmed = false;
      await perform(async (current) => {
        const accountKey = await openBy(method, accountId, current);
        accountKey.fill(0);
        const outcome = await settled(look);
        const { view } = outcome;
        isConfirmed =
          current() &&
          view.screen === 'open' &&
          view.connection === 'online' &&
          view.account.accountId === accountId;
        return outcome;
      });
      return isConfirmed;
    },

    /** 新しい復旧キーを控えた */
    recoveryKeySaved: (): Promise<void> =>
      act(() =>
        replacement ? Promise.resolve({ view: { screen: 'new-recovery-key-check' } }) : look(),
      ),

    showRecoveryKey: (): Promise<void> =>
      act(async () =>
        replacement
          ? { view: { screen: 'new-recovery-key', text: await replacement.text() } }
          : look(),
      ),

    /** 控えた復旧キーの最後の 4 文字を確かめて、替える */
    replaceRecoveryKey: (ending: string): Promise<void> =>
      act(async () => {
        if (!replacement) return look();
        if (!(await replacement.endsWith(ending))) {
          return { view: host.view(), problem: 'ending-mismatch' };
        }
        return submit(replacement);
      }),

    /** どちらの復旧キーが有効かを確かめ、替わっていなければ同じ内容で送り直す */
    retryRecoveryKey: (): Promise<void> => act(() => (replacement ? submit(replacement) : look())),

    /** やめて、または終えて、設定に戻る */
    leave(): Promise<void> {
      if (host.busy()) return Promise.resolve();
      const { screen } = host.view();
      const notice =
        screen === 'recovery-key-unknown'
          ? 'recovery-key-uncertain'
          : replacement
            ? 'recovery-key-abandoned'
            : null;
      dropReplacement();
      return host.backToOpen(notice);
    },

    /** 設定画面に出すもの。端末には置かない */
    summary: (): Promise<SecuritySummary & { passkeys: readonly PasskeySummary[] }> =>
      ask(async () => {
        const [{ passkeys }, security] = await Promise.all([api.passkeys(), api.security()]);
        return { ...security, passkeys };
      }),

    /** ほかのコンテキストが、開いているアカウントのことをサーバーに聞く */
    ask,

    /** アカウントが切り離されていないか、作り直しを申し込まれていないか */
    standing: (): Promise<AccountStanding> => ask(() => api.standing()),
  };
}

function voidView(reason: Extract<View, { screen: 'new-recovery-key-void' }>['reason']): View {
  return { screen: 'new-recovery-key-void', reason };
}
