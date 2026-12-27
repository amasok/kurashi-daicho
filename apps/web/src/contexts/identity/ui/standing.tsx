import type { ReactNode } from 'react';
import type { AccountStanding } from '../application/ports.ts';
import { dateOf } from './messages.ts';

/** どの画面でも上に出す、切り離しと作り直しの知らせ。なければ null */
export function standingMessage({ detached, reset }: AccountStanding): ReactNode {
  // 退会したアカウントは、開けないので出ない
  if (detached) {
    return (
      <>
        <strong>このアカウントは切り離されています</strong>
        {dateOf(detached.deletedAt)}に消えます
        {detached.reason === 'reset' && '。鍵を開けば、元に戻せます'}
      </>
    );
  }
  switch (reset?.state) {
    case 'requested':
      return (
        <>
          <strong>作り直しが申し込まれています</strong>
          ログインして鍵を開くと、取り消します
        </>
      );
    case 'cancelled':
      return (
        <>
          <strong>作り直しの申し込みを取り消しました</strong>
          {dateOf(reset.cancelledAt)}に、ログインが続いている端末が使われたためです
        </>
      );
    case undefined:
      return null;
  }
}

/** 設定の「ログインと鍵」に出す、くわしい説明と、付け戻しの入口 */
export function StandingSection({
  standing: { detached, previousDeletedAt, reset },
  disabled,
  onRestore,
}: {
  standing: AccountStanding;
  disabled: boolean;
  onRestore: () => void;
}) {
  return (
    <>
      {detached?.reason === 'reset' && (
        <section className="section">
          <h2>切り離されたアカウント</h2>
          <p className="text">
            このメールアドレスのアカウントは、新しく作り直されました。こちらは{' '}
            {dateOf(detached.deletedAt)}
            に消えます。それまでは、メールのコードでログインし直し、復旧キーかパスキーで鍵を開けば、元に戻せます。
          </p>
          <button
            type="button"
            className="button button-main"
            aria-disabled={disabled}
            onClick={onRestore}
          >
            このアカウントに戻す
          </button>
          <p className="aside">
            作り直したほうを使うときは、ログアウトしてから、もう一度ログインしてください。
          </p>
        </section>
      )}
      {detached?.reason === 'restore' && (
        <section className="section">
          <h2>切り離されたアカウント</h2>
          <p className="text">
            メールアドレスを、作り直す前のアカウントに戻しました。こちらは見ることだけができ、
            {dateOf(detached.deletedAt)}に消えます。
          </p>
        </section>
      )}
      {previousDeletedAt !== null && (
        <section className="section">
          <h2>作り直す前のアカウント</h2>
          <p className="text">
            {dateOf(previousDeletedAt)}
            まで残っています。鍵が見つかったら、ログアウトしてからメールのコードでログインし、「作り直す前のアカウントを開く」を選んでください。
          </p>
        </section>
      )}
      {reset?.state === 'cancelled' && (
        <section className="section">
          <h2>作り直しの申し込み</h2>
          <p className="text">
            鍵をなくしたときの作り直しが申し込まれていたので、{dateOf(reset.cancelledAt)}
            に取り消しました。ログインが続いている端末が使われたためです。
          </p>
          <p className="note">
            申し込んだ覚えがなければ、だれかがあなたのメールを読んでいるかもしれません。メールのパスワードを確かめてください。
          </p>
        </section>
      )}
    </>
  );
}
