import { useSyncExternalStore } from 'react';
import type { Updates } from './service-worker.ts';

const noSubscription = () => () => undefined;
const noUpdate = () => false;

export function App({ updates }: { updates: Updates | null }) {
  const updateReady = useSyncExternalStore(
    updates?.subscribe ?? noSubscription,
    updates?.isReady ?? noUpdate,
  );

  return (
    <>
      <main className="cover">
        <h1 className="cover-title">トリセツ</h1>
        <p className="cover-status">準備中</p>
      </main>
      <footer className="version">版 {__APP_VERSION__}</footer>
      <div role="status">
        {updateReady && (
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
