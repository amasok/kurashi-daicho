import { type AuthKey, CryptoError, deriveAuthKey, parseRecoveryKey } from '@torisetsu/crypto';
import { type EmailAddress, parseEmailAddress } from '@torisetsu/domain/identity';
import { type OpenedVault, openVaults } from '../../vault/index.ts';
import { createDevice, isRemoved, openedBy, openWithDevice } from './device.ts';
import {
  ApiError,
  type ApiErrorCode,
  type IdentityPorts,
  type KeyPendingSession,
  type OpenSession,
  type RememberedDevice,
  type Session,
  StorageError,
  type StorageErrorCode,
  type StoredDevices,
  type TabMessage,
} from './ports.ts';
import { openAccountKey } from './recovery.ts';
import { RegistrationDraft } from './registration.ts';

/** 開いたアカウント。鍵は取り出せない */
interface OpenedAccount {
  readonly accountId: string;
  /** 覚えない端末では null。鍵は、この画面を閉じるまでメモリだけにある */
  readonly deviceId: string | null;
  readonly vaults: readonly OpenedVault[];
}

/**
 * サーバーとのつながり。鍵が端末にあれば、どの状態でも中身は見られる。
 * `signed-out` は、セッションが切れているとき
 */
export type Connection = 'checking' | 'online' | 'offline' | 'trouble' | 'signed-out';

/** 入口で伝えること */
export type EntryNotice =
  | 'signed-out'
  /** ログアウトしたが、サーバーにはまだ伝わっていない */
  | 'signed-out-here'
  | 'device-removed'
  /** 端末の鍵が、ブラウザに消されていた */
  | 'keys-lost'
  | 'session-expired'
  /** 登録か「開く」を送ったが、通ったかどうかが分からない */
  | 'unfinished';

export type View =
  | { readonly screen: 'starting' }
  /** ログインの機能が切になっている */
  | { readonly screen: 'closed' }
  | {
      readonly screen: 'unreachable';
      readonly reason: 'offline' | 'trouble' | StorageErrorCode;
    }
  | {
      readonly screen: 'entry';
      readonly notice: EntryNotice | null;
      /** 鍵が端末にあり、ログインせずに中身を見に戻れる */
      readonly canReturn: boolean;
    }
  | {
      readonly screen: 'code';
      readonly email: string;
      /** この時刻までは送り直せない */
      readonly resendAt: number;
      /** 送り直した回数 */
      readonly resent: number;
    }
  | { readonly screen: 'recovery-key'; readonly text: string }
  | {
      readonly screen: 'recovery-key-check';
      /** この端末に、別のアカウントの鍵が残っている。進むと消える */
      readonly replacesOther: boolean;
    }
  | { readonly screen: 'registration-unknown' }
  /** ほかで登録が済んでいて、いま控えた復旧キーは使えない。知らずに保管されないよう、必ず見せる */
  | { readonly screen: 'recovery-key-void' }
  | {
      readonly screen: 'unlock';
      readonly accountId: string;
      /** 覚えない端末で開き直すときは、端末を登録できない */
      readonly canRemember: boolean;
      readonly replacesOther: boolean;
      readonly deviceRemoved: boolean;
    }
  | {
      readonly screen: 'open';
      readonly account: OpenedAccount;
      readonly connection: Connection;
    };

export type Problem =
  | ApiErrorCode
  | StorageErrorCode
  | 'invalid-email'
  | 'invalid-code'
  | 'ending-mismatch'
  | 'recovery-key-typo'
  | 'recovery-key-wrong'
  /** 端末の鍵を消せず、ログアウトできなかった */
  | 'cannot-erase';

export interface IdentityState {
  readonly view: View;
  readonly busy: boolean;
  readonly problem: Problem | null;
  /** 作りかけの登録がメモリにある。読み直すと、控えた復旧キーが使えなくなる */
  readonly drafting: boolean;
}

interface Outcome {
  readonly view: View;
  readonly problem?: Problem;
}

const RESEND_INTERVAL = 60_000;

export type Identity = ReturnType<typeof createIdentity>;

