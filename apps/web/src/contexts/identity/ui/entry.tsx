import { useId, useState } from 'react';
import type { Identity, IdentityState, View } from '../application/identity.ts';
import { NOTICES } from './messages.ts';
import { Heading, MainButton, ProblemText } from './parts.tsx';
import { Icon, Picture } from './pictures.tsx';

type ViewOf<Screen extends View['screen']> = Extract<View, { screen: Screen }>;

export interface ScreenProps<Screen extends View['screen']> {
  identity: Identity;
  view: ViewOf<Screen>;
  state: Pick<IdentityState, 'busy' | 'problem'>;
}

/** 入口。登録もログインも、メールアドレスから始める */
export function EntryScreen({ identity, view, state }: ScreenProps<'entry'>) {
  const id = useId();
  const [email, setEmail] = useState('');
  return (
    <>
      <div className="band">
        <div className="column">
          <span className="brand">トリセツ</span>
          <div className="band-pictures">
            <Picture name="riceCooker" width={104} />
            <Picture name="washer" width={124} />
            <Picture name="humidifier" width={92} />
          </div>
        </div>
      </div>
      <main className="column screen">
        <Heading>
          家のものの説明書を
          <br />
          ひとつにまとめる
        </Heading>
        <div role="status">{view.notice && <p className="note">{NOTICES[view.notice]}</p>}</div>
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
          <ProblemText id={`${id}-problem`} problem={state.problem} />
          <MainButton busy={state.busy}>
            <Icon name="mail" />
            ログイン用のコードを送る
          </MainButton>
        </form>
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
          初めての方も、同じ画面から登録できます。製品名や説明書の中身は、運営者にも読めない形で保存します。
        </p>
      </main>
    </>
  );
}
