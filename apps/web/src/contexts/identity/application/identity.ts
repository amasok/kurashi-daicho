import {
  type AccountKey,
  type AuthKey,
  CryptoError,
  deriveAuthKey,
  parseRecoveryKey,
  type PrfOutput,
} from '@torisetsu/crypto';
import { type EmailAddress, parseEmailAddress } from '@torisetsu/domain/identity';
import { type OpenedVault, openVaults } from '../../vault/index.ts';
import { createDevice, isRemoved, openedBy, openWithDevice } from './device.ts';
import { PasskeySetup } from './passkey-setup.ts';
import {
  ApiError,
  type ApiErrorCode,
  type IdentityPorts,
  type KeyPendingSession,
  type OpenSession,
  PasskeyError,
  type PasskeyErrorCode,
  type PasskeyKeyWraps,
  type PasskeySummary,
  type RememberedDevice,
  type Session,
  StorageError,
  type StorageErrorCode,
  type StoredDevices,
  type TabMessage,
} from './ports.ts';
import { openAccountKey, openAccountKeyWithPrf } from './recovery.ts';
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
      /** 鍵を開けるパスキーがある */
      readonly canUsePasskey: boolean;
    }
  /** 設定画面からパスキーを足す前に、復旧キーかパスキーで AK を開く */
  | { readonly screen: 'passkey-unlock'; readonly canUsePasskey: boolean }
  | {
      readonly screen: 'passkey-setup';
      readonly from: 'registration' | 'settings';
      /** 認証器には作り終えていて、続きから始める */
      readonly started: boolean;
      /** 覚えない端末は、共用かもしれない */
      readonly remembered: boolean;
    }
  /** 作ったパスキーは、ログインだけに使える */
  | { readonly screen: 'passkey-login-only' }
  | {
      readonly screen: 'open';
      readonly account: OpenedAccount;
      readonly connection: Connection;
    };

export type Problem =
  | ApiErrorCode
  | StorageErrorCode
  | PasskeyErrorCode
  /** パスキーは使えたが、鍵は開けなかった */
  | 'passkey-no-keys'
  | 'passkey-not-added'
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

/** 開いた鍵で出している画面。ログアウトしたら、すぐに閉じる */
const PRIVATE_SCREENS: readonly View['screen'][] = [
  'open',
  'unlock',
  'passkey-unlock',
  'passkey-setup',
  'passkey-login-only',
];

export type Identity = ReturnType<typeof createIdentity>;

/**
 * 登録・ログイン・ログアウトの流れ。画面はこの状態を映すだけにする。
 *
 * - サーバーと端末の保存場所に触る操作は、ほかのタブも含めて 1 つずつ行う
 * - パスキーの操作は人を待つので、その間だけは、ほかのタブを止めない
 * - 人の操作が始まったら、それより前に始めた確かめ直しの結果は捨てる
 */
