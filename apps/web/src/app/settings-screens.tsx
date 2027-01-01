// 起動のときには読まない画面。設定から先を 1 つの塊にまとめ、late-screens.ts から読む
import type { ReactNode } from 'react';
import type { Agents, AgentsState } from '../contexts/agent/index.ts';
import { AgentScreens } from '../contexts/agent/ui/agent-screens.tsx';
import { PersonalAgents } from '../contexts/agent/ui/personal-vault.tsx';
import type { Households, HouseholdState } from '../contexts/household/index.ts';
import { HouseholdScreens } from '../contexts/household/ui/household-screens.tsx';
import type {
  AccountStanding,
  AppLockControl,
  Identity,
  IdentityState,
  OwnAccount,
  View,
} from '../contexts/identity/index.ts';
import { SecurityScreen } from '../contexts/identity/ui/security.tsx';
import type { Remote } from '../contexts/identity/ui/use-remote.ts';
import type { Library, LibraryState } from '../contexts/library/index.ts';
import { LateScreen } from '../contexts/library/ui/late-screen.tsx';
import type { Delivery } from '../contexts/library/ui/messages.ts';
import { UNSENT_PATH } from '../contexts/library/ui/navigation.ts';
import type { Reminder, ReminderState, Signals } from '../contexts/reminder/index.ts';
import { showsReminders } from '../contexts/reminder/ui/reminder-section.tsx';
import { AgentNote, agentVaults, usesAgents } from './agent-vaults.tsx';
import type { HiddenAmounts } from './hidden-amounts.ts';
import { isVaultPath } from '../contexts/household/ui/navigation.ts';
import { inviteLink } from './invite-link.ts';
import { LATE_OWNER } from './late-screens.ts';
import { Link } from './link.tsx';
import type { News } from './news.ts';
import { NewsScreen } from './news-screen.tsx';
import { PeopleScreen } from './people.tsx';
import { Reminders } from './reminders.tsx';
import { NEWS_PATH, PEOPLE_PATH, SECURITY_PATH, WITHDRAW_PATH } from './settings-paths.ts';
import { Settings } from './settings.tsx';
import { StillConnectedNote } from './still-connected.tsx';
import { BackBar, Heading } from '../shared/parts.tsx';
import { goBack, goTo } from './use-path.ts';
import { VaultContents } from './vaults.tsx';
import { WithdrawScreen } from './withdraw.tsx';

export { ExportPage } from './export.tsx';

/** 設定と、その先の画面。どれを出すかは、場所 (path) から選ぶ */
export function SettingsScreens({
  path,
  identity,
  appLock,
  library,
  agents,
  households,
  reminder,
  signals,
  view,
  state,
  products,
  agentsState,
  householdState,
  reminderState,
  asked,
  online,
  delivery,
  standing,
  personalId,
  openedIds,
  available,
  hasSignals,
  undone,
  amounts,
  news,
  installGuide,
  mustInstall,
}: {
  path: string;
  identity: Identity;
  appLock: AppLockControl;
  library: Library;
  agents: Agents;
  households: Households;
  reminder: Reminder;
  signals: Signals;
  view: Extract<View, { screen: 'open' }>;
  state: IdentityState;
  products: LibraryState;
  agentsState: AgentsState;
  householdState: HouseholdState;
  reminderState: ReminderState;
  /** サーバーに聞いた、自分のアカウント */
  asked: Remote<OwnAccount>;
  online: boolean;
  delivery: Delivery;
  standing: AccountStanding | null;
  /** 自分だけの保管庫の ID */
  personalId: string | undefined;
  /** 中のものを見られる保管庫 */
  openedIds: readonly string[];
  /** 製品の機能が切なら false */
  available: boolean;
  hasSignals: boolean;
  /** まだ送っていない「やった」の数 */
  undone: number;
  amounts: HiddenAmounts;
  news: News;
  installGuide: ReactNode;
  /** ホーム画面のアプリだけが、知らせを受け取れる */
  mustInstall: boolean;
}) {
  const self = typeof asked === 'object' ? asked : null;
  if (path === '/settings') {
    return (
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
        undone={undone}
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
    );
  }
  if (path === NEWS_PATH) {
    return (
      <NewsScreen
        news={news}
        onBack={() => {
          goBack('/settings');
        }}
      />
    );
  }
  if (path === SECURITY_PATH) {
    return (
      <SecurityScreen
        key={view.account.accountId}
        identity={identity}
        appLock={appLock}
        state={state}
        deviceId={view.account.deviceId}
        online={online}
        standing={standing}
        afterKeyChange={<StillConnectedNote identity={identity} agents={agents} online={online} />}
        onWithdraw={() => {
          goTo(WITHDRAW_PATH);
        }}
        onBack={() => {
          goTo('/settings', { back: true });
        }}
      />
    );
  }
  if (path === PEOPLE_PATH) {
    return (
      <PeopleScreen
        key={view.account.accountId}
        identity={identity}
        state={state}
        online={online}
        operator={self ? 'yes' : asked === 'failed' ? 'failed' : 'loading'}
        onBack={() => {
          goBack('/settings');
        }}
      />
    );
  }
  if (path === WITHDRAW_PATH) {
    return (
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
    );
  }
  if (isVaultPath(path)) {
    return (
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
        ownerScreens={(props) => (
          <LateScreen
            late={LATE_OWNER}
            props={props}
            head={<BackBar title={<Heading>オーナー</Heading>} onBack={props.onBack} />}
          />
        )}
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
    );
  }
  return (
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
  );
}
