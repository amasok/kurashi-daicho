import { useId, useState } from 'react';
import type { ScreenProps } from './entry.tsx';
import { dateOf } from './messages.ts';
import { BackBar, Heading, MainButton, ProblemText } from './parts.tsx';

/** 新しいメールアドレスを入れる */
export function NewEmailScreen({ identity, view, state }: ScreenProps<'new-email'>) {
  const id = useId();
  const [email, setEmail] = useState('');
  return (
    <>
      <BackBar title="メールアドレスを変える" onBack={() => void identity.keys.leave()} />
      <main className="column screen">
        <Heading>
          新しいアドレスを
          <br />
          入れてください
        </Heading>
        <p className="text">
          いまは <strong className="email">{view.from}</strong>{' '}
          です。新しいアドレスに届くコードを確かめ、鍵を開くと変わります。それまでは、いまのままです。
        </p>
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void identity.emailChange.requestCode(email);
          }}
        >
          <div className="field">
            <label htmlFor={id}>新しいメールアドレス</label>
            <input
              id={id}
              name="email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              aria-invalid={state.problem === 'invalid-email' || state.problem === 'same-email'}
              aria-describedby={`${id}-problem`}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
            />
          </div>
          <ProblemText id={`${id}-problem`} problem={state.problem} />
          <MainButton busy={state.busy}>確認コードを送る</MainButton>
        </form>
        <div className="note push-down">
          <p>
            コードが届くのは、このアプリで使えるように運営者が決めたアドレスだけです。届かないときは、運営者に確かめてください。
          </p>
          {view.previousDeletedAt !== null && (
            <p>
              作り直す前のアカウントは、いまのアドレスに残ります。{dateOf(view.previousDeletedAt)}
              までは、いまのアドレスでログインすると開けます。
            </p>
          )}
        </div>
      </main>
    </>
  );
}
