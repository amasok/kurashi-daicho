import { type ReactNode, useId, useState } from 'react';
import type { ScreenProps } from './entry.tsx';
import { BackBar, CharacterField, Heading, MainButton, ProblemText } from './parts.tsx';
import { RecoveryKeyNote } from './recovery-key.tsx';

const TITLE = '復旧キーを作り直す';

/** 作り直した復旧キーを控えてもらう */
export function NewRecoveryKeyScreen({ identity, view, state }: ScreenProps<'new-recovery-key'>) {
  return (
    <>
      <BackBar title={TITLE} onBack={() => void identity.keys.leave()} />
      <main className="column screen">
        <Heading>
          新しい復旧キーを
          <br />
          控えてください
        </Heading>
        <p className="text">
          次の画面で確かめると、こちらに替わります。いま使っている復旧キーは、それまで捨てないでください。
        </p>
        <RecoveryKeyNote text={view.text} />
        <form
          className="stack push-down"
          onSubmit={(event) => {
            event.preventDefault();
            void identity.keys.recoveryKeySaved();
          }}
        >
          <p className="aside">パスワード管理アプリに入れるか、紙に書いて保管してください。</p>
          <ProblemText problem={state.problem} />
          <MainButton busy={state.busy}>控えました</MainButton>
        </form>
      </main>
    </>
  );
}

/** 控えたことを確かめて、替える */
export function NewRecoveryKeyCheckScreen({
  identity,
  state,
}: ScreenProps<'new-recovery-key-check'>) {
  const id = useId();
  const [ending, setEnding] = useState('');
  return (
    <>
      <BackBar title={TITLE} onBack={() => void identity.keys.leave()} />
      <main className="column screen">
        <Heading>
          最後の 4 文字を
          <br />
          入れてください
        </Heading>
        <p className="text">控えた新しい復旧キーを見ながら入れてください。</p>
        <form
          className="stack grow"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void identity.keys.replaceRecoveryKey(ending);
          }}
        >
          <CharacterField
            label="新しい復旧キーの最後の 4 文字"
            length={4}
            value={ending}
            onChange={setEnding}
            problemId={`${id}-problem`}
            invalid={state.problem === 'ending-mismatch'}
            input={{ autoComplete: 'off', autoCapitalize: 'characters' }}
          />
          <button
            type="button"
            className="button button-text"
            onClick={() => {
              void identity.keys.showRecoveryKey();
            }}
          >
            新しい復旧キーをもう一度見る
          </button>
          <div className="stack push-down">
            <p className="aside">まだ替わっていません。いま控えたものは、替わるまで使えません。</p>
            <ProblemText id={`${id}-problem`} problem={state.problem} />
            <MainButton busy={state.busy}>この復旧キーに替える</MainButton>
          </div>
        </form>
      </main>
    </>
  );
}

export function RecoveryKeyReplacedScreen({
  identity,
  state,
  children,
}: ScreenProps<'recovery-key-replaced'> & { children: ReactNode }) {
  return (
    <main className="column screen">
      <Heading>
        復旧キーを
        <br />
        作り直しました
      </Heading>
      <p className="text">これからは、いま控えた新しい復旧キーで中身を開けます。</p>
      <p className="note">前の復旧キーは、もう使えません。間違えないように、捨ててください。</p>
      {children}
      <BackToSettings identity={identity} busy={state.busy} />
    </main>
  );
}

/** 送ったが、替わったかどうかが分からない */
export function RecoveryKeyUnknownScreen({ identity, state }: ScreenProps<'recovery-key-unknown'>) {
  return (
    <main className="column screen">
      <Heading>
        作り直せたか
        <br />
        確かめられません
      </Heading>
      <p className="note">
        <strong>新しい復旧キーも、前の復旧キーも、捨てないでください。</strong>
        使えるのは、どちらか 1 つだけです。
      </p>
      <p className="text">
        送った後に、返事が届きませんでした。電波を確かめて、もう一度確かめてください。替わっていなければ、同じ復旧キーをもう一度送ります。
      </p>
      <form
        className="stack push-down"
        onSubmit={(event) => {
          event.preventDefault();
          void identity.keys.retryRecoveryKey();
        }}
      >
        <ProblemText problem={state.problem} />
        <MainButton busy={state.busy}>もう一度確かめる</MainButton>
        <button
          type="button"
          className="button button-text"
          aria-disabled={state.busy}
          onClick={() => {
            void identity.keys.leave();
          }}
        >
          両方を残して、設定に戻る
        </button>
      </form>
    </main>
  );
}

/** 新しく控えてもらった復旧キーは、使えない */
export function NewRecoveryKeyVoidScreen({
  identity,
  view,
  state,
}: ScreenProps<'new-recovery-key-void'>) {
  return (
    <main className="column screen">
      <Heading>
        いま控えた復旧キーは
        <br />
        使えません
      </Heading>
      {view.reason === 'not-replaced' ? (
        <>
          <p className="text">
            途中でログインが切れたので、作り直せませんでした。ほかの端末で作り直していなければ、前の復旧キーがそのまま使えます。
          </p>
          <p className="note">捨てるのは、いま控えたものだけにしてください。</p>
        </>
      ) : (
        <>
          <p className="text">
            ほかの端末かタブで、先に復旧キーが作り直されていました。使えるのは、そのとき控えたものだけです。
          </p>
          <p className="note">
            そちらを控えていなければ、設定に戻って、もう一度作り直してください。
          </p>
        </>
      )}
      <BackToSettings identity={identity} busy={state.busy} />
    </main>
  );
}

function BackToSettings({
  identity,
  busy,
}: {
  identity: ScreenProps<'recovery-key-replaced'>['identity'];
  busy: boolean;
}) {
  return (
    <form
      className="stack push-down"
      onSubmit={(event) => {
        event.preventDefault();
        void identity.keys.leave();
      }}
    >
      <MainButton busy={busy}>わかりました</MainButton>
    </form>
  );
}