/**
 * 登録・ログイン・ログアウトの流れ。画面はこの状態を映すだけにする。
 *
 * - サーバーと端末の保存場所に触る操作は、ほかのタブも含めて 1 つずつ行う
 * - 人の操作が始まったら、それより前に始めた確かめ直しの結果は捨てる
 */
export function createIdentity(ports: IdentityPorts) {
  const { api, store, exclusive, tabs, now } = ports;
  const listeners = new Set<() => void>();
  let state: IdentityState = {
    view: { screen: 'starting' },
    busy: false,
    problem: null,
    drafting: false,
  };
  /** 人の操作のたびに進める */
  let epoch = 0;
  let opened: OpenedAccount | null = null;
  let draft: RegistrationDraft | null = null;
  let codeRequest: { email: EmailAddress; id: string; at: number; resent: number } | null = null;
  /** 起動の確かめのように、ログアウトなどで途中でやめてよい操作をしている */
  let interruptible = false;
  /** ほかのタブがログアウトした回数 */
  let signOutsElsewhere = 0;
  let looking = false;
  /** 確かめている間に、もう一度頼まれた分 */
  let lookAgain: ((view: View) => boolean) | null = null;

  const update = (change: Partial<IdentityState>) => {
    state = { ...state, ...change, drafting: draft !== null };
    if (change.view?.screen === 'open') opened = change.view.account;
    for (const listener of listeners) listener();
  };

  const blocked = () => state.busy && !interruptible;

  /**
   * ほかのタブがログアウトしたのと重なったら、開いた結果を使わずに確かめ直す。
   * 消えたはずの鍵を、メモリに持ったまま見せないため
   */
  async function settled(work: () => Promise<Outcome>): Promise<Outcome> {
    let seen = signOutsElsewhere;
    let outcome = await exclusive(work);
    while (
      seen !== signOutsElsewhere &&
      (outcome.view.screen === 'open' || outcome.view.screen === 'unlock')
    ) {
      seen = signOutsElsewhere;
      opened = null;
      outcome = await exclusive(look);
    }
    return outcome;
  }

  /** 人の操作。続けて押されても 1 つだけ行う */
  async function act(
    work: () => Promise<Outcome>,
    options: { interruptible?: boolean } = {},
  ): Promise<void> {
    if (state.busy) return;
    interruptible = options.interruptible ?? false;
    epoch += 1;
    const mine = epoch;
    update({ busy: true, problem: null });
    let change: Partial<IdentityState>;
    try {
      const { view, problem = null } = await settled(work);
      change = { view, problem };
    } catch (error) {
      const problem = problemOf(error);
      change = problem === 'closed' ? { view: { screen: 'closed' } } : { problem };
    }
    if (mine === epoch) update({ ...change, busy: false });
  }

  /** 画面を止めずに、いまの状態を確かめ直す */
  async function lookQuietly(accept: (view: View) => boolean = () => true): Promise<void> {
    if (state.busy) return;
    if (looking) {
      lookAgain = accept;
      return;
    }
    looking = true;
    const mine = epoch;
    try {
      const { view } = await settled(look);
      if (mine === epoch && accept(view)) update({ view });
    } finally {
      looking = false;
    }
    const again = lookAgain;
    lookAgain = null;
    if (again) await lookQuietly(again);
  }

  /** 端末とサーバーの状態から、出す画面を決める */
  async function look(): Promise<Outcome> {
    let stored: StoredDevices;
    try {
      stored = await store.load();
    } catch (error) {
      return unreachable(problemOf(error) === 'outdated' ? 'outdated' : 'storage');
    }
    // ほかのタブがログアウトしたか、別の端末として入り直した
    if (opened?.deviceId && opened.deviceId !== stored.current?.deviceId) opened = null;
    if (state.view.screen === 'starting' && stored.current && !stored.logoutPending) {
      // 電波が弱くても、待たせずに見せる
      update({ view: openView(stored.current, 'checking') });
    }
    try {
      if (stored.logoutPending) await sendLogout();
      return await arrive(await api.session(), stored);
    } catch (error) {
      return withoutServer(error, opened ?? stored.current);
    }
  }

  /** セッションの状態に合わせて進める */
  async function arrive(session: Session | null, stored: StoredDevices): Promise<Outcome> {
    switch (session?.state) {
      case 'open':
        return arriveOpen(session, stored);
      case 'key-pending':
        return arriveKeyPending(session, stored);
      // 登録の途中で読み直した。確かめたアドレスは残していないので、コードからやり直す。
      // 登録が済んでいて応答だけが届かなかったのなら、次のコードで「鍵待ち」になる
      case 'registration':
      case undefined:
        return arriveSignedOut(stored);
    }
  }

  async function arriveOpen(session: OpenSession, stored: StoredDevices): Promise<Outcome> {
    const { accountId, deviceId } = session;
    const device = devicesOf(stored, accountId).find((found) => found.deviceId === deviceId);
    if (device) {
      await store.settle(device.deviceId);
      return { view: openView(device, 'online') };
    }
    if (deviceId === null) {
      // 覚えないことを選んで開いた。前に覚えた分が残っていたら消す
      if (stored.current || stored.candidate) await store.clear();
      if (opened?.accountId === accountId && opened.deviceId === null) {
        return { view: openView(opened, 'online') };
      }
      opened = null;
      return { view: unlockView(accountId, stored, { canRemember: false }) };
    }
    // 端末の鍵がないまま開いたセッションでは、中身を読めず、端末も登録し直せない
    opened = null;
    try {
      await api.logOut();
    } catch (error) {
      return withoutServer(error, null);
    }
    return { view: entryView('keys-lost') };
  }

  async function arriveKeyPending(
    session: KeyPendingSession,
    stored: StoredDevices,
  ): Promise<Outcome> {
    const { accountId } = session;
    if (opened?.accountId !== accountId) opened = null;
    const devices = devicesOf(stored, accountId);
    let deviceRemoved = false;
    try {
      for (const device of devices) {
        if (await openWithDevice(api, device, session)) {
          await store.settle(device.deviceId);
          tabs.announce('signed-in');
          return { view: openView(device, 'online') };
        }
        if (await isRemoved(api, device)) {
          await store.forget(device.deviceId);
          deviceRemoved = true;
        }
      }
    } catch (error) {
      return withoutServer(error, stored.current?.accountId === accountId ? stored.current : null);
    }
    return { view: unlockView(accountId, stored, { deviceRemoved }) };
  }

  /** セッションがない。鍵を消すのは、サーバーが「外された」とはっきり答えたときだけ */
  async function arriveSignedOut(stored: StoredDevices): Promise<Outcome> {
    if (opened?.deviceId === null) return { view: openView(opened, 'signed-out') };
    const { current, candidate } = stored;
    if (current) {
      if (!(await isRemoved(api, current))) return { view: openView(current, 'signed-out') };
      await store.forget(current.deviceId);
      opened = null;
      return { view: entryView('device-removed') };
    }
    return { view: entryView(candidate ? 'unfinished' : null) };
  }

  /** サーバーに聞けなかった。鍵があれば、それで見せる */
  function withoutServer(error: unknown, account: OpenedAccount | null): Outcome {
    const code = problemOf(error);
    if (code === 'closed') return { view: { screen: 'closed' } };
    if (code === 'storage' || code === 'outdated') return unreachable(code);
    const reason = code === 'unreachable' ? 'offline' : 'trouble';
    return account ? { view: openView(account, reason) } : unreachable(reason);
  }

  /** まだ伝えていないログアウトを送る。新しいログインを消さないように、必ずその前に行う */
  async function sendLogout(): Promise<void> {
    await api.logOut();
    await store.logoutSent();
  }

  async function sendPendingLogout(): Promise<void> {
    if ((await store.load()).logoutPending) await sendLogout();
  }

  /** 送れなければ、次の機会に送る */
  async function sendLogoutLater(): Promise<void> {
    const mine = epoch;
    let notice: EntryNotice = 'signed-out';
    try {
      await exclusive(sendPendingLogout);
    } catch {
      notice = 'signed-out-here';
    }
    const { view } = state;
    const waiting = view.screen === 'entry' && view.notice?.startsWith('signed-out');
    if (mine === epoch && waiting && view.notice !== notice) update({ view: entryView(notice) });
  }

  async function sendCode(email: EmailAddress, resent: number): Promise<Outcome> {
    await sendPendingLogout();
    codeRequest = { email, id: await api.requestEmailCode(email), at: now(), resent };
    return { view: codeView(codeRequest) };
  }

  async function afterCode(session: Session, email: EmailAddress): Promise<Outcome> {
    const stored = await store.load();
    if (session.state !== 'registration') {
      const superseded = draft?.email === email && draft.accountId !== session.accountId;
      dropDraft();
      // 続きは、読んでもらってから確かめ直して進める
      if (superseded) return { view: { screen: 'recovery-key-void' } };
      return arrive(session, stored);
    }
    // 同じアドレスの作りかけがあれば続ける。控えてもらった復旧キーを、そのまま使えるようにするため
    if (draft?.email !== email) dropDraft();
    draft ??= await RegistrationDraft.create(email);
    if (draft.sent) return submit(draft);
    return { view: { screen: 'recovery-key', text: await draft.recoveryKeyText() } };
  }

  async function submit(current: RegistrationDraft): Promise<Outcome> {
    try {
      await sendPendingLogout();
      const session = await api.session();
      if (session?.state === 'open' && session.accountId === current.accountId) {
        // 前に送った分で登録でき、応答だけが届いていなかった
        return await finishRegistration(current, session);
      }
      if (session?.state !== 'registration') return interrupted(current);
      // 応答が届かなくても次にコードだけで入れるように、送る前に置く
      if (current.device) await store.saveCandidate(current.device);
      return await finishRegistration(current, await api.register(current.send()));
    } catch (error) {
      const problem = problemOf(error);
      switch (problem) {
        case 'already-registered':
          if (current.device) await store.forget(current.device.deviceId);
          dropDraft();
          return { view: { screen: 'recovery-key-void' } };
        case 'unauthenticated':
        case 'forbidden':
          return interrupted(current);
        default:
          if (!current.sent) throw error;
          return { view: { screen: 'registration-unknown' }, problem };
      }
    }
  }

  /** 登録用のセッションが切れたか、ほかのタブで別に入った。作りかけは残し、コードから続ける */
  function interrupted(current: RegistrationDraft): Outcome {
    return { view: entryView(current.sent ? 'unfinished' : 'session-expired') };
  }

  async function finishRegistration(
    { accountId, device, vaults }: RegistrationDraft,
    session: Session,
  ): Promise<Outcome> {
    const outcome = await finish(session, {
      accountId,
      deviceId: device?.deviceId ?? null,
      vaults,
    });
    dropDraft();
    return outcome;
  }

  /** サーバーで開けた。覚える端末なら置いた鍵を本物にし、覚えない端末なら何も残さない */
  async function finish(session: Session, account: OpenedAccount): Promise<Outcome> {
    openedBy(session, account);
    try {
      if (account.deviceId === null) {
        await store.clear();
      } else {
        await store.settle(account.deviceId);
        ports.keepStorage();
      }
    } catch (error) {
      // 端末に書けなくても、サーバーでは開いている。確かめ直せば続きから進む
      return withoutServer(error, null);
    }
    tabs.announce('signed-in');
    return { view: openView(account, 'online') };
  }

  async function unlock(accountId: string, text: string, remember: boolean): Promise<Outcome> {
    const recoveryKey = await parseRecoveryKey(text);
    let authKey: AuthKey | undefined;
    try {
      await sendPendingLogout();
      const session = await api.session();
      const stored = await store.load();
      if (session === null || session.state === 'registration') {
        return { view: entryView(stored.candidate ? 'unfinished' : 'session-expired') };
      }
      const pending = session.state === 'key-pending';
      if (session.accountId !== accountId || (!pending && session.deviceId !== null)) {
        // 前に送った分で開けていたか、ほかのタブで別のアカウントに入った
        return await arrive(session, stored);
      }
      const accountKey = await openAccountKey(recoveryKey, accountId, await api.recoveryKeyWrap());
      if (accountKey === null) throw new RecoveryKeyMismatch();
      let vaults: readonly OpenedVault[];
      try {
        vaults = await openVaults(accountId, accountKey, await api.vaultKeyWraps());
        authKey = await deriveAuthKey(accountKey);
      } finally {
        accountKey.fill(0);
      }
      if (!pending) return await finish(session, { accountId, deviceId: null, vaults });
      const device = remember ? await createDevice(accountId, vaults) : null;
      // 応答が届かなくても次にコードだけで入れるように、送る前に置く
      if (device) await store.saveCandidate(device.remembered);
      return await finish(await api.unlockWithAuthKey(authKey, device?.request ?? null), {
        accountId,
        deviceId: device?.remembered.deviceId ?? null,
        vaults,
      });
    } finally {
      recoveryKey.fill(0);
      authKey?.fill(0);
    }
  }

  function dropDraft(): void {
    draft?.dispose();
    draft = null;
  }

  /** ほかのタブで、ログインかログアウトをした */
  function onTabMessage(message: TabMessage): void {
    const { screen } = state.view;
    if (message === 'signed-out') {
      signOutsElsewhere += 1;
      opened = null;
      if (screen !== 'open' && screen !== 'unlock') return;
      epoch += 1;
      update({ view: { screen: 'starting' }, busy: false, problem: null });
      void lookQuietly();
    } else if (screen === 'open' || screen === 'unlock' || screen === 'unreachable') {
      void lookQuietly();
    } else if (screen === 'entry' && draft === null) {
      void lookQuietly((view) => view.screen === 'open' && view.connection === 'online');
    }
  }
  tabs.listen(onTabMessage);

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): IdentityState => state,

    /** 起動したときと、つながらなかった後に、もう一度確かめる */
    start: (): Promise<void> => act(look, { interruptible: true }),

    /** 電波が戻った、画面に戻ってきた、など */
    async wake(): Promise<void> {
      switch (state.view.screen) {
        case 'open':
        case 'closed':
        case 'unreachable':
          return lookQuietly();
        case 'entry':
          return sendLogoutLater();
        default:
      }
    },

    /** 鍵は端末にあるが、セッションが切れている人がログインし直す */
    signIn: (): void => {
      if (blocked()) return;
      epoch += 1;
      update({ view: entryView(null, opened !== null), busy: false, problem: null });
    },

    async requestCode(input: string): Promise<void> {
      if (state.busy) return;
      const email = parseEmailAddress(input);
      if (email === undefined) {
        update({ problem: 'invalid-email' });
        return;
      }
      if (codeRequest?.email === email && now() < codeRequest.at + RESEND_INTERVAL) {
        // 入口に戻ってすぐ同じアドレスを入れたときは、前のコードをそのまま使う
        epoch += 1;
        update({ view: codeView(codeRequest), problem: null });
        return;
      }
      return act(() => sendCode(email, 0));
    },

    async resendCode(): Promise<void> {
      const previous = codeRequest;
      if (!previous || now() < previous.at + RESEND_INTERVAL) return;
      return act(() => sendCode(previous.email, previous.resent + 1));
    },

    async verifyCode(code: string): Promise<void> {
      const request = codeRequest;
      if (state.busy || !request) return;
      if (!/^[0-9]{6}$/.test(code)) {
        update({ problem: 'invalid-code' });
        return;
      }
      return act(async () => {
        await sendPendingLogout();
        const session = await api.verifyEmailCode(request.id, code);
        codeRequest = null;
        try {
          return await afterCode(session, request.email);
        } catch (error) {
          // コードはもう使ったので、入れ直しではなく、いまのセッションから続ける
          return withoutServer(error, null);
        }
      });
    },

    /** コードの入力から、入口に戻る */
    leaveCode: (): void => {
      if (state.busy) return;
      epoch += 1;
      update({ view: entryView(null, opened !== null), problem: null });
    },

    recoveryKeySaved: (): Promise<void> =>
      act(async () => {
        const { current } = await store.load();
        return { view: { screen: 'recovery-key-check', replacesOther: current !== null } };
      }),

    showRecoveryKey: (): Promise<void> =>
      act(async () => {
        if (!draft || draft.sent) return { view: state.view };
        return { view: { screen: 'recovery-key', text: await draft.recoveryKeyText() } };
      }),

    /** 控えた復旧キーの最後の 4 文字を確かめて、登録する */
    register: (ending: string, remember: boolean): Promise<void> =>
      act(async () => {
        if (!draft) return look();
        if (!(await draft.endsWith(ending))) {
          return { view: state.view, problem: 'ending-mismatch' };
        }
        await draft.decideDevice(remember);
        return submit(draft);
      }),

    /** 結果が分からない登録を、同じ内容で送り直す */
    retryRegistration: (): Promise<void> => act(() => (draft ? submit(draft) : look())),

    unlockWithRecoveryKey(text: string, remember: boolean): Promise<void> {
      const { view } = state;
      if (view.screen !== 'unlock') return Promise.resolve();
      return act(() => unlock(view.accountId, text, remember && view.canRemember));
    },

    /** 鍵を開かずにやめる。途中まで置いた鍵だけを片付け、前から使えている鍵には触らない */
    leaveUnlock: (): Promise<void> =>
      act(async () => {
        await api.logOut();
        opened = null;
        const { current, candidate } = await store.load();
        if (candidate) await store.forget(candidate.deviceId);
        return { view: entryView(null, current !== null) };
      }),

    /** 端末の鍵をすぐに消す。サーバーには、つながったときに伝える */
    async signOut(): Promise<void> {
      if (blocked()) return;
      interruptible = false;
      epoch += 1;
      const mine = epoch;
      update({ busy: true, problem: null });
      try {
        await store.signOut();
      } catch {
        if (mine === epoch) update({ busy: false, problem: 'cannot-erase' });
        return;
      }
      opened = null;
      codeRequest = null;
      dropDraft();
      tabs.announce('signed-out');
      if (mine === epoch) update({ busy: false, view: entryView('signed-out') });
      await sendLogoutLater();
    },

    /** 設定画面に出す。端末には置かない */
    email: (): Promise<string> => api.email(),
  };
}

