import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Agents } from '../contexts/agent/index.ts';
import { AgentScreens } from '../contexts/agent/ui/agent-screens.tsx';
import { AGENTS_PATH, isAgentPath } from '../contexts/agent/ui/navigation.ts';
import { PersonalAgents } from '../contexts/agent/ui/personal-vault.tsx';
import type { Households } from '../contexts/household/index.ts';
import { DepartedBar, HouseholdBar } from '../contexts/household/ui/bars.tsx';
import { HouseholdScreens } from '../contexts/household/ui/household-screens.tsx';
import {
  isVaultPath,
  JOIN_PATH,
  NEW_PATH,
  receivedPath,
  rotatePath,
  vaultPath,
} from '../contexts/household/ui/navigation.ts';
import type {
  AccountStanding,
  AppLockControl,
  Connection,
  Identity,
  IdentityState,
  View,
} from '../contexts/identity/index.ts';
import { KEY_CHANGE_NOTICES } from '../contexts/identity/ui/messages.ts';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import { SecurityScreen } from '../contexts/identity/ui/security.tsx';
import { useRemote } from '../contexts/identity/ui/use-remote.ts';
import { standingMessage } from '../contexts/identity/ui/standing.tsx';
import {
  hasMoney,
  hasNotice,
  isDeleted,
  isTodo,
  isInUse,
  type Library,
  type LibraryState,
  needsDecision,
} from '../contexts/library/index.ts';
import { LibraryScreens } from '../contexts/library/ui/library-screens.tsx';
import type { Delivery } from '../contexts/library/ui/messages.ts';
import {
  DEADLINES_PATH,
  EXPORT_PATH,
  isForm,
  isTopPath,
  LIST_PATH,
  MONEY_PATH,
  STALE_ASSETS_PATH,
  type TopPath,
  UNSENT_PATH,
} from '../contexts/library/ui/navigation.ts';
import { NoticeDeliveryProvider } from '../contexts/library/ui/notice.tsx';
import { RemindersProvider } from '../contexts/library/ui/reminders.tsx';
import { ScreenBoundary } from '../contexts/library/ui/screen-boundary.tsx';
import type { Reminder, Signals } from '../contexts/reminder/index.ts';
import { ReminderOffer } from '../contexts/reminder/ui/offer.tsx';
import { showsReminders } from '../contexts/reminder/ui/reminder-section.tsx';
import { joinedVaults } from '../contexts/vault/index.ts';
import { AgentNote, agentVaults, usesAgents } from './agent-vaults.tsx';
import { ExportPage } from './export.tsx';
import type { HiddenAmounts } from './hidden-amounts.ts';
import type { Install } from './install.ts';
import { InstallBar, InstallGuide } from './install-guide.tsx';
import { Reminders } from './reminders.tsx';
import { delivers } from './delivers.ts';
import { inviteLink } from './invite-link.ts';
import { Link } from './link.tsx';
import { Cheer, cheer, SwipeDone, Tick } from './motion/done.tsx';
import { watchEdge } from './motion/edge.ts';
import { Sheet } from './motion/sheet.tsx';
import { arrive, forget, slideTo, watchStage } from './motion/stage.ts';
import { PdfView } from './pdf/pdf-view.tsx';
import { PEOPLE_PATH, PeopleScreen } from './people.tsx';
import { Settings } from './settings.tsx';
import { StillConnectedNote } from './still-connected.tsx';
import { WithdrawScreen } from './withdraw.tsx';
import { goBack, goTo, isLeaving, usePath } from './use-path.ts';
import { VaultContents } from './vaults.tsx';

/** 結果の分からないものを確かめる画面。断られたときに、入力と理由を出せるところ */
const SENDING_PATHS = {
  create: () => NEW_PATH,
  join: () => JOIN_PATH,
  invite: vaultPath,
  'invite-by-name': vaultPath,
  accept: receivedPath,
  approve: vaultPath,
  rotate: rotatePath,
  raise: vaultPath,
  'allow-agents': vaultPath,
  'take-over': vaultPath,
  'hand-over': vaultPath,
  disband: vaultPath,
};
const SECURITY_PATH = '/settings/security';
const WITHDRAW_PATH = '/settings/withdraw';
const NAVIGATION = { Link, goTo, goBack, slideTo, Sheet, SwipeDone, Cheer, cheer, Tick };

