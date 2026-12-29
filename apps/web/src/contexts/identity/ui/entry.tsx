import { type ReactNode, useId, useState } from 'react';
import type { Identity } from '../application/identity.ts';
import type { IdentityState, View } from '../application/state.ts';
import { NOTICES } from './messages.ts';
import { Heading, MainButton, ProblemText, RememberChoice } from './parts.tsx';
import { Icon, Picture } from './pictures.tsx';

type ViewOf<Screen extends View['screen']> = Extract<View, { screen: Screen }>;

export interface ScreenProps<Screen extends View['screen']> {
  identity: Identity;
  view: ViewOf<Screen>;
  state: Pick<IdentityState, 'busy' | 'problem' | 'notice' | 'drafting'>;
}

/** 入口。登録はメールアドレスから、ログインはメールアドレスかパスキーで始める */
export function EntryScreen({
  identity,
  view,
  state,
  unsent,
  invite,
  trial,
}: ScreenProps<'entry'> & { unsent: number; invite: ReactNode; trial: ReactNode }) {
  const id = useId();
  const [email, setEmail] = useState('');
  const aboutPasskey = state.problem?.startsWith('passkey-') ?? false;
  return (
    <>
      <div className="band">
        <div className="column">
          <span className="brand">{import.meta.env.APP_NAME}</span>
          <div className="band-pictures">
            <Picture name="riceCooker" width={104} />
            <Picture name="washer" width={124} />
            <Picture name="humidifier" width={92} />
          </div>
        </div>
      </div>
      {invite}
      <main className="column screen">
        <Heading>
          家のものの説明書を
          <br />
          ひとつにまとめる
        </Heading>
        <div role="status">{view.notice && <p className="note">{NOTICES[view.notice]}</p>}</div>
        <div role="status">
          {unsent > 0 && (
            <p className="note">
              この端末に、まだ送っていない変更が {unsent}{' '}
              件あります。同じアカウントでログインして鍵を開くと、続きから送ります。
            </p>
          )}
        </div>
        {trial}
        <form
          className="stack"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void identity.requestCode(email);
          }}
        >
          <div className="field">
            <label htmlFor={id}>メールアドレス</label>
            <input
              id={id}
              name="email"
              type="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              aria-invalid={state.problem === 'invalid-email'}
              aria-describedby={`${id}-problem`}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
            />
          </div>
          <ProblemText id={`${id}-problem`} problem={aboutPasskey ? null : state.problem} />
          <MainButton busy={state.busy}>
            <Icon name="mail" />
            ログイン用のコードを送る
          </MainButton>
        </form>
        {identity.supportsPasskeys && !state.drafting && (
          <PasskeyLogin
            identity={identity}
            busy={state.busy}
            problem={aboutPasskey ? state.problem : null}
          />
        )}
        {view.canReturn && (
          <button
            type="button"
            className="button button-text"
            onClick={() => {
              void identity.start();
            }}
          >
            ログインせずに見る
          </button>
        )}
        <p className="aside push-down">
          使えるようになった方は、初めてでも、この画面から登録できます。製品名や説明書の中身は、運営者にも読めない形で保存します。
        </p>
      </main>
    </>
  );
}

function PasskeyLogin({
  identity,
  busy,
  problem,
}: { identity: Identity } & Pick<IdentityState, 'busy' | 'problem'>) {
  const [remember, setRemember] = useState(true);
  return (
    <>
      <p className="divider">または</p>
      <button
        type="button"
        className="button"
        aria-disabled={busy}
        onClick={() => {
          void identity.logInWithPasskey(remember);
        }}
      >
        <Icon name="key" />
        パスキーでログイン
      </button>
      <ProblemText problem={problem} />
      <RememberChoice checked={remember} onChange={setRemember}>
        パスキーで開いた鍵を、置いておきます。共用の端末では外してください。
      </RememberChoice>
    </>
  );
}
