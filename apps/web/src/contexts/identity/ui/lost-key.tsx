import type { ReactNode } from 'react';
import type { ResetStatus } from '../application/ports.ts';
import type { ScreenProps } from './entry.tsx';
import { dateOf, dateTimeOf } from './messages.ts';
import { BackBar, Heading, ProblemText } from './parts.tsx';
import { Icon } from './pictures.tsx';

const PLACES = [
  '前に使っていた端末で、まだ開ける',
  'パスワード管理アプリに復旧キーがある',
  '別の端末にパスキーがある',
];

/** 鍵をすべてなくしたとき。作り直しを申し込み、7 日待ってから始める */
export function LostKeyScreen({ identity, view, state }: ScreenProps<'lost-key'>) {
  const { heading, body, action } = describe(view.reset, {
    request: () => void identity.reset.request(),
    begin: () => void identity.reset.begin(),
    // ログアウトして、入口に戻る
    signIn: () => void identity.leaveUnlock(),
  });
  return (
    <>
      <BackBar title="鍵をなくしたとき" onBack={() => void identity.reset.leave()} />
      <main className="column screen lost-key">
        {/* 申し込むと中身だけが替わる。見出しを作り直して、読み上げで分かるようにする */}
        <Heading key={view.reset.phase}>{heading}</Heading>
        {body}
        <div className="stack push-down">
          <ProblemText problem={state.problem} />
          {action && (
            <button
              type="button"
              className={action.main ? 'button button-main' : 'button'}
              aria-disabled={state.busy}
              onClick={action.run}
            >
              {action.label}
            </button>
          )}
        </div>
      </main>
    </>
  );
}

interface Description {
  heading: ReactNode;
  body: ReactNode;
  action?: { label: string; run: () => void; main?: boolean };
}

function describe(
  reset: ResetStatus,
  actions: Record<'request' | 'begin' | 'signIn', () => void>,
): Description {
  switch (reset.phase) {
    case 'available':
      return {
        heading: checkFirst,
        body: (
          <>
            <Places />
            <h2>どれもなければ、作り直します</h2>
            <p className="text">
              空の状態から始めます。前の中身は 30
              日後に消えますが、それまでに鍵が見つかれば戻せます。
            </p>
            <p className="note">
              申し込みから 7
              日たつと、作り直せます。その間に鍵を開けたら、申し込みは取り消します。メールでもお知らせします。
            </p>
          </>
        ),
        action: { label: '作り直しを申し込む', run: actions.request },
      };
    case 'email-code-required':
      return {
        heading: checkFirst,
        body: (
          <>
            <Places />
            <h2>どれもなければ、作り直します</h2>
            <p className="text">
              作り直しは、メールのコードでログインすると申し込めます。いまは、パスキーでログインしています。
            </p>
          </>
        ),
        action: { label: 'メールのコードでログインする', run: actions.signIn },
      };
    case 'requested':
      return {
        heading: '申し込みました',
        body: (
          <>
            <p className="text">
              知らせのメールを送っています。届いてから 7 日たつと、作り直せます。そこから 7
              日の間に、もう一度メールのコードでログインして、この画面を開いてください。
            </p>
            <Meanwhile />
          </>
        ),
      };
    case 'waiting':
      return {
        heading: '申し込みました',
        body: (
          <>
            <p className="text">
              <strong>{dateTimeOf(reset.confirmableAt)}</strong>から
              <strong>{dateTimeOf(reset.expiresAt)}</strong>
              までの間に、もう一度メールのコードでログインして、この画面を開いてください。空の状態から作り直せます。
            </p>
            <Meanwhile />
          </>
        ),
      };
    case 'confirmable':
      return {
        heading: '作り直せます',
        body: (
          <>
            <p className="text">
              新しい復旧キーを控えると、空の状態から始まります。控え終わるまでは、前のアカウントのまま変わりません。
            </p>
            <p className="text">
              前の中身は、作り直してから 30 日残します。それまでに鍵が見つかれば戻せます。
            </p>
            <p className="note">{dateTimeOf(reset.expiresAt)}までに始めてください。</p>
          </>
        ),
        action: { label: '作り直しを始める', run: actions.begin, main: true },
      };
    case 'cancelled':
      return {
        heading: '申し込みは取り消されました',
        body: (
          <>
            <p className="text">
              {dateOf(reset.cancelledAt)}
              に、ログインが続いている端末が使われました。その端末で、まだ開けるかもしれません。
            </p>
            <Places />
            <p className="note">
              新しい申し込みは、{dateTimeOf(reset.blockedUntil)}から受け付けます。
            </p>
          </>
        ),
      };
    case 'not-applicable':
      return {
        heading: 'このアカウントは作り直せません',
        body: <p className="text">もう作り直して、切り離したアカウントです。</p>,
      };
  }
}

const checkFirst = (
  <>
    まず、鍵が残っていないか
    <br />
    確かめてください
  </>
);

function Places() {
  return (
    <ul className="checks">
      {PLACES.map((place) => (
        <li key={place}>
          <Icon name="check" />
          {place}
        </li>
      ))}
    </ul>
  );
}

function Meanwhile() {
  return (
    <p className="note">
      その間に鍵が見つかったら、いつもどおりに開いてください。申し込みは取り消し、中身もそのまま使えます。ログインが続いている端末でアプリを開いたときも、申し込みを取り消します。
    </p>
  );
}