export function createIdentity(ports: IdentityPorts) {
  const { api, store, authenticator, exclusive, tabs, now } = ports;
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
  let setup: { passkey: PasskeySetup; from: 'registration' | 'settings' } | null = null;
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
    while (seen !== signOutsElsewhere && PRIVATE_SCREENS.includes(outcome.view.screen)) {
      seen = signOutsElsewhere;
      opened = null;
      closeSetup();
      outcome = await exclusive(look);
    }
    return outcome;
  }

  const act = (work: () => Promise<Outcome>, options?: { interruptible?: boolean }) =>
    perform(() => settled(work), options);

  /**
   * 人の操作。続けて押されても 1 つだけ行う。
   * @param work サーバーと端末に触る所は、中で exclusive か settled に入れる。`current` は、
   *   待っている間にログアウトなどで取り消されていたら false になる
   */
  async function perform(
    work: (current: () => boolean) => Promise<Outcome>,
    options: { interruptible?: boolean } = {},
  ): Promise<void> {
    if (state.busy) return;
    interruptible = options.interruptible ?? false;
    epoch += 1;
    const mine = epoch;
    update({ busy: true, problem: null });
    let change: Partial<IdentityState>;
    try {
      const { view, problem = null } = await work(() => mine === epoch);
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
      const canUsePasskey = await hasKeyPasskey();
      return { view: unlockView(accountId, stored, { canRemember: false, canUsePasskey }) };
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
    let canUsePasskey: boolean;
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
      canUsePasskey = await hasKeyPasskey();
    } catch (error) {
      return withoutServer(error, stored.current?.accountId === accountId ? stored.current : null);
    }
    return { view: unlockView(accountId, stored, { deviceRemoved, canUsePasskey }) };
  }

  const hasKeyPasskey = async (): Promise<boolean> =>
    authenticator.supported && (await api.passkeyKeyWraps()).passkeys.length > 0;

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
    current: RegistrationDraft,
    session: Session,
  ): Promise<Outcome> {
    const { accountId, device, vaults } = current;
    const account = { accountId, deviceId: device?.deviceId ?? null, vaults };
    let outcome = await finish(session, account);
    if (outcome.view.screen === 'open' && authenticator.supported) {
      opened = account;
      outcome = { view: startSetup(accountId, current.copyAccountKey(), 'registration') };
    }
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

  /**
   * 鍵を開く前に、いまのセッションを確かめる。前に送った分で開けていたか、ほかのタブで
   * 別のアカウントに入っていたら、開かずに次の画面を返す。
   */
  async function readyToUnlock(
    accountId: string,
  ): Promise<{ next: Outcome } | { session: KeyPendingSession | OpenSession }> {
    await sendPendingLogout();
    const session = await api.session();
    const stored = await store.load();
    if (session === null || session.state === 'registration') {
      return { next: { view: entryView(stored.candidate ? 'unfinished' : 'session-expired') } };
    }
    const openable = session.state === 'key-pending' || session.deviceId === null;
    if (session.accountId !== accountId || !openable) {
      return { next: await arrive(session, stored) };
    }
    return { session };
  }

  async function unlock(
    accountId: string,
    remember: boolean,
    openKey: () => Promise<AccountKey>,
  ): Promise<Outcome> {
    const ready = await readyToUnlock(accountId);
    if ('next' in ready) return ready.next;
    return openWithAccountKey(ready.session, await openKey(), remember);
  }

  /** AK が開けた後の、残り。AK は、使い終わったらここで消す */
  async function openWithAccountKey(
    session: KeyPendingSession | OpenSession,
    accountKey: AccountKey,
    remember: boolean,
  ): Promise<Outcome> {
    const { accountId } = session;
    let authKey: AuthKey | undefined;
    try {
      const vaults = await openVaults(accountId, accountKey, await api.vaultKeyWraps());
      authKey = await deriveAuthKey(accountKey);
      accountKey.fill(0);
      if (session.state === 'open') {
        return await finish(session, { accountId, deviceId: null, vaults });
      }
      const device = remember ? await createDevice(accountId, vaults) : null;
      // 応答が届かなくても次にコードだけで入れるように、送る前に置く
      if (device) await store.saveCandidate(device.remembered);
      return await finish(await api.unlockWithAuthKey(authKey, device?.request ?? null), {
        accountId,
        deviceId: device?.remembered.deviceId ?? null,
        vaults,
      });
    } finally {
      accountKey.fill(0);
      authKey?.fill(0);
    }
  }

  async function openKeyWithRecoveryKey(accountId: string, text: string): Promise<AccountKey> {
    const recoveryKey = await parseRecoveryKey(text);
    try {
      const accountKey = await openAccountKey(recoveryKey, accountId, await api.recoveryKeyWrap());
      if (accountKey === null) throw new KeyMismatch('recovery-key-wrong');
      return accountKey;
    } finally {
      recoveryKey.fill(0);
    }
  }

  /**
   * このアカウントのパスキーで AK を開く。応答はサーバーに送らない。鍵を開ける証しは、
   * AK から導く authKey で示すため。
   */
  async function openKeyWithPasskey(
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

  /** パスキーで入った。PRF の出力があれば、続けて鍵も開く */
  async function afterPasskey(
    session: Session,
    passkeyId: string,
    prf: PrfOutput | null,
    remember: boolean,
  ): Promise<Outcome> {
    // 覚えた端末なら、端末の署名で開く。端末を二重に登録しないため
    const outcome = await arrive(session, await store.load());
    const { view } = outcome;
    // 別のアカウントの鍵が残っているときは、消すことを伝えてから進む
    if (session.state !== 'key-pending' || view.screen !== 'unlock' || view.replacesOther || !prf) {
      return outcome;
    }
    try {
      const { passkeys } = await api.passkeyKeyWraps();
      const wrap = passkeys.find(({ id }) => id === passkeyId);
      const accountKey = wrap && (await openAccountKeyWithPrf(prf, session.accountId, wrap));
      return accountKey ? await openWithAccountKey(session, accountKey, remember) : outcome;
    } catch (error) {
      // ログインはできているので、「鍵を開く」から続ける
      return { view, problem: problemOf(error) };
    }
  }

  /** @param accountKey 受け取った側 (PasskeySetup) が消す */
  function startSetup(
    accountId: string,
    accountKey: AccountKey,
    from: 'registration' | 'settings',
  ): View {
    closeSetup();
    setup = { from, passkey: new PasskeySetup(accountId, accountKey, { api, authenticator }) };
    return setupView();
  }

  function setupView(): View {
    return {
      screen: 'passkey-setup',
      from: setup?.from ?? 'settings',
      started: setup?.passkey.started ?? false,
      remembered: opened?.deviceId != null,
    };
  }

  function closeSetup(): void {
    setup?.passkey.dispose();
    setup = null;
  }

  /** 設定画面から来た人が、開いているアカウントのままかを確かめる */
  async function stillOpen(accountId: string): Promise<boolean> {
    const session = await api.session();
    return session?.state === 'open' && session.accountId === accountId;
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
      closeSetup();
      if (!PRIVATE_SCREENS.includes(screen)) return;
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

    /** この端末のブラウザが、パスキーを使えるか */
    supportsPasskeys: authenticator.supported,

    /** アドレスを入れずに、パスキーだけで入る。PRF が使えれば、鍵も開く */
    async logInWithPasskey(remember: boolean): Promise<void> {
      // 作りかけの登録があるときは、控えてもらった復旧キーの行き先を決めるのが先
      if (draft) return;
      return perform(async () => {
        const { challenge, rpId } = await exclusive(async () => {
          await sendPendingLogout();
          return api.passkeyLoginChallenge();
        });
        const { assertion, prf } = await authenticator.get({ challenge, rpId, ids: [] });
        try {
          return await settled(async () => {
            await sendPendingLogout();
            const session = await api.logInWithPasskey(challenge, assertion);
            codeRequest = null;
            try {
              return await afterPasskey(session, assertion.id, prf, remember);
            } catch (error) {
              return withoutServer(error, null);
            }
          });
        } finally {
          prf?.fill(0);
        }
      });
    },

    unlockWithRecoveryKey(text: string, remember: boolean): Promise<void> {
      const { view } = state;
      if (view.screen !== 'unlock') return Promise.resolve();
      const { accountId, canRemember } = view;
      return act(async () => {
        // 打ち間違いは、サーバーに聞く前に伝える
        (await parseRecoveryKey(text)).fill(0);
        return unlock(accountId, remember && canRemember, () =>
          openKeyWithRecoveryKey(accountId, text),
        );
      });
    },

    unlockWithPasskey(remember: boolean): Promise<void> {
      const { view } = state;
      if (view.screen !== 'unlock') return Promise.resolve();
      const { accountId, canRemember } = view;
      return perform(async (current) => {
        const ready = await exclusive(async () => {
          const checked = await readyToUnlock(accountId);
          return 'next' in checked ? checked : { offered: await api.passkeyKeyWraps() };
        });
        if ('next' in ready) return ready.next;
        const accountKey = await openKeyWithPasskey(accountId, ready.offered, current);
        try {
          return await settled(() =>
            unlock(accountId, remember && canRemember, () => Promise.resolve(accountKey)),
          );
        } finally {
          accountKey.fill(0);
        }
      });
    },

    /** 設定画面から、パスキーを足し始める。AK は端末にないので、先に開いてもらう */
    startPasskeySetup: (): Promise<void> =>
      act(async () => {
        if (!opened || !(await stillOpen(opened.accountId))) return look();
        return { view: { screen: 'passkey-unlock', canUsePasskey: await hasKeyPasskey() } };
      }),

    openForPasskeySetup(method: { recoveryKey: string } | 'passkey'): Promise<void> {
      const { view } = state;
      if (view.screen !== 'passkey-unlock' || !opened) return Promise.resolve();
      const { accountId } = opened;
      return perform(async (current) => {
        const accountKey =
          method === 'passkey'
            ? await openKeyWithPasskey(
                accountId,
                await exclusive(() => api.passkeyKeyWraps()),
                current,
              )
            : await exclusive(() => openKeyWithRecoveryKey(accountId, method.recoveryKey));
        if (!current()) {
          accountKey.fill(0);
          return { view };
        }
        return { view: startSetup(accountId, accountKey, 'settings') };
      });
    },

    /** パスキーを作って足す。途中で失敗したら、もう一度呼べば続きから始まる */
    createPasskey: (): Promise<void> =>
      perform(async () => {
        const account = opened;
        if (!setup || !account) return settled(look);
        let opensKeys: boolean;
        try {
          opensKeys = await setup.passkey.run(exclusive);
        } catch (error) {
          const problem = problemOf(error);
          return {
            view: setupView(),
            problem: problem === 'passkey-rejected' ? 'passkey-not-added' : problem,
          };
        }
        closeSetup();
        return { view: opensKeys ? openView(account, 'online') : { screen: 'passkey-login-only' } };
      }),

    /** パスキーを作らずに、または作り終えて、中身に戻る */
    async leavePasskeySetup(): Promise<void> {
      if (state.busy) return;
      closeSetup();
      if (!opened) return act(look);
      epoch += 1;
      update({ view: openView(opened, 'checking'), problem: null });
      return lookQuietly();
    },

    /** 設定画面の一覧。端末に残っている、もうないパスキーも片付けてもらう */
    async passkeys(): Promise<PasskeySummary[]> {
      const accountId = opened?.accountId;
      return exclusive(async () => {
        // 別のアカウントの一覧で、使えるパスキーを消させない
        if (accountId === undefined || !(await stillOpen(accountId))) {
          throw new ApiError('unauthenticated');
        }
        const { rpId, passkeys } = await api.passkeys();
        const ids = passkeys.map(({ id }) => id);
        if (!setup) authenticator.keepOnly(rpId, accountId, ids);
        return passkeys;
      });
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
      closeSetup();
      tabs.announce('signed-out');
      if (mine === epoch) update({ busy: false, view: entryView('signed-out') });
      await sendLogoutLater();
    },

    /** 設定画面に出す。端末には置かない */
    email: (): Promise<string> => api.email(),
  };
}

/** 復旧キーやパスキーは正しい形だが、いまの包みを開けない */
class KeyMismatch extends Error {
  readonly code: 'recovery-key-wrong' | 'passkey-no-keys';

  constructor(code: KeyMismatch['code']) {
    super(code);
    this.code = code;
  }
}

function problemOf(error: unknown): Problem {
  if (
    error instanceof ApiError ||
    error instanceof StorageError ||
    error instanceof PasskeyError ||
    error instanceof KeyMismatch
  ) {
    return error.code;
  }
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
  {
    canUsePasskey,
    canRemember = true,
    deviceRemoved = false,
  }: { canUsePasskey: boolean; canRemember?: boolean; deviceRemoved?: boolean },
): View {
  return {
    screen: 'unlock',
    accountId,
    canRemember,
    canUsePasskey,
    replacesOther: current !== null && current.accountId !== accountId,
    deviceRemoved,
  };
}

function unreachable(reason: Extract<View, { screen: 'unreachable' }>['reason']): Outcome {
  return { view: { screen: 'unreachable', reason } };
}
