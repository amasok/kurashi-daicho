import type { Identity, View } from '../contexts/identity/index.ts';

type CoverView = Extract<View, { screen: 'starting' | 'closed' | 'unreachable' }>;

const REASONS = {
  offline: 'オフラインです。この端末には鍵がないので、つながると始められます。',
  trouble: 'いまはつながりません。少し待って、もう一度試してください。',
  storage: 'この端末に置いた鍵を読めません。もう一度試してください。',
  outdated: 'この画面が古いので、端末のデータを読めません。アプリを閉じて、開き直してください。',
} as const;

/** 中身を出せないときの表紙 */
export function Cover({
  identity,
  view,
  busy,
}: {
  identity: Identity;
  view: CoverView;
  busy: boolean;
}) {
  return (
    <>
      <main className="cover">
        <h1 className="cover-title">{import.meta.env.APP_NAME}</h1>
        {view.screen === 'closed' && <p className="cover-status">準備中</p>}
        <div role="status">
          {view.screen === 'starting' && (
            <p className="text loading">
              <span className="spinner" aria-hidden="true" />
              開いています
            </p>
          )}
          {view.screen === 'unreachable' && <p className="text">{REASONS[view.reason]}</p>}
        </div>
        {view.screen === 'unreachable' && (
          <button
            type="button"
            className="button"
            aria-disabled={busy}
            onClick={() => {
              void identity.start();
            }}
          >
            もう一度試す
          </button>
        )}
      </main>
      <footer className="version">版 {__APP_VERSION__}</footer>
    </>
  );
}