const TABS = [
  { path: DEADLINES_PATH, label: '期限', icon: 'calendar' },
  { path: LIST_PATH, label: '一覧', icon: 'list' },
  { path: MONEY_PATH, label: 'お金', icon: 'yen' },
  { path: '/settings', label: '設定', icon: 'settings' },
] as const;

/** ログインした後の画面 */
export function Home({
  identity,
  appLock,
  library,
  agents,
  households,
  reminder,
  signals,
  view,
  state,
  install,
  amounts,
}: {
  identity: Identity;
  appLock: AppLockControl;
  library: Library;
  agents: Agents;
  households: Households;
  reminder: Reminder;
  signals: Signals;
  view: Extract<View, { screen: 'open' }>;
  state: IdentityState;
  install: Install;
  amounts: HiddenAmounts;
}) {
  const path = usePath();
  useLayoutEffect(watchStage, []);
  useEffect(() => watchEdge(isLeaving), []);
  useLayoutEffect(arrive, [path]);
  /** 最後に見ていた、期限・一覧・お金。製品を開いている間も、下のメニューと横の一覧に残す */
  const [top, setTop] = useState<TopPath>(
    isTopPath(path) ? path : path === STALE_ASSETS_PATH ? MONEY_PATH : DEADLINES_PATH,
  );
  if (isTopPath(path) && path !== top) setTop(path);
  const products = useSyncExternalStore(library.subscribe, library.state);
  const isHidden = useSyncExternalStore(amounts.subscribe, () => amounts.state().hidden);
  useLayoutEffect(forget, [isHidden]);
  const known = useRef<ReadonlySet<string>>(new Set());
  // 消した記録や、外れた保管庫の記録も、前の画面の写しに残さない
  useLayoutEffect(() => {
    const ids = new Set(products.entries.flatMap((entry) => (isDeleted(entry) ? [] : [entry.id])));
    if ([...known.current].some((id) => !ids.has(id))) forget();
    known.current = ids;
  }, [products.entries]);
  const agentsState = useSyncExternalStore(agents.subscribe, agents.state);
  const householdState = useSyncExternalStore(households.subscribe, households.state);
  const reminderState = useSyncExternalStore(reminder.subscribe, reminder.state);
  const signalsState = useSyncExternalStore(signals.subscribe, signals.state);
  const online = view.connection === 'online';
  // 切れたログインを続けたとき、結果の分からないトークンの画面に戻す
  useEffect(() => {
    if (agents.state().connecting) goTo(AGENTS_PATH, { replace: true });
  }, [agents]);
  // 招待のリンクを開いてあるときと、結果の分からないものがあるときは、保管庫の画面から始める
  useEffect(() => {
    const { sending } = households.state();
    if (households.arrive()) goTo(JOIN_PATH, { replace: true });
    else if (sending) goTo(SENDING_PATHS[sending.kind](sending.household), { replace: true });
    else if (!isVaultPath(window.location.pathname)) households.leave();
  }, [households]);
  const inVaults = isVaultPath(path);
  /** 保管庫の一覧か、1 つの保管庫を出している。書き出すときも、名前を出して選んでもらう */
  const inAgents = isAgentPath(path);
  const showsVaults = inVaults || path === '/settings' || path === EXPORT_PATH;
  // ログインし直す間はこの画面ごと消えるので、ここで気づくのは、人が離れたときだけ
  const lastPath = useRef(path);
  useEffect(() => {
    const before = lastPath.current;
    lastPath.current = path;
    if (isVaultPath(before) && !isVaultPath(path)) households.leave();
    else if (before === JOIN_PATH && path !== JOIN_PATH) households.dropLink();
    if (before === PEOPLE_PATH && path !== PEOPLE_PATH) identity.people.leave();
  }, [households, identity, path]);
  useEffect(() => {
    if (online && (showsVaults || inAgents)) void households.refresh();
  }, [households, online, showsVaults, inAgents]);
  const needsAgents = path === '/settings' || inVaults || isAgentPath(path);
  useEffect(() => {
    if (online && needsAgents) void agents.refresh();
    // 開いたままの画面に戻ってきたときも、聞き直す
  }, [agents, online, needsAgents, state.checks]);
  const asked = useRemote(
    identity.keys.standing,
    online,
    // 開いたままの画面に戻ってきたときと、「ログインと鍵」を開いたときに聞き直す
    `${String(state.checks)} ${String(path === SECURITY_PATH)}`,
  );
  // ログインが切れているときは、端末の署名で聞いたものを出す
  const standing = view.standing ?? (typeof asked === 'object' ? asked : null);
  const asksSelf = path === '/settings' || path === PEOPLE_PATH || inVaults;
  const askedSelf = useRemote(identity.account, online && asksSelf, state.checks);
  const self = typeof askedSelf === 'object' ? askedSelf : null;
  // 付け戻しで切り離されたアカウントは、見ることだけができる
  const delivery: Delivery =
    standing?.detached?.reason === 'restore'
      ? 'never'
      : online
        ? 'now'
        : view.connection === 'signed-out'
          ? 'login'
          : view.connection === 'checking'
            ? 'check'
            : 'connect';
  // 送れない変更を、先に送るようには言わない
  const toSend = delivery === 'never' ? 0 : products.unsent;
  const barsAt = (place: string) => (
    <>
      <div role="status">
        {state.notice === 'withdrawal-cancelled' && place !== SECURITY_PATH && (
          <div className="connection">
            <p>{KEY_CHANGE_NOTICES[state.notice]}</p>
          </div>
        )}
      </div>
      <ConnectionBar
        connection={view.connection}
        products={products}
        onSignIn={identity.signIn}
        entering={isForm(place)}
      />
      <LostBar library={library} lost={products.lost} />
      {place !== UNSENT_PATH && <UnsentBar products={products} delivery={delivery} />}
      {place !== SECURITY_PATH && <StandingBar standing={standing} online={online} />}
      <DepartedBar households={households} state={householdState} />
      <HouseholdBar
        state={householdState}
        hidden={!online || inVaults}
        action={(to, text) => <Link to={to}>{text}</Link>}
      />
    </>
  );
  const bars = barsAt(path);
  const { vaults, households: shared } = view.account;
  const personalId = vaults[0]?.id;
  const openedIds = joinedVaults(vaults, shared).map(({ id }) => id);
  // 製品の機能が切の間は、その画面への入口を出さない
  const available = products.status !== 'unavailable';
  // 絞り込みでは消さない
  const withMoney = useMemo(() => hasMoney(products.entries), [products.entries]);
  const hasSignals = signalsState.enabled;
  const withNotice = useMemo(
    () =>
      hasNotice(products.entries) ||
      (hasSignals && products.entries.some((entry) => isTodo(entry) && isInUse(entry))),
    [products.entries, hasSignals],
  );
  const { way } = useSyncExternalStore(install.subscribe, install.state);
  // iPhone と iPad では、ホーム画面のアプリだけが知らせを受け取れる。手順は「お知らせ」に出す
  const mustInstall = way === 'home-screen' || way === 'other-app';
  const installGuide = <InstallGuide install={install} unsent={toSend} />;
  const noticeDelivery = {
    delivers: delivers(reminderState),
    sharedVaults: openedIds.filter((id) => id !== personalId),
    settings: <Link to="/settings">設定を開く</Link>,
  };
  const reminders = {
    state: signalsState,
    accountId: view.account.accountId,
    delivers: noticeDelivery.delivers,
    settings: noticeDelivery.settings,
    complete: (vaultId: string, recordId: string, through: number) => {
      void signals.done(vaultId, recordId, through);
    },
    forgive: signals.forgive,
  };
  const libraryBars = (place: string) => (
    <>
      {barsAt(place)}
      {place === '/' && <InstallBar install={install} unsent={toSend} />}
      {!isForm(place) && (
        <ReminderOffer
          reminder={reminder}
          state={reminderState}
          hasNotice={withNotice && online}
          hasSignals={hasSignals}
          onFailed={() => {
            goTo('/settings');
          }}
        />
      )}
    </>
  );
  const tabs = TABS.filter(
    (tab) =>
      (available || (tab.path !== LIST_PATH && tab.path !== MONEY_PATH)) &&
      (withMoney || tab.path !== MONEY_PATH),
  );
  const currentTab = path.startsWith('/settings') ? '/settings' : available ? top : DEADLINES_PATH;
  return (
    <div className="home">
      <span className="brand home-brand">{import.meta.env.APP_NAME}</span>
      <div className="home-content">
        {path === '/settings' ? (
          <>
            {bars}
            <Settings
              key={view.account.accountId}
              identity={identity}
              library={library}
              agents={agentsState}
              household={householdState}
              self={self}
              view={view}
              state={state}
              products={products}
              signals={signals}
              undone={Object.keys(signalsState.unsent).length}
              available={available}
              sendable={available && delivery === 'now'}
              amounts={amounts}
              reminders={
                <Reminders
                  reminder={reminder}
                  state={reminderState}
                  personalId={personalId}
                  openedIds={openedIds}
                  household={householdState}
                  online={online}
                  installGuide={mustInstall ? installGuide : null}
                  hasSignals={hasSignals}
                />
              }
              installGuide={!(mustInstall && showsReminders(reminderState)) && installGuide}
            />
          </>
        ) : path === SECURITY_PATH ? (
          <>
            {bars}
            <SecurityScreen
              key={view.account.accountId}
              identity={identity}
              appLock={appLock}
              state={state}
              deviceId={view.account.deviceId}
              online={online}
              standing={standing}
              afterKeyChange={
                <StillConnectedNote identity={identity} agents={agents} online={online} />
              }
              onWithdraw={() => {
                goTo(WITHDRAW_PATH);
              }}
              onBack={() => {
                goTo('/settings', { back: true });
              }}
            />
          </>
        ) : path === PEOPLE_PATH && (self === null || self.isOperator) ? (
          <>
            {bars}
            <PeopleScreen
              key={view.account.accountId}
              identity={identity}
              state={state}
              online={online}
              operator={self ? 'yes' : askedSelf === 'failed' ? 'failed' : 'loading'}
              onBack={() => {
                goBack('/settings');
              }}
            />
          </>
        ) : path === WITHDRAW_PATH ? (
          <>
            {bars}
            <WithdrawScreen
              identity={identity}
              library={library}
              state={state}
              products={products}
              households={householdState}
              online={online}
              available={available}
              detached={standing?.detached != null}
              onBack={() => {
                goBack(SECURITY_PATH);
              }}
            />
          </>
        ) : inVaults ? (
          <>
            {bars}
            <HouseholdScreens
              households={households}
              state={householdState}
              path={path}
              personalId={personalId}
              connection={view.connection}
              writable={delivery !== 'never'}
              busy={state.busy}
              linkOf={inviteLink}
              goTo={goTo}
              onSubmit={(change) => {
                void identity.keys.start({ kind: 'household', change });
              }}
              contents={(id) =>
                openedIds.includes(id) && <VaultContents products={products} vaultId={id} />
              }
              unsentOf={(id) =>
                products.entries.filter((entry) => entry.vaultId === id && entry.waiting).length
              }
              toUnsent={<Link to={UNSENT_PATH}>まだ送っていない変更を見る</Link>}
              toPeople={self?.isOperator && <Link to={PEOPLE_PATH}>「使える人」を開く</Link>}
              usesAgents={usesAgents(agentsState)}
              agentNoteOf={(id) => <AgentNote state={agentsState} vaultId={id} />}
              personalAgents={
                usesAgents(agentsState) && (
                  <PersonalAgents
                    agents={agents}
                    state={agentsState}
                    connection={view.connection}
                    writable={delivery !== 'never'}
                    busy={state.busy}
                    onAllow={(setting) => {
                      void identity.keys.start({ kind: 'allow-agents', setting });
                    }}
                  />
                )
              }
            />
          </>
        ) : isAgentPath(path) ? (
          <>
            {bars}
            <AgentScreens
              agents={agents}
              state={agentsState}
              path={path}
              vaults={agentVaults(householdState)}
              connection={view.connection}
              writable={delivery !== 'never'}
              busy={state.busy}
              goTo={goTo}
              onSubmit={(agent) => {
                void identity.keys.start({ kind: 'connect-agent', agent });
              }}
              onLoosen={(id, name, change) => {
                void identity.keys.start({ kind: 'loosen-agent', id, name, change });
              }}
            />
          </>
        ) : (
          <RemindersProvider value={reminders}>
            <NoticeDeliveryProvider value={noticeDelivery}>
              <ScreenBoundary place="library" path={path} bars={bars}>
                <LibraryScreens
                  library={library}
                  state={products}
                  navigation={NAVIGATION}
                  path={path}
                  top={top}
                  bars={libraryBars(path)}
                  barsBehind={libraryBars(top)}
                  online={online}
                  // 端末に残せないときは、つながっているときだけ登録や編集ができる
                  writable={delivery !== 'never' && (products.kept || online)}
                  delivery={delivery}
                  PdfView={PdfView}
                  exportScreen={
                    <ExportPage
                      key={view.account.accountId}
                      identity={identity}
                      library={library}
                      navigation={NAVIGATION}
                      account={view.account}
                      state={state}
                      products={products}
                      household={householdState}
                      online={online}
                    />
                  }
                />
              </ScreenBoundary>
            </NoticeDeliveryProvider>
          </RemindersProvider>
        )}
      </div>
      <nav className="tabs" aria-label="メイン">
        {tabs.map((tab) => (
          <Link
            key={tab.path}
            to={tab.path}
            aria-current={tab.path === currentTab ? 'page' : undefined}
          >
            <Icon name={tab.icon} />
            {tab.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

function StandingBar({ standing, online }: { standing: AccountStanding | null; online: boolean }) {
  const message = standing && standingMessage(standing);
  return (
    <div role="status">
      {message && (
        <div className="connection">
          <p>{message}</p>
          {online && <Link to={SECURITY_PATH}>くわしく</Link>}
        </div>
      )}
    </div>
  );
}

/** つながっていても、人が決めるまで送れない変更 */
function UnsentBar({ products, delivery }: { products: LibraryState; delivery: Delivery }) {
  const undecided = products.entries.filter(needsDecision).length + products.leftovers.length;
  const count = delivery === 'never' ? products.unsent : undecided;
  return (
    <div role="status">
      {count > 0 && (
        <div className="connection">
          <p>
            <strong>
              {delivery === 'never' ? '送れない変更' : '確かめてほしい変更'}が {count} 件あります
            </strong>
          </p>
          <Link to={UNSENT_PATH}>見る</Link>
        </div>
      )}
    </div>
  );
}

/** 端末にもサーバーにも残っていなくて、外した書類 */
function LostBar({ library, lost }: { library: Library; lost: LibraryState['lost'] }) {
  return (
    <div role="status">
      {lost.length > 0 && (
        <div className="connection">
          <p>
            <strong>見つからない書類を外しました</strong>
            {lost.map(({ product, document }) => `${product}の${document}`).join('、')}
            。もう一度足してください
          </p>
          <button type="button" className="button" onClick={library.dismissLost}>
            閉じる
          </button>
        </div>
      )}
    </div>
  );
}

const CONNECTIONS: Record<Connection, ReactNode> = {
  checking: null,
  online: null,
  offline: 'オフラインです',
  trouble: 'いまはつながりません',
  'signed-out': 'ログインが切れています',
};

function ConnectionBar({
  connection,
  products: { unsent, kept },
  entering,
  onSignIn,
}: {
  connection: Connection;
  products: LibraryState;
  /** 入力の途中。ここでログインすると、入力は消える */
  entering: boolean;
  onSignIn: () => void;
}) {
  const title = CONNECTIONS[connection];
  const signedOut = connection === 'signed-out';
  const losing = !kept && unsent > 0;
  const text = signedOut
    ? entering
      ? 'ここでログインすると、入力は消えます。残すには、別のタブでログインしてください'
      : losing
        ? 'ここでログインすると、まだ送っていない変更は消えます。残すには、別のタブでログインしてください'
        : unsent > 0
          ? `まだ送っていない変更が ${String(unsent)} 件あります。ログインすると送ります`
          : 'この端末にあるものは見られます'
    : unsent > 0
      ? `まだ送っていない変更が ${String(unsent)} 件あります`
      : kept
        ? '登録や変更は、つながったら送ります'
        : '見ることはできます。登録や変更は、つながってからできます';
  return (
    <div role="status">
      {title && (
        <div className="connection">
          {connection === 'offline' && <Icon name="offline" size={26} />}
          <p>
            <strong>{title}</strong>
            {text}
          </p>
          {signedOut ? (
            <button type="button" className="button" onClick={onSignIn}>
              {entering ? '入力を消してログイン' : losing ? '変更を消してログイン' : 'ログイン'}
            </button>
          ) : (
            unsent > 0 && <Link to={UNSENT_PATH}>くわしく</Link>
          )}
        </div>
      )}
    </div>
  );
}
