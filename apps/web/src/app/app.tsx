import { useEffect, useSyncExternalStore } from 'react';
import type { Identity, View } from '../contexts/identity/index.ts';
import { IdentityScreens } from '../contexts/identity/ui/identity-screens.tsx';
import { Cover } from './cover.tsx';
import { Home } from './home.tsx';
import type { Updates } from './service-worker.ts';
import { goTo } from './use-path.ts';

const noSubscription = () => () => undefined;
const noUpdate = () => false;

/** 更新で読み直すと、作りかけの鍵が消える画面 */
const UNSAFE_TO_RELOAD: readonly View['screen'][] = [
  'recovery-key',
  'recovery-key-check',
  'registration-unknown',
];

export function App({ identity, updates }: { identity: Identity; updates: Updates | null }) {
  const state = useSyncExternalStore(identity.subscribe, identity.state);
  const updateReady = useSyncExternalStore(
    updates?.subscribe ?? noSubscription,
    updates?.isReady ?? noUpdate,
  );
  const { view } = state;
  useEffect(() => {
    // 次にログインしたときは、一覧から始める
    if (view.screen === 'entry') goTo('/', { replace: true });
  }, [view.screen]);

  return (
    <>
      {view.screen === 'open' ? (
        <Home identity={identity} view={view} state={state} />
      ) : view.screen === 'starting' ||
        view.screen === 'closed' ||
        view.screen === 'unreachable' ? (
        <Cover identity={identity} view={view} busy={state.busy} />
      ) : (
        <IdentityScreens identity={identity} state={state} />
      )}
      <div role="status">
        {updateReady && !UNSAFE_TO_RELOAD.includes(view.screen) && (
          <div className="update">
            <p>新しい版があります</p>
            <button type="button" onClick={updates?.apply}>
              更新する
            </button>
          </div>
        )}
      </div>
    </>
  );
}
