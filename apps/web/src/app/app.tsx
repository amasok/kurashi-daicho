import { useEffect, useSyncExternalStore } from 'react';
import type { Identity } from '../contexts/identity/index.ts';
import { IdentityScreens } from '../contexts/identity/ui/identity-screens.tsx';
import type { Library } from '../contexts/library/index.ts';
import { isForm } from '../contexts/library/ui/navigation.ts';
import { Cover } from './cover.tsx';
import { Home } from './home.tsx';
import { LeftBehindScreen, useLeftBehind } from './left-behind.tsx';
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
  const products = useSyncExternalStore(library.subscribe, library.state);
  const { checking, left, count, recheck } = useLeftBehind(identity, library, view);
  const path = usePath();
  // 読み直すと、入力した内容や、端末に残していない変更が消える
  const entering =
    view.screen === 'open' && (isForm(path) || (!products.kept && products.unsent > 0));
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
      ) : left ? (
        <LeftBehindScreen
          key={left.reason}
          identity={identity}
          library={library}
          view={view}
          state={state}
          left={left}
          onDone={recheck}
        />
      ) : (
        !checking && <IdentityScreens identity={identity} state={state} unsent={count} />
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
