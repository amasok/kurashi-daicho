import { useCallback, useId, useState, useSyncExternalStore } from 'react';
import type { ScreenProps } from './entry.tsx';
import { BackBar, CharacterField, Heading, MainButton, ProblemText } from './parts.tsx';

const LENGTH = 6;

/** 全角や空白を含む文字から、6 桁の数字を取り出す */
const digitsOf = (text: string) =>
  text
    .normalize('NFKC')
    .replace(/[^0-9]/g, '')
    .slice(0, LENGTH);

/** メールで届いた 6 桁のコード */
export function CodeScreen({ identity, view, state }: ScreenProps<'code'>) {
  const id = useId();
  const [code, setCode] = useState('');
  const wait = useSecondsUntil(view.resendAt);
  return (
    <>
      <BackBar title="コードの入力" onBack={identity.leaveCode} />
      <main className="column screen">
        <Heading>
          メールのコードを
          <br />
          入れてください
        </Heading>
        <p className="text">
          <strong className="email">{view.email}</strong> に 6 桁のコードを送りました。10
          分以内に入れてください。
        </p>
        <div role="status">
          {view.resent > 0 && (
            <p key={view.resent} className="note">
              送り直しました。前のコードは使えません。新しいメールのコードを入れてください。
            </p>
          )}
        </div>
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void identity.verifyCode(digitsOf(code));
          }}
        >
          <CharacterField
            label="6 桁のコード"
            length={LENGTH}
            value={code}
            clean={digitsOf}
            onChange={(value) => {
              setCode(value);
            }}
            problemId={`${id}-problem`}
            invalid={state.problem === 'code-rejected' || state.problem === 'invalid-code'}
            input={{ name: 'code', autoComplete: 'one-time-code', inputMode: 'numeric' }}
          />
          <ProblemText id={`${id}-problem`} problem={state.problem} />
          <MainButton busy={state.busy}>ログイン</MainButton>
        </form>
        <button
          type="button"
          className="button button-text"
          aria-disabled={state.busy || wait > 0}
          onClick={() => {
            if (wait > 0) return;
            setCode('');
            void identity.resendCode();
          }}
        >
          コードを送り直す{wait > 0 && ` (あと ${String(wait)} 秒)`}
        </button>
        <div className="note push-down">
          <p>届かないときは、迷惑メールと、アドレスの打ち間違いを確かめてください。</p>
          <p>
            何度も続けて申し込むと、しばらくメールを送れなくなります。10
            分ほど待ってから、送り直してください。
          </p>
        </div>
      </main>
    </>
  );
}

function useSecondsUntil(time: number): number {
  const subscribe = useCallback((onChange: () => void) => {
    const timer = setInterval(onChange, 500);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return useSyncExternalStore(subscribe, () => Math.max(0, Math.ceil((time - Date.now()) / 1000)));
}
