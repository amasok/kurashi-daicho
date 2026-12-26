import type { ReactNode } from 'react';
import type {
  AccountStanding,
  Connection,
  Identity,
  IdentityState,
  View,
} from '../contexts/identity/index.ts';
import { Heading } from '../contexts/identity/ui/parts.tsx';
import { Icon, Picture } from '../contexts/identity/ui/pictures.tsx';
import { SecurityScreen, useRemote } from '../contexts/identity/ui/security.tsx';
import { standingMessage } from '../contexts/identity/ui/standing.tsx';
import { Link } from './link.tsx';
import { Settings } from './settings.tsx';
import { goTo, usePath } from './use-path.ts';

const TABS = [
  { path: '/', label: '一覧', icon: 'list' },
  { path: '/settings', label: '設定', icon: 'settings' },
] as const;

const PATHS = ['/', '/settings', '/settings/security'] as const;

/** ログインした後の画面 */
export function Home({
  identity,
  view,
  state,
}: {
  identity: Identity;
  view: Extract<View, { screen: 'open' }>;
  state: IdentityState;
}) {
  // 知らない場所は、一覧にする
  const current = usePath();
  const path = PATHS.find((known) => known === current) ?? '/';
  const online = view.connection === 'online';
  const asked = useRemote(
    identity.keys.standing,
    online,
    // 開いたままの画面に戻ってきたときと、「ログインと鍵」を開いたときに聞き直す
    `${String(state.checks)} ${String(path === '/settings/security')}`,
  );
  // ログインが切れているときは、端末の署名で聞いたものを出す
  const standing = view.standing ?? (typeof asked === 'object' ? asked : null);
  return (
    <div className="home" data-path={path}>
      <span className="brand home-brand">トリセツ</span>
      <div className="home-content">
        <ConnectionBar connection={view.connection} onSignIn={identity.signIn} />
        {path !== '/settings/security' && <StandingBar standing={standing} online={online} />}
        {path === '/' && <EmptyList />}
        {path === '/settings' && (
          <Settings key={view.account.accountId} identity={identity} view={view} state={state} />
        )}
        {path === '/settings/security' && (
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
        )}
      </div>
      <nav className="tabs" aria-label="メイン">
        {TABS.map((tab) => (
          <Link
            key={tab.path}
            to={tab.path}
            aria-current={tab.path === `/${path.split('/')[1] ?? ''}` ? 'page' : undefined}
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
          {online && <Link to="/settings/security">くわしく</Link>}
        </div>
      )}
    </div>
  );
}

function EmptyList() {
  return (
    <main className="column screen">
      <div className="empty">
        <Picture name="riceCooker" width={150} />
        <Heading>
          まだ何も
          <br />
          入っていません
        </Heading>
      </div>
      <p className="aside">説明書や保証書の登録は、これから使えるようになります。</p>
    </main>
  );
}

const CONNECTIONS: Record<Connection, ReactNode> = {
  checking: null,
  online: null,
  offline: (
    <p>
      <strong>オフラインです</strong>
      この端末にあるものは見られます
    </p>
  ),
  trouble: (
    <p>
      <strong>いまはつながりません</strong>
      この端末にあるものは見られます
    </p>
  ),
  'signed-out': (
    <p>
      <strong>ログインが切れています</strong>
      この端末にあるものは見られます
    </p>
  ),
};

function ConnectionBar({ connection, onSignIn }: { connection: Connection; onSignIn: () => void }) {
  const message = CONNECTIONS[connection];
  return (
    <div role="status">
      {message && (
        <div className="connection">
          {message}
          {connection === 'signed-out' && (
            <button type="button" className="button" onClick={onSignIn}>
              ログイン
            </button>
          )}
        </div>
      )}
    </div>
  );
}
