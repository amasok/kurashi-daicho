import { type ReactNode, useSyncExternalStore } from 'react';
import type {
  AccountStanding,
  Connection,
  Identity,
  IdentityState,
  View,
} from '../contexts/identity/index.ts';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import { SecurityScreen, useRemote } from '../contexts/identity/ui/security.tsx';
import { standingMessage } from '../contexts/identity/ui/standing.tsx';
import type { Library } from '../contexts/library/index.ts';
import { isForm } from '../contexts/library/ui/navigation.ts';
import { LibraryScreens } from '../contexts/library/ui/library-screens.tsx';
import { Link } from './link.tsx';
import { Settings } from './settings.tsx';
import { goBack, goTo, usePath } from './use-path.ts';

const NAVIGATION = { Link, goTo, goBack };

const TABS = [
  { path: '/', label: '一覧', icon: 'list' },
  { path: '/deadlines', label: '期限', icon: 'calendar' },
  { path: '/settings', label: '設定', icon: 'settings' },
] as const;

/** ログインした後の画面 */
export function Home({
  identity,
  library,
  view,
  state,
}: {
  identity: Identity;
  library: Library;
  view: Extract<View, { screen: 'open' }>;
  state: IdentityState;
}) {
  const path = usePath();
  const products = useSyncExternalStore(library.subscribe, library.state);
  const online = view.connection === 'online';
  const asked = useRemote(
    identity.keys.standing,
    online,
    // 開いたままの画面に戻ってきたときと、「ログインと鍵」を開いたときに聞き直す
    `${String(state.checks)} ${String(path === '/settings/security')}`,
  );
  // ログインが切れているときは、端末の署名で聞いたものを出す
  const standing = view.standing ?? (typeof asked === 'object' ? asked : null);
  const bars = (
    <>
      <ConnectionBar
        connection={view.connection}
        onSignIn={identity.signIn}
        entering={isForm(path)}
      />
      {path !== '/settings/security' && <StandingBar standing={standing} online={online} />}
    </>
  );
  // 製品の機能が切の間は、その画面への入口を出さない
  const available = products.status !== 'unavailable';
  const tabs = available ? TABS : TABS.filter((tab) => tab.path !== '/deadlines');
  // 知らない場所は、一覧にする
  const currentTab = tabs.find((tab) => tab.path !== '/' && path.startsWith(tab.path)) ?? tabs[0];
  return (
    <div className="home">
      <span className="brand home-brand">トリセツ</span>
      <div className="home-content">
        {path === '/settings' ? (
          <>
            {bars}
            <Settings
              key={view.account.accountId}
              identity={identity}
              view={view}
              state={state}
              products={available ? products : null}
            />
          </>
        ) : path === '/settings/security' ? (
          <>
            {bars}
            <SecurityScreen
              key={view.account.accountId}
              identity={identity}
              state={state}
              deviceId={view.account.deviceId}
              online={online}
              standing={standing}
              onBack={() => {
                goTo('/settings');
              }}
            />
          </>
        ) : (
          <LibraryScreens
            library={library}
            state={products}
            navigation={NAVIGATION}
            path={path}
            bars={bars}
            online={online}
            // 付け戻しで切り離されたアカウントは、見ることだけができる
            writable={online && standing?.detached?.reason !== 'restore'}
          />
        )}
      </div>
      <nav className="tabs" aria-label="メイン">
        {tabs.map((tab) => (
          <Link key={tab.path} to={tab.path} aria-current={tab === currentTab ? 'page' : undefined}>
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
          {online && <Link to="/settings/security">くわしく</Link>}
        </div>
      )}
    </div>
  );
}

const CONNECTIONS: Record<Connection, ReactNode> = {
  checking: null,
  online: null,
  offline: (
    <>
      <Icon name="offline" size={26} />
      <p>
        <strong>オフラインです</strong>
        見ることはできます。登録や変更は、つながってからできます
      </p>
    </>
  ),
  trouble: (
    <p>
      <strong>いまはつながりません</strong>
      見ることはできます。登録や変更は、つながってからできます
    </p>
  ),
  'signed-out': (
    <p>
      <strong>ログインが切れています</strong>
      この端末にあるものは見られます
    </p>
  ),
};

function ConnectionBar({
  connection,
  entering,
  onSignIn,
}: {
  connection: Connection;
  /** 入力の途中。ここでログインすると、入力は消える */
  entering: boolean;
  onSignIn: () => void;
}) {
  const message = CONNECTIONS[connection];
  return (
    <div role="status">
      {message && (
        <div className="connection">
          {connection === 'signed-out' && entering ? (
            <p>
              <strong>ログインが切れています</strong>
              ここでログインすると、入力は消えます。残すには、別のタブでログインしてください
            </p>
          ) : (
            message
          )}
          {connection === 'signed-out' && (
            <button type="button" className="button" onClick={onSignIn}>
              {entering ? '入力を消してログイン' : 'ログイン'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
