import { useState } from 'react';
import type { Identity, IdentityState } from '../contexts/identity/index.ts';
import { ProblemText } from '../contexts/identity/ui/parts.tsx';
import type { Library, LibraryState } from '../contexts/library/index.ts';
import { ExportUnsent } from '../contexts/library/ui/export.tsx';

/** ログアウト。まだ送っていない変更があれば、どうするかを選んでもらう */
export function SignOut({
  identity,
  library,
  state,
  products: { unsent },
  accountId,
  sendable,
}: {
  identity: Identity;
  library: Library;
  state: IdentityState;
  products: LibraryState;
  accountId: string;
  /** つながっていて、送れる */
  sendable: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);
  const [saved, setSaved] = useState(false);
  /** 送ろうとしたが、残った */
  const [remained, setRemained] = useState(false);
  const busy = state.busy || sending;

  const signOut = async () => {
    // いま見せている分だけを消す。この後に増えた分は、入口で伝える
    const revisions = await library.unsent().then(
      (groups) => groups.find((group) => group.accountId === accountId)?.revisions ?? [],
      () => [],
    );
    await identity.signOut(() => {
      if (asking) void library.discardLeft(accountId, revisions).catch(() => undefined);
    });
  };
  const sendFirst = async () => {
    setSending(true);
    setRemained(false);
    await library.flush();
    setSending(false);
    if (library.state().unsent === 0) await identity.signOut();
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
        <p className="aside centered">ログアウトすると、この端末の鍵と製品の控えを消します。</p>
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
          <p className="aside centered">送っています</p>
        ) : (
          remained && (
            <p className="note">
              {unsent}{' '}
              件は送れませんでした。「まだ送っていない変更」で確かめるか、書き出してください。
            </p>
          )
        )}
      </div>
      <ExportUnsent
        make={library.exportOpened}
        onSaved={() => {
          setSaved(true);
        }}
      />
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
