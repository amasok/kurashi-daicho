import {
  type AccountKey,
  type AuthKey,
  deriveAuthKey,
  parseRecoveryKey,
  type PrfOutput,
} from '@torisetsu/crypto';
import { type EmailAddress, parseEmailAddress } from '@torisetsu/domain/identity';
import {
  type HouseholdKeys,
  mergeKeys,
  openableVaults,
  openVaults,
  withoutEnded,
} from '../../vault/index.ts';
import { accountKeyOpener } from './account-key.ts';
import { createAccountReset } from './account-reset.ts';
import { createEmailChange } from './email-change.ts';
import { createDevice, deviceStatus, isRemoved, openedBy, openWithDevice } from './device.ts';
import { isIdleTooLong } from './idle.ts';
import { createKeyChanges } from './key-changes.ts';
import { PasskeySetup } from './passkey-setup.ts';
import {
  type AllowedPeople,
  ApiError,
  type IdentityPorts,
  type KeyPendingSession,
  type LeftKeys,
  type OpenableAccount,
  type OpenSession,
  type OwnAccount,
  type PasskeySummary,
  type RememberedDevice,
  type Session,
  type StoredDevices,
  type TabMessage,
  type WaitingPeople,
  type WaitingPerson,
} from './ports.ts';
import { openAccountKeyWithPrf } from './recovery.ts';
import { RegistrationDraft } from './registration.ts';
import {
  codeView,
  type EntryNotice,
  entryView,
  type IdentityState,
  type KeyChangeNotice,
  type OpenedAccount,
  openView,
  type Outcome,
  PRIVATE_SCREENS,
  type Problem,
  problemOf,
  RESEND_INTERVAL,
  unlockView,
  unreachable,
  type View,
} from './state.ts';