/** 復旧キーの形は合っているが、いまの包みを開けない */
class RecoveryKeyMismatch extends Error {}

function problemOf(error: unknown): Problem {
  if (error instanceof ApiError || error instanceof StorageError) return error.code;
  if (error instanceof RecoveryKeyMismatch) return 'recovery-key-wrong';
  if (error instanceof CryptoError) {
    if (error.code === 'invalid-recovery-key') return 'recovery-key-typo';
    if (error.code === 'unsupported-format') return 'outdated';
  }
  return 'trouble';
}

function devicesOf({ current, candidate }: StoredDevices, accountId: string): RememberedDevice[] {
  return [current, candidate].filter(
    (device) => device !== null && device.accountId === accountId,
  ) as RememberedDevice[];
}

function openView({ accountId, deviceId, vaults }: OpenedAccount, connection: Connection): View {
  return { screen: 'open', account: { accountId, deviceId, vaults }, connection };
}

function entryView(notice: EntryNotice | null, canReturn = false): View {
  return { screen: 'entry', notice, canReturn };
}

function codeView(request: { email: EmailAddress; at: number; resent: number }): View {
  const { email, at, resent } = request;
  return { screen: 'code', email, resendAt: at + RESEND_INTERVAL, resent };
}

function unlockView(
  accountId: string,
  { current }: StoredDevices,
  { canRemember = true, deviceRemoved = false },
): View {
  return {
    screen: 'unlock',
    accountId,
    canRemember,
    replacesOther: current !== null && current.accountId !== accountId,
    deviceRemoved,
  };
}

function unreachable(reason: Extract<View, { screen: 'unreachable' }>['reason']): Outcome {
  return { view: { screen: 'unreachable', reason } };
}
