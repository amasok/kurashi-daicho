import { useId, useState } from 'react';
import type { ScreenProps } from './entry.tsx';
import { BackBar, Heading, MainButton, ProblemText, RememberChoice } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { ReplacesOther } from './recovery-key.tsx';

/** 鍵がない端末で、中身を開く。開く手段はここに並べる */
export function UnlockScreen({ identity, view, state }: ScreenProps<'unlock'>) {
  const [method, setMethod] = useState<'recovery-key' | null>(null);
  const [remember, setRemember] = useState(true);

  if (method === 'recovery-key') {
    return (
      <RecoveryKeyForm
        state={state}
        onBack={() => {
          setMethod(null);
        }}
        onSubmit={(text) => {
          void identity.unlockWithRecoveryKey(text, remember);
        }}
      />
    );
  }
  return (
    <main className="column screen">
      <div className="unlock-key">
        <Icon name="key" size={64} />
      </div>
      <Heading>
        この端末で
        <br />
        中身を開く
      </Heading>
      {view.deviceRemoved && (
        <p className="note">
          この端末は、ほかの端末から外されました。続けて使うには、もう一度鍵を開いてください。
        </p>
      )}
      <p className="text">
        {view.canRemember
          ? 'ログインできました。製品や説明書は暗号化しているので、初めての端末では鍵が要ります。'
          : 'この端末は覚えていないので、画面を開き直すと鍵が要ります。'}
      </p>
      <UnlockMethods
        canUsePasskey={view.canUsePasskey}
        busy={state.busy}
        onPasskey={() => {
          void identity.unlockWithPasskey(remember);
        }}
        onRecoveryKey={() => {
          setMethod('recovery-key');
        }}
      />
      {view.canRemember && (
        <RememberChoice checked={remember} onChange={setRemember}>
          次からは、メールのコードだけで開けます。共用の端末では外してください。
        </RememberChoice>
      )}
      {view.replacesOther && <ReplacesOther />}
      <div className="stack push-down">
        <ProblemText problem={state.problem} />
        <button
          type="button"
          className="button button-text"
          aria-disabled={state.busy}
          onClick={() => {
            void identity.leaveUnlock();
          }}
        >
          別のメールアドレスでログインする
        </button>
      </div>
    </main>
  );
}

/** 鍵を開く手段。パスキーがあれば、先に勧める */
export function UnlockMethods({
  canUsePasskey,
  busy,
  onPasskey,
  onRecoveryKey,
}: {
  canUsePasskey: boolean;
  busy: boolean;
  onPasskey: () => void;
  onRecoveryKey: () => void;
}) {
  return (
    <>
      {canUsePasskey && (
        <button
          type="button"
          className="button button-main"
          aria-disabled={busy}
          onClick={onPasskey}
        >
          <Icon name="key" />
          パスキーで開く
        </button>
      )}
      <button
        type="button"
        className={canUsePasskey ? 'button' : 'button button-main'}
        aria-disabled={busy}
        onClick={() => {
          if (!busy) onRecoveryKey();
        }}
      >
        復旧キーで開く
      </button>
    </>
  );
}

export function RecoveryKeyForm({
  state,
  onBack,
  onSubmit,
}: {
  state: ScreenProps<'unlock'>['state'];
  onBack: () => void;
  onSubmit: (text: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const invalid = state.problem === 'recovery-key-typo' || state.problem === 'recovery-key-wrong';
  return (
    <>
      <BackBar title="復旧キーで開く" onBack={onBack} />
      <main className="column screen">
        <Heading>
          復旧キーを
          <br />
          入れてください
        </Heading>
        <p className="text">区切りや大文字、小文字は気にしなくて大丈夫です。</p>
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(text);
          }}
        >
          <div className="field">
            <label htmlFor={id}>復旧キー</label>
            <textarea
              id={id}
              rows={3}
              // 端末にも、文字を外に送って確かめる機能にも、残させない
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              value={text}
              aria-invalid={invalid}
              aria-describedby={`${id}-problem`}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </div>
          <ProblemText id={`${id}-problem`} problem={state.problem} />
          <MainButton busy={state.busy}>開く</MainButton>
        </form>
      </main>
    </>
  );
}