/** 使ったことを、この間隔より細かくは残さない */
const USE_INTERVAL = 60_000;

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
    notice: null,
    checks: 0,
    drafting: false,
  };
  const opener = accountKeyOpener(ports);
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
  let usedAt: number | null = null;
  /**
   * この画面で「覚えない」を選んで開こうとしたアカウントと、そのとき端末にあった鍵。
   * 応答が届かなくても、次に開いたと分かったときに消す。後から覚えた鍵は消さない。
   */
  let notRemembered: { accountId: string; deviceIds: readonly string[] } | null = null;
  let looking = false;
  /** 確かめている間に、もう一度頼まれた分 */
  let lookAgain: ((view: View) => boolean) | null = null;
  /** 操作の間に、電波が変わったか、画面に戻ってきた。終わったら確かめ直す */
  let wokenWhileBusy = false;

  const update = (change: Partial<IdentityState>) => {
    state = { ...state, ...change, drafting: draft !== null || keys.pending() };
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
      const view = keys.interrupt();
      outcome = view ? { view } : await exclusive(look);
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
    update({ busy: true, problem: null, notice: null });
    let change: Partial<IdentityState>;
    try {
      const { view, problem = null, notice = null } = await work(() => mine === epoch);
      change = { view, problem, notice };
    } catch (error) {
      const problem = problemOf(error);
      change = problem === 'closed' ? { view: { screen: 'closed' } } : { problem };
    }
    if (mine === epoch) update({ ...change, busy: false });
    if (wokenWhileBusy) void wake();
  }

  /** 電波が変わった、画面に戻ってきた、など */
  async function wake(): Promise<void> {
    wokenWhileBusy = state.busy;
    if (state.busy) return;
    switch (state.view.screen) {
      case 'open':
      case 'closed':
      case 'unreachable':
        await lookQuietly();
        update({ checks: state.checks + 1 });
        return;
      case 'entry':
        return sendLogoutLater();
      default:
    }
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

  function isIdle({ idleLock, current, candidate }: StoredDevices): boolean {
    return (current ?? candidate) !== null && isIdleTooLong(idleLock, now());
  }

  /** 端末の鍵を読む。使わないまま時間がたっていたら、読まずに消す */
  async function loadDevices(): Promise<StoredDevices> {
    const stored = await store.load();
    if (!isIdle(stored)) return stored;
    await store.lockIdle();
    if (opened?.deviceId) opened = null;
    tabs.announce('signed-out');
    return store.load();
  }

  /** 開いたままの画面でも、使わないまま時間がたっていたら鍵を閉じる。閉じるときなら true */
  async function lockIfIdle(): Promise<boolean> {
    if (!isIdle(await store.load())) return false;
    // 操作の途中なら、次の機会にする
    if (blocked()) return true;
    if (!PRIVATE_SCREENS.includes(state.view.screen)) await exclusive(loadDevices);
    // 消すのを待つ間に、前から続いていた確かめが、中身の画面を出したかもしれない
    if (PRIVATE_SCREENS.includes(state.view.screen)) {
      leavePrivateScreen();
    } else if (state.view.screen === 'entry') {
      epoch += 1;
      update({ view: entryView('idle-locked') });
    }
    return true;
  }

  /** 送る前に置く。応答が届かなくても、次にコードだけで入れるようにするため */
  async function saveCandidate(device: RememberedDevice): Promise<void> {
    await store.markUsed(now());
    await store.saveCandidate(device);
  }

  /** 端末とサーバーの状態から、出す画面を決める */
  async function look(): Promise<Outcome> {
    let stored: StoredDevices;
    try {
      stored = await loadDevices();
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

  /** 覚えた端末で開けた。前に「覚えない」を選んだことは、もう効かせない */
  async function settleDevice(deviceId: string): Promise<void> {
    await store.settle(deviceId);
    notRemembered = null;
  }

  async function chooseNotToRemember(accountId: string): Promise<void> {
    const { current, candidate } = await store.load();
    const deviceIds = [current, candidate].flatMap((device) => device?.deviceId ?? []);
    notRemembered = { accountId, deviceIds };
  }

  /**
   * 覚えずに開いた。「覚えない」を選んだときにあった分を消す。
   * @param replacing この画面で鍵を開けたとき。別のアカウントの分も消す
   */
  async function openedWithoutDevice(accountId: string, replacing: boolean): Promise<void> {
    const chosen = notRemembered?.accountId === accountId ? notRemembered.deviceIds : null;
    const { current, candidate } = await store.load();
    const devices = [current, candidate].filter((device) => device !== null);
    const unwanted = devices.filter(
      (device) =>
        (replacing && device.accountId !== accountId) || chosen?.includes(device.deviceId),
    );
    if (chosen && unwanted.length === devices.length) {
      // 1 つも残らないなら、使わない間に鍵を閉じた印も一緒に戻す
      await store.clear();
    } else {
      for (const device of unwanted) await store.forget(device.deviceId);
    }
    if (chosen) notRemembered = null;
  }

  async function arriveOpen(session: OpenSession, stored: StoredDevices): Promise<Outcome> {
    const { accountId, deviceId } = session;
    const device = devicesOf(stored, accountId).find((found) => found.deviceId === deviceId);
    if (device) {
      await settleDevice(device.deviceId);
      return { view: openView(device, 'online') };
    }
    if (deviceId === null) {
      // サーバーの答えだけでは、覚えた鍵を消さない
      if (notRemembered?.accountId === accountId) await openedWithoutDevice(accountId, false);
      if (opened?.accountId === accountId && opened.deviceId === null) {
        return { view: openView(opened, 'online') };
      }
      opened = null;
      const canUsePasskey = await opener.canUsePasskey();
      return { view: unlockView(accountId, stored, { canRemember: false, canUsePasskey }) };
    }
    // 端末の鍵がないまま開いたセッションでは、中身を読めず、端末も登録し直せない
    opened = null;
    try {
      await api.logOut();
    } catch (error) {
      return withoutServer(error, null);
    }
    return { view: entryView(stored.idleLock?.locked ? 'idle-locked' : 'keys-lost') };
  }

  async function arriveKeyPending(
    session: KeyPendingSession,
    stored: StoredDevices,
  ): Promise<Outcome> {
    const { accountId } = session;
    if (opened?.accountId !== accountId) opened = null;
    let deviceRemoved = false;
    let canUsePasskey: boolean;
    let openable: OpenableAccount[];
    try {
      openable = await api.openableAccounts();
      let selected = session;
      // 作り直しで切り離されたほうを覚えている端末でも、そちらを署名で開く
      const others = openable.map((other) => other.accountId).filter((id) => id !== accountId);
      for (const device of [accountId, ...others].flatMap((id) => devicesOf(stored, id))) {
        selected = await select(selected, device.accountId);
        if (await openWithDevice(api, device, selected)) {
          await settleDevice(device.deviceId);
          tabs.announce('signed-in');
          return { view: openView(device, 'online') };
        }
        if (await isRemoved(api, device)) {
          await forgetRemoved(device);
          tabs.announce('signed-out');
          deviceRemoved = true;
        }
      }
      await select(selected, accountId);
      canUsePasskey = await opener.canUsePasskey();
    } catch (error) {
      return withoutServer(error, stored.current?.accountId === accountId ? stored.current : null);
    }
    return { view: unlockView(accountId, stored, { deviceRemoved, canUsePasskey, openable }) };
  }

  /** 鍵を開く相手を、同じアドレスの別のアカウントに替える */
  async function select(session: KeyPendingSession, accountId: string): Promise<KeyPendingSession> {
    if (session.accountId === accountId) return session;
    const selected = await api.selectAccount(accountId);
    if (selected.state !== 'key-pending' || selected.accountId !== accountId) {
      throw new ApiError('trouble');
    }
    return selected;
  }

  /** 外された端末の鍵を消す。まだ送っていない変更があれば、書き出すための鍵だけを残す */
  async function forgetRemoved({ accountId, deviceId }: RememberedDevice): Promise<void> {
    // 分からないときは、残すほうに倒す
    const unsent = await ports.unsentAccounts().catch(() => [accountId]);
    await (unsent.includes(accountId) ? store.leave(deviceId) : store.forget(deviceId));
  }

  /** ほかのアカウントの、まだ送っていない変更が残っている。分からないときも、確かめてもらう */
  const hasUnsentOfOthers = async (accountId: string): Promise<boolean> =>
    ports.unsentAccounts().then(
      (accountIds) => accountIds.some((other) => other !== accountId),
      () => true,
    );

  /** セッションがない。鍵を消すのは、サーバーが「外された」とはっきり答えたときだけ */
  async function arriveSignedOut(stored: StoredDevices): Promise<Outcome> {
    if (opened?.deviceId === null) return { view: openView(opened, 'signed-out') };
    const { current, candidate } = stored;
    if (current) {
      const known = await deviceStatus(api, current);
      if (known?.status !== 'removed') {
        return { view: openView(current, 'signed-out', known?.standing) };
      }
      await forgetRemoved(current);
      opened = null;
      // ほかのタブも、メモリの鍵を捨てる
      tabs.announce('signed-out');
      return { view: entryView('device-removed') };
    }
    return {
      view: entryView(candidate ? 'unfinished' : stored.idleLock?.locked ? 'idle-locked' : null),
    };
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
    notRemembered = null;
    const stored = await loadDevices();
    // 作りかけがあれば続ける。控えてもらった復旧キーを、そのまま使えるようにするため
    if (draft?.continuesWith(session, email)) {
      return draft.sent ? submit(draft) : showDraft(draft);
    }
    const superseded = draft && (await supersededBy(draft, session, email));
    dropDraft();
    // 続きは、読んでもらってから確かめ直して進める
    if (superseded) return { view: { screen: 'recovery-key-void', reason: superseded } };
    if (session.state !== 'registration') return arrive(session, stored);
    return startDraft(await RegistrationDraft.create({ kind: 'registration', email }));
  }

  /** 控えてもらった復旧キーが、同じアドレスの別のアカウントのせいで使えなくなったか */
  async function supersededBy(
    { purpose, accountId }: RegistrationDraft,
    session: Session,
    email: EmailAddress,
  ): Promise<'registered-elsewhere' | 'reset-elsewhere' | null> {
    if (session.state === 'registration' || session.accountId === accountId) return null;
    if (purpose.kind === 'registration') {
      return purpose.email === email ? 'registered-elsewhere' : null;
    }
    const accounts = await api.openableAccounts();
    return accounts.some((other) => other.accountId === purpose.previousId)
      ? 'reset-elsewhere'
      : null;
  }

  function startDraft(created: RegistrationDraft): Promise<Outcome> {
    dropDraft();
    draft = created;
    return showDraft(created);
  }

  async function showDraft(current: RegistrationDraft): Promise<Outcome> {
    const text = await current.recoveryKeyText();
    return { view: { screen: 'recovery-key', purpose: current.purpose.kind, text } };
  }

  async function submit(current: RegistrationDraft): Promise<Outcome> {
    try {
      await sendPendingLogout();
      const session = await api.session();
      if (session?.state === 'open' && session.accountId === current.accountId) {
        // 前に送った分で登録でき、応答だけが届いていなかった
        return await finishRegistration(current, session);
      }
      if (!current.canSendWith(session)) return interrupted(current);
      if (current.device) await saveCandidate(current.device);
      if (current.device) notRemembered = null;
      else await chooseNotToRemember(current.accountId);
      return await finishRegistration(current, await current.send(api));
    } catch (error) {
      const problem = problemOf(error);
      const purpose = current.purpose.kind;
      switch (problem) {
        case 'already-registered':
        case 'reset-refused': {
          if (current.device) await store.forget(current.device.deviceId);
          dropDraft();
          const elsewhere = purpose === 'reset' ? 'reset-elsewhere' : 'registered-elsewhere';
          const reason = problem === 'reset-refused' ? problem : elsewhere;
          return { view: { screen: 'recovery-key-void', reason } };
        }
        case 'unauthenticated':
        case 'forbidden':
          return interrupted(current);
        default:
          if (!current.sent) throw error;
          return { view: { screen: 'registration-unknown', purpose }, problem };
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

  /** サーバーで開けた。覚える端末なら、置いた鍵を本物にする */
  async function finish(session: Session, account: OpenedAccount): Promise<Outcome> {
    openedBy(session, account);
    try {
      if (account.deviceId === null) {
        await openedWithoutDevice(account.accountId, true);
      } else {
        await settleDevice(account.deviceId);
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
    const stored = await loadDevices();
    if (session === null || session.state === 'registration') {
      return { next: { view: entryView(stored.candidate ? 'unfinished' : 'session-expired') } };
    }
    const openable = session.state === 'key-pending' || session.deviceId === null;
    if (session.accountId !== accountId || !openable) {
      return { next: await arrive(session, stored) };
    }
    return { session };
  }

  /** @param remember 選べない画面では null */
  async function unlock(
    accountId: string,
    remember: boolean | null,
    openKey: () => Promise<AccountKey>,
    cancelWithdrawal: boolean,
  ): Promise<Outcome> {
    const ready = await readyToUnlock(accountId);
    if ('next' in ready) return ready.next;
    return openWithAccountKey(ready.session, await openKey(), remember, cancelWithdrawal);
  }

  /**
   * AK が開けた後の、残り。AK は、使い終わったらここで消す。
   * @param remember 選べない画面では null
   * @param cancelWithdrawal 開くと退会を取り消すことを、画面で伝えてある
   */
  async function openWithAccountKey(
    session: KeyPendingSession | OpenSession,
    accountKey: AccountKey,
    remember: boolean | null,
    cancelWithdrawal = false,
  ): Promise<Outcome> {
    const { accountId } = session;
    let authKey: AuthKey | undefined;
    try {
      const vaults = await openVaults(accountId, accountKey, await api.vaultKeyWraps());
      authKey = await deriveAuthKey(accountKey);
      if (remember) notRemembered = null;
      else if (remember === false) await chooseNotToRemember(accountId);
      if (session.state === 'open') {
        const outcome = await finish(session, { accountId, deviceId: null, vaults });
        return await openHouseholds(outcome, accountId, accountKey);
      }
      const device = remember ? await createDevice(accountId, vaults) : null;
      if (device) await saveCandidate(device.remembered);
      const request = device?.request ?? null;
      const finished = await finish(
        await api.unlockWithAuthKey(authKey, request, cancelWithdrawal),
        { accountId, deviceId: device?.remembered.deviceId ?? null, vaults },
      );
      const outcome = await openHouseholds(finished, accountId, accountKey);
      return cancelWithdrawal ? { ...outcome, notice: 'withdrawal-cancelled' } : outcome;
    } finally {
      accountKey.fill(0);
      authKey?.fill(0);
    }
  }

  /** 新しく開いた端末で、共有の保管庫の鍵も、同じ操作で開く。開けなくても、自分だけの保管庫は使える */
  async function openHouseholds(
    outcome: Outcome,
    accountId: string,
    accountKey: AccountKey,
  ): Promise<Outcome> {
    if (outcome.view.screen !== 'open') return outcome;
    const personal = outcome.view.account.vaults[0]?.id;
    const keys = await ports.household.open(accountId, accountKey, personal);
    return withHouseholds(outcome, accountId, keys);
  }

  /** 開いた共有の保管庫の鍵を端末に置き、画面に渡す */
  async function withHouseholds(
    outcome: Outcome,
    accountId: string,
    keys: readonly HouseholdKeys[],
  ): Promise<Outcome> {
    const { view } = outcome;
    if (keys.length === 0 || view.screen !== 'open' || view.account.accountId !== accountId)
      return outcome;
    const households = await saveHouseholds(view.account, keys);
    if (!households) return outcome;
    return { ...outcome, view: { ...view, account: { ...view.account, households } } };
  }

  /** @returns 使う鍵のすべて。待つ間にログアウトして、端末から消えていたら null */
  async function saveHouseholds(
    { deviceId, households: before = [] }: OpenedAccount,
    keys: readonly HouseholdKeys[],
  ): Promise<readonly HouseholdKeys[] | null> {
    if (deviceId === null) return mergeKeys(before, keys);
    // 端末に置けなければ、メモリだけで使う。次に確かめ直した後は、もう一度開いてもらう
    const saved = await store.saveHouseholds(deviceId, keys).catch(() => mergeKeys(before, keys));
    // オーナーが替わったことも伝える。前のオーナーの配る鍵を、ほかのタブが受け取らないように
    const isNew = ({ id, vault, manager, ownerFloor }: HouseholdKeys) => {
      const held = before.find((keys) => keys.id === id);
      return (
        vault?.keyVersion !== held?.vault?.keyVersion ||
        manager.term !== held?.manager.term ||
        ownerFloor !== held.ownerFloor
      );
    };
    if (saved?.some((keys) => keys.vault && isNew(keys))) {
      tabs.announce('signed-in');
    }
    return saved;
  }

  /** パスキーで入った。PRF の出力があれば、続けて鍵も開く */
  async function afterPasskey(
    session: Session,
    passkeyId: string,
    prf: PrfOutput | null,
    remember: boolean,
  ): Promise<Outcome> {
    notRemembered = null;
    // 覚えた端末なら、端末の署名で開く。端末を二重に登録しないため
    const outcome = await arrive(session, await loadDevices());
    const { view } = outcome;
    if (session.state !== 'key-pending' || view.screen !== 'unlock' || !prf) return outcome;
    // 別のアカウントの鍵や変更が残っているときと、外された端末では、確かめてもらってから進む
    const { left } = await store.load();
    if (view.replacesOther || left.length > 0 || (await hasUnsentOfOthers(session.accountId))) {
      return outcome;
    }
    try {
      const { passkeys } = await api.passkeyKeyWraps();
      const wrap = passkeys.find(({ id }) => id === passkeyId);
      const accountKey = wrap && (await openAccountKeyWithPrf(prf, session.accountId, wrap));
      return accountKey
        ? await openWithAccountKey(session, accountKey, view.canRemember ? remember : null)
        : outcome;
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

  /** 中身の画面に戻る */
  async function backToOpen(notice: KeyChangeNotice | null = null): Promise<void> {
    if (!opened) return act(look);
    epoch += 1;
    update({ view: openView(opened, 'checking'), problem: null, notice });
    return lookQuietly();
  }

  /** 開いた鍵で出している画面を、すぐに閉じて確かめ直す */
  function leavePrivateScreen(): void {
    opened = null;
    closeSetup();
    epoch += 1;
    const view = keys.interrupt();
    update({ view: view ?? { screen: 'starting' }, busy: false, problem: null, notice: null });
    void lookQuietly(() => state.view.screen === 'starting');
  }

  /**
   * 退会した。端末の鍵を先に消す。消せなくても、次に開いたときに、サーバーが「外された」と答えて消える。
   */
  async function afterWithdrawal(
    accountId: string,
    unsent: readonly string[],
    notice: 'withdrawn' | 'withdrawal-uncertain',
  ): Promise<Outcome> {
    opened = null;
    notRemembered = null;
    codeRequest = null;
    const erased = await store.clear().then(
      () => true,
      () => false,
    );
    await ports.discardUnsent(accountId, unsent).catch(() => undefined);
    tabs.announce('signed-out');
    return { view: entryView(notice), ...(!erased && { problem: 'keys-not-erased' }) };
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
      // 新しい復旧キーを送っている間は、どちらが有効かを伝えるまで画面を替えない
      if (keys.sending()) return;
      if (keys.pending() || PRIVATE_SCREENS.includes(screen)) leavePrivateScreen();
    } else if (['open', 'unlock', 'lost-key', 'unreachable'].includes(screen)) {
      void lookQuietly();
    } else if (screen === 'entry' && draft === null) {
      void lookQuietly((view) => view.screen === 'open' && view.connection === 'online');
    }
  }

  const keys = createKeyChanges({
    api,
    authenticator,
    opener,
    exclusive,
    settled,
    act,
    perform,
    look,
    lookQuietly,
    afterWithdrawal,
    connectAgent: ports.connectAgent,
    allowAgents: ports.allowAgents,
    loosenAgent: ports.loosenAgent,
    household: ports.household,
    withHouseholds,
    stillOpen,
    backToOpen,
    view: () => state.view,
    busy: () => state.busy,
    account: () => opened,
    startPasskeySetup: (accountId, accountKey) => startSetup(accountId, accountKey, 'settings'),
  });
  const emailChange = createEmailChange({
    api,
    opener,
    act,
    look,
    stillOpen,
    now,
    view: () => state.view,
    accountId: () => opened?.accountId ?? null,
  });
  const reset = createAccountReset({
    api,
    act,
    look,
    startDraft,
    dropDraft,
    view: () => state.view,
  });
  tabs.listen(onTabMessage);

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): IdentityState => state,

    /** 設定の「ログインと鍵」からの、鍵の変更 */
    keys,

    /** メールアドレスの変更のうち、鍵を開く前の確かめ */
    emailChange,

    /** 鍵をすべてなくしたときの、作り直し */
    reset,

    /** 本人が画面に触った。「使わないときは鍵を閉じる」の時間を、数え直す */
    async used(): Promise<void> {
      const at = now();
      if (usedAt !== null && Math.abs(at - usedAt) < USE_INTERVAL) return;
      usedAt = at;
      try {
        if (!(await lockIfIdle())) await store.markUsed(at);
      } catch {
        // 端末に書けないときは、早めに閉じるほうに倒れる
      }
    },

    /** だれも触っていないまま、時間がたったかもしれない */
    async lockIfIdle(): Promise<void> {
      await lockIfIdle().catch(() => undefined);
    },

    /** 「使わないときは鍵を閉じる」を選んでいるか */
    locksWhenIdle: async (): Promise<boolean> => (await store.load()).idleLock !== null,
    setLocksWhenIdle: (on: boolean): Promise<void> => store.setIdleLock(on ? now() : null),

    /** 起動したときと、つながらなかった後に、もう一度確かめる */
    start: (): Promise<void> => act(look, { interruptible: true }),

    /** ほかの API が「ログインしていない」と答えた。`checks` は進めない。進めると、また受け取って断られ、繰り返す */
    sessionLost: (): Promise<void> =>
      state.view.screen === 'open' ? lookQuietly() : Promise.resolve(),

    wake,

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
        if (!draft) return look();
        const { current } = await store.load();
        const replacesOther = current !== null;
        const purpose = draft.purpose.kind;
        return { view: { screen: 'recovery-key-check', purpose, replacesOther } };
      }),

    showRecoveryKey: (): Promise<void> =>
      act(async () => (!draft || draft.sent ? { view: state.view } : showDraft(draft))),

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

    /** 「鍵を開く」画面で、同じアドレスの別のアカウントを選ぶ */
    selectAccount: (accountId: string): Promise<void> =>
      act(async () => arrive(await api.selectAccount(accountId), await loadDevices())),

    unlockWithRecoveryKey(text: string, remember: boolean): Promise<void> {
      const { view } = state;
      if (view.screen !== 'unlock') return Promise.resolve();
      const { accountId, canRemember, detached } = view;
      return act(async () => {
        // 打ち間違いは、サーバーに聞く前に伝える
        (await parseRecoveryKey(text)).fill(0);
        return unlock(
          accountId,
          canRemember ? remember : null,
          () => opener.withRecoveryKey(accountId, text),
          detached?.reason === 'withdrawal',
        );
      });
    },

    unlockWithPasskey(remember: boolean): Promise<void> {
      const { view } = state;
      if (view.screen !== 'unlock') return Promise.resolve();
      const { accountId, canRemember, detached } = view;
      return perform(async (current) => {
        const ready = await exclusive(async () => {
          const checked = await readyToUnlock(accountId);
          return 'next' in checked ? checked : { offered: await api.passkeyKeyWraps() };
        });
        if ('next' in ready) return ready.next;
        const accountKey = await opener.withPasskey(accountId, ready.offered, current);
        try {
          return await settled(() =>
            unlock(
              accountId,
              canRemember ? remember : null,
              () => Promise.resolve(accountKey),
              detached?.reason === 'withdrawal',
            ),
          );
        } finally {
          accountKey.fill(0);
        }
      });
    },

    /** パスキーを作って足す。途中で失敗したら、もう一度呼べば続きから始まる */
    createPasskey: (): Promise<void> =>
      perform(async () => {
        const account = opened;
        const mine = setup;
        if (!mine || !account) return settled(look);
        let opensKeys: boolean;
        try {
          opensKeys = await mine.passkey.run(exclusive);
        } catch (error) {
          const problem = problemOf(error);
          return {
            view: setupView(),
            problem: problem === 'passkey-rejected' ? 'passkey-not-added' : problem,
          };
        }
        // 待つ間に先へ進み、また作り始めていれば、そちらは閉じない
        if (setup === mine) closeSetup();
        return { view: opensKeys ? openView(account, 'online') : { screen: 'passkey-login-only' } };
      }),

    /**
     * パスキーを作らずに、または作り終えて、中身に戻る。認証器やほかのタブを待っている間でも、
     * 待つのをやめて進める。後から認証器が作り終えたら、PasskeySetup が消してもらう
     */
    async leavePasskeySetup(): Promise<void> {
      if (state.busy) {
        if (state.view.screen !== 'passkey-setup') return;
        epoch += 1;
        update({ busy: false });
      }
      closeSetup();
      return backToOpen();
    },

    /** 設定画面の一覧 */
    passkeys: async (): Promise<PasskeySummary[]> => {
      const accountId = opened?.accountId;
      return exclusive(async () => {
        // ほかのタブで入った、別のアカウントの一覧を見せない
        if (accountId === undefined || !(await stillOpen(accountId))) {
          throw new ApiError('unauthenticated');
        }
        return (await api.passkeys()).passkeys;
      });
    },

    /** 鍵を開かずにやめる。途中まで置いた鍵だけを片付け、前から使えている鍵には触らない */
    leaveUnlock: (): Promise<void> =>
      act(async () => {
        await api.logOut();
        opened = null;
        notRemembered = null;
        const { current, candidate } = await store.load();
        if (candidate) await store.forget(candidate.deviceId);
        return { view: entryView(null, current !== null) };
      }),

    /** 登録をやめて、入口に戻る。作りかけの鍵は捨てる */
    leaveRegistration: (): Promise<void> =>
      act(async () => {
        await api.logOut();
        dropDraft();
        const { current } = await store.load();
        return { view: entryView(null, current !== null) };
      }),

    /** 中身を開く鍵が、この端末に残っていれば返す。まだ送っていない変更を書き出すため */
    async keysOf(accountId: string): Promise<LeftKeys | null> {
      const { current, candidate, left } = await store.load();
      const device = [current, candidate].find((found) => found?.accountId === accountId);
      if (device) return { accountId, vaults: openableVaults(device.vaults, device.households) };
      return left.find((keys) => keys.accountId === accountId) ?? null;
    },

    /** 聞かずに受け取った共有の保管庫の鍵を、端末に置く。待つ間にアカウントが替わっていたら、何もしない */
    keepHouseholds: (accountId: string, keys: readonly HouseholdKeys[]): Promise<void> =>
      exclusive(async () => {
        if (opened?.accountId !== accountId) return;
        const households = await saveHouseholds(opened, keys);
        if (!households || (opened as OpenedAccount | null)?.accountId !== accountId) return;
        opened = { ...opened, households };
        const { view } = state;
        if (view.screen === 'open') update({ view: { ...view, account: opened } });
      }),

    /** もう入っていない保管庫の鍵を、端末から消す。送っていない変更をどうするかが、決まった後に呼ぶ */
    dropHouseholds: (accountId: string, ids: readonly string[]): Promise<void> =>
      exclusive(async () => {
        if (opened?.accountId !== accountId) return;
        const { deviceId, households: before = [] } = opened;
        const households =
          deviceId === null
            ? withoutEnded(before, ids)
            : await store.dropHouseholds(deviceId, ids).catch(() => null);
        // 端末から消せなければ、次に開いたときに、また消す
        if (!households || (opened as OpenedAccount | null)?.accountId !== accountId) return;
        opened = { ...opened, households };
        const { view } = state;
        if (view.screen === 'open') update({ view: { ...view, account: opened } });
      }),

    /** 外された端末に、鍵だけが残っているアカウント */
    leftAccounts: async (): Promise<readonly string[]> =>
      (await store.load()).left.map(({ accountId }) => accountId),
    forgetLeft: (accountId: string): Promise<void> => exclusive(() => store.forgetLeft(accountId)),

    /**
     * 端末の鍵をすぐに消す。サーバーには、つながったときに伝える
     * @param erased 鍵を消せたら、伝えるのを待たずに呼ぶ
     */
    async signOut(erased?: () => void): Promise<void> {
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
      erased?.();
      // 前に頼まれた確かめ直しが後から走ると、つながらないときに、入口が「鍵がない」の画面に替わる
      lookAgain = null;
      opened = null;
      notRemembered = null;
      codeRequest = null;
      dropDraft();
      closeSetup();
      keys.interrupt();
      tabs.announce('signed-out');
      if (mine === epoch) update({ busy: false, view: entryView('signed-out') });
      await sendLogoutLater();
    },

    /**
     * この端末に鍵を置いているアカウントを渡す。渡した先が終わるまで、ログインやログアウトで変わらない。
     * null は、使わない間に鍵を閉じていて、だれが戻ってくるかが分からない
     */
    withRemembered: <T>(work: (accountIds: readonly string[] | null) => Promise<T>): Promise<T> =>
      exclusive(async () => {
        const { current, candidate, idleLock } = await store.load();
        if (idleLock?.locked) return work(null);
        return work([current, candidate].flatMap((device) => device?.accountId ?? []));
      }),

    /** 設定画面に出す。端末には置かない */
    email: (): Promise<string> => api.email(),
    account: (): Promise<OwnAccount> => api.account(),

    /** 使えるようになるのを待つ申し込み。ログインしていない人も使う */
    waitlist: {
      isOpen: (): Promise<boolean> => api.waitlistOpen(),

      /** @returns 受け付けたら null */
      join(input: string): Promise<Problem | null> {
        const email = parseEmailAddress(input);
        if (email === undefined) return Promise.resolve('invalid-email');
        return api.joinWaitlist(email).then(() => null, problemOf);
      },
    },

    /** 運営者が見る「使える人」 */
    people: {
      list: (): Promise<AllowedPeople> => keys.ask(() => api.people()),

      /** 足すのは、鍵を開いた後 */
      add(input: string): Promise<void> {
        const email = parseEmailAddress(input);
        if (email !== undefined) return keys.start({ kind: 'add-person', email });
        if (!state.busy) update({ problem: 'invalid-email', notice: null });
        return Promise.resolve();
      },

      /** @returns 外せたら null */
      remove: (id: string): Promise<Problem | null> =>
        keys.ask(() => api.removePerson(id)).then(() => null, problemOf),

      /** 使えるようになるのを待っている人 */
      waiting: (): Promise<WaitingPeople> => keys.ask(() => api.waitingPeople()),

      waitingCount: (): Promise<number> => keys.ask(() => api.waitingCount()),

      /** 使えるようにするのは、鍵を開いた後 */
      approve: ({ id, email }: Pick<WaitingPerson, 'id' | 'email'>): Promise<void> =>
        keys.start({ kind: 'approve-waiting', id, email }),

      /** @returns 待機リストから消せたら null */
      dismiss: (id: string): Promise<Problem | null> =>
        keys.ask(() => api.dismissWaiting(id)).then(() => null, problemOf),

      /** 画面を離れた。伝えたことを、ほかの画面に残さない */
      leave() {
        if (!state.busy) update({ problem: null, notice: null });
      },
    },
  };
}

function devicesOf({ current, candidate }: StoredDevices, accountId: string): RememberedDevice[] {
  return [current, candidate].filter(
    (device) => device !== null && device.accountId === accountId,
  ) as RememberedDevice[];
}
