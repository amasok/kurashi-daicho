import { useState } from 'react';
import type { Identity, IdentityState } from '../contexts/identity/index.ts';
import { ProblemText } from '../contexts/identity/ui/parts.tsx';
import type { Library, LibraryState, ExportResult } from '../contexts/library/index.ts';
import type { Signals } from '../contexts/reminder/index.ts';
import { ExportFiles } from '../contexts/library/ui/export.tsx';

/** ログアウト。まだ送っていない変更があれば、どうするかを選んでもらう */
export function SignOut({
  identity,
  library,
  state,
  products,
  signals,
  undone,
  accountId,
  sendable,
}: {
  identity: Identity;
  library: Library;
  state: IdentityState;
  products: LibraryState;
  signals: Signals;
  /** まだ送っていない「やった」の数 */
  undone: number;
  accountId: string;
  /** つながっていて、送れる */
  sendable: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const [file, setFile] = useState<ExportResult | null>(null);
  /** 送ろうとしたが、残った */
  const [remained, setRemained] = useState(false);
  const busy = state.busy || sending;
  const unsent = products.unsent + undone;

  const revisions = library.openedRevisions();
  // 書き出した後に変わっていたら、もう一度決めてもらう
  const saved =
    undone === 0 &&
    file?.missing === 0 &&
    revisions.every((revision) => file.revisions.includes(revision));

  // いま見せている分だけを消す。ほかのタブで増えた分は残し、入口で伝える
  const signOut = () =>
    identity.signOut(() => {
      void library.discardLeft(accountId, revisions).catch(() => undefined);
    });
  const sendFirst = async () => {
    setSending(true);
    setRemained(false);
    // 待つ間に別の人が入っていたら、その人をログアウトさせない
    // 「やった」は、記録を送り終わってから送る
    const sent = (await library.flush()) && (await signals.flush());
    setSending(false);
    if (sent) await identity.signOut();
    else setRemained(true);
  };

  if (!asking || (unsent === 0 && !sending)) {
    return (
      <form
        className="stack push-down"
        onSubmit={(event) => {
          event.preventDefault();
          if (unsent > 0) setAsking(true);
          else void identity.signOut();
        }}
      >
        <ProblemText problem={state.problem} />
        <button type="submit" className="button" aria-disabled={state.busy}>
          ログアウト
        </button>
        <p className="aside centered">
          ログアウトすると、この端末の鍵と、製品と書類の控えを消します。
        </p>
      </form>
    );
  }
  return (
    <section className="stack push-down" aria-label="ログアウト">
      <p role="alert" className="note">
        <strong>まだ送っていない変更が {unsent} 件あります</strong>
        <br />
        このままログアウトすると、消えます。
      </p>
      {sendable && (
        <button
          type="button"
          className="button button-main"
          aria-busy={busy}
          aria-disabled={busy}
          onClick={() => {
            if (!busy) void sendFirst();
          }}
        >
          送ってからログアウト
        </button>
      )}
      <div role="status">
        {sending ? (
          <p className="aside centered">
            <span className="spinner" aria-hidden="true" />
            送っています
          </p>
        ) : (
          remained && (
            <p className="note">
              {unsent} 件は送れませんでした。
              {products.unsent > 0 && '「まだ送っていない変更」で確かめるか、書き出してください。'}
            </p>
          )
        )}
      </div>
      {/* 「やった」は、書き出せない */}
      {products.unsent > 0 && <ExportFiles make={library.exportOpened} onSaved={setFile} />}
      <ProblemText problem={state.problem} />
      <button
        type="button"
        className="button button-alarm"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) void signOut();
        }}
      >
        {saved ? '書き出したので、ログアウト' : '変更を捨ててログアウト'}
      </button>
      <button
        type="button"
        className="button button-text"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) setAsking(false);
        }}
      >
        やめる
      </button>
    </section>
  );
}
