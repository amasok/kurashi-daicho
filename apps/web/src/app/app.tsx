import { useEffect, useSyncExternalStore } from 'react';
import type { Identity } from '../contexts/identity/index.ts';
import { IdentityScreens } from '../contexts/identity/ui/identity-screens.tsx';
import type { Library } from '../contexts/library/index.ts';
import { isForm } from '../contexts/library/ui/navigation.ts';
import { Cover } from './cover.tsx';
import { Home } from './home.tsx';
import type { Updates } from './service-worker.ts';
import { goTo, usePath } from './use-path.ts';

const noSubscription = () => () => undefined;
const noUpdate = () => false;

export function App({
  identity,
  library,
  updates,
}: {
  identity: Identity;
  library: Library;
  updates: Updates | null;
}) {
  const state = useSyncExternalStore(identity.subscribe, identity.state);
  const updateReady = useSyncExternalStore(
    updates?.subscribe ?? noSubscription,
    updates?.isReady ?? noUpdate,
  );
  const { view } = state;
  // 読み直すと、入力した内容が消える
  const entering = isForm(usePath()) && view.screen === 'open';
  useEffect(() => {
    // 次にログインしたときは、一覧から始める
    if (view.screen === 'entry') goTo('/', { replace: true });
  }, [view.screen]);

  return (
    <>
      {view.screen === 'open' ? (
        <Home
          key={view.account.accountId}
          identity={identity}
          library={library}
          view={view}
          state={state}
        />
      ) : view.screen === 'starting' ||
        view.screen === 'closed' ||
        view.screen === 'unreachable' ? (
        <Cover identity={identity} view={view} busy={state.busy} />
      ) : (
        <IdentityScreens identity={identity} state={state} />
      )}
      <div role="status">
        {updateReady && !state.drafting && !entering && (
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
