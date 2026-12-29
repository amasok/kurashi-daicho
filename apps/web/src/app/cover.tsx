import { useEffect, useState } from 'react';
import type { Identity, View } from '../contexts/identity/index.ts';

type CoverView = Extract<View, { screen: 'starting' | 'closed' | 'unreachable' }>;

const REASONS = {
  offline: 'オフラインです。この端末には鍵がないので、つながると始められます。',
  trouble: 'いまはつながりません。少し待って、もう一度試してください。',
  storage: 'この端末に置いた鍵を読めません。もう一度試してください。',
  outdated: 'この画面が古いので、端末のデータを読めません。アプリを閉じて、開き直してください。',
} as const;

/** 待つ長さ。通信は 15 秒で切れるが、ほかのタブの順番と、端末の DB の答えには、時間切れがない */
const PATIENCE = 10_000;

/** 待つ間に時間がたったら true。待っているものは、やめさせない */
function useLate(waiting: boolean): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(setLate, PATIENCE, true);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [waiting]);
  return late;
}

/** なぜ進まないかは、画面からは分からないので、することだけを伝える */
function LateNote({ invited, drafting }: { invited: boolean; drafting: boolean }) {
  return (
    <>
      <p className="text">
        時間がかかっています。このまま待つか、もう一度試してください。それでも進まないときは、ブラウザやほかのアプリも含めて、すべてのアプリを閉じてから、開き直してください。だめなら、端末の電源を入れ直してください。
      </p>
      <p className="note">
        アプリやブラウザのデータは消さないでください。この端末にしかない鍵や変更が、なくなることがあります。
      </p>
      {invited && (
        <p className="note">もう一度試した後は、招待のリンクを、もう一度開いてください。</p>
      )}
      {drafting && (
        <p className="note">
          もう一度試した後に、新しい復旧キーが出たら、控え直してください。前に控えたものは使えません。
        </p>
      )}
    </>
  );
}

/**
 * 読み直す。この画面が順番や DB をつかんだままなら、それも放す。ほかのタブの順番は奪わない
 * (docs/stage-2.md の「待ち続けないように」)
 */
const reload = () => {
  window.location.reload();
};

/** 次の画面を出す前の、端末に残った変更の確かめ。ふつうはすぐ済むので、長引いたときだけ出す */
export function LateCheck({ invited, drafting }: { invited: boolean; drafting: boolean }) {
  const late = useLate(true);
  return (
    <main className="cover">
      <div role="status">{late && <LateNote invited={invited} drafting={drafting} />}</div>
      {late && (
        <button type="button" className="button" onClick={reload}>
          もう一度試す
        </button>
      )}
    </main>
  );
}

/** 中身を出せないときの表紙 */
export function Cover({
  identity,
  view,
  busy,
  invited,
  drafting,
}: {
  identity: Identity;
  view: CoverView;
  busy: boolean;
  /** 招待のリンクから開いた。読み直すと、リンクの中身は残らない */
  invited: boolean;
  /** 控えてもらった復旧キーが、まだメモリにしかない */
  drafting: boolean;
}) {
  const late = useLate(view.screen === 'starting' || busy);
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
          {late && <LateNote invited={invited} drafting={drafting} />}
        </div>
        {(view.screen === 'unreachable' || late) && (
          <button
            type="button"
            className="button"
            aria-disabled={busy && !late}
            onClick={() => {
              if (late) reload();
              else void identity.start();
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
