import { useState } from 'react';
import type { ScreenProps } from './entry.tsx';
import { BackBar, Heading, MainButton, ProblemText, Steps } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { RecoveryKeyForm, UnlockMethods } from './unlock.tsx';

/** 設定画面からパスキーを足す前に、鍵を開く */
export function PasskeyUnlockScreen({ identity, view, state }: ScreenProps<'passkey-unlock'>) {
  const [method, setMethod] = useState<'recovery-key' | null>(null);
  if (method === 'recovery-key') {
    return (
      <RecoveryKeyForm
        state={state}
        onBack={() => {
          setMethod(null);
        }}
        onSubmit={(recoveryKey) => {
          void identity.openForPasskeySetup({ recoveryKey });
        }}
      />
    );
  }
  return (
    <>
      <BackBar
        title="パスキーを足す"
        onBack={() => {
          void identity.leavePasskeySetup();
        }}
      />
      <main className="column screen">
        <Heading>
          先に、鍵を
          <br />
          開いてください
        </Heading>
        <p className="text">
          新しいパスキーでも中身を開けるようにするには、おおもとの鍵が要ります。この鍵は端末に置いていないので、足すときだけ開きます。
        </p>
        <UnlockMethods
          canUsePasskey={view.canUsePasskey}
          busy={state.busy}
          onPasskey={() => {
            void identity.openForPasskeySetup('passkey');
          }}
          onRecoveryKey={() => {
            setMethod('recovery-key');
          }}
        />
        <ProblemText problem={state.problem} />
      </main>
    </>
  );
}

/** パスキーを作る。登録の直後に勧めるときと、設定画面から足すときに使う */
export function PasskeySetupScreen({ identity, view, state }: ScreenProps<'passkey-setup'>) {
  const leave = () => {
    void identity.leavePasskeySetup();
  };
  const registering = view.from === 'registration';
  return (
    <>
      {registering ? (
        <Steps current={3} total={3} />
      ) : (
        <BackBar title="パスキーを足す" onBack={leave} />
      )}
      <main className="column screen">
        <Heading>
          次から、指紋や顔で
          <br />
          入れるようにする
        </Heading>
        <div className="passkey-picture">
          <Icon name="key" size={120} />
        </div>
        {view.started ? (
          <p className="note">
            パスキーはできました。鍵も開けるようにするため、もう一度だけ、そのパスキーで確かめてください。
          </p>
        ) : (
          <p className="text">
            パスキーを作ると、新しい端末でもメールのコードと復旧キーを入れずに開けます。
          </p>
        )}
        {!view.remembered && (
          <p className="note">
            共用の端末には作らず、自分のスマートフォンやセキュリティキーを選んでください。
          </p>
        )}
        <form
          className="stack push-down"
          onSubmit={(event) => {
            event.preventDefault();
            void identity.createPasskey();
          }}
        >
          <p className="aside">
            パスキーの種類によっては、ログインだけに使えます。そのときは、作った後に伝えます。
          </p>
          <ProblemText problem={state.problem} />
          <MainButton busy={state.busy}>
            {view.started ? 'もう一度確かめる' : 'パスキーを作る'}
          </MainButton>
          {registering && (
            <button
              type="button"
              className="button button-text"
              aria-disabled={state.busy}
              onClick={leave}
            >
              あとで作る
            </button>
          )}
        </form>
      </main>
    </>
  );
}

/** 作ったパスキーでは、鍵を開けない */
export function PasskeyLoginOnlyScreen({ identity, state }: ScreenProps<'passkey-login-only'>) {
  return (
    <main className="column screen">
      <div className="unlock-key">
        <Icon name="key" size={64} />
      </div>
      <Heading>
        このパスキーは
        <br />
        ログインだけに使えます
      </Heading>
      <p className="text">
        パスキーは追加できました。ただ、この種類のパスキーでは、暗号化した中身の鍵までは開けません。
      </p>
      <p className="note">
        <strong>新しい端末では、復旧キーも要ります。</strong>
        控えた復旧キーを捨てないでください。
      </p>
      <form
        className="stack push-down"
        onSubmit={(event) => {
          event.preventDefault();
          void identity.leavePasskeySetup();
        }}
      >
        <MainButton busy={state.busy}>わかりました</MainButton>
      </form>
    </main>
  );
}
