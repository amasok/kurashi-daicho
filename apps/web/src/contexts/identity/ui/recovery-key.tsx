import { useId, useState } from 'react';
import type { Identity } from '../application/identity.ts';
import type { ScreenProps } from './entry.tsx';
import {
  BackBar,
  CharacterField,
  Heading,
  MainButton,
  ProblemText,
  RememberChoice,
  Steps,
} from './parts.tsx';

const FILE_NAME = 'torisetsu-recovery-key.txt';

const stepsOf = ({ supportsPasskeys }: Identity) => (supportsPasskeys ? 3 : 2);

/** 復旧キーを控えてもらう */
export function RecoveryKeyScreen({ identity, view, state }: ScreenProps<'recovery-key'>) {
  return (
    <>
      {view.purpose === 'reset' && <ResetBar identity={identity} />}
      <Steps current={1} total={stepsOf(identity)} />
      <main className="column screen">
        <Heading>
          {view.purpose === 'reset' && '新しい'}復旧キーを
          <br />
          控えてください
        </Heading>
        <p className="text">
          説明書や保証書を開くための鍵です。運営者も知らないので、なくすと中身を取り戻せません。
        </p>
        <RecoveryKeyNote text={view.text} />
        <form
          className="stack push-down"
          onSubmit={(event) => {
            event.preventDefault();
            void identity.recoveryKeySaved();
          }}
        >
          <p className="aside">
            パスワード管理アプリに入れるか、紙に書いて保管してください。メールのログインと復旧キーの両方がそろうと、中身を開けます。
          </p>
          <ProblemText problem={state.problem} />
          <MainButton busy={state.busy}>控えました</MainButton>
        </form>
      </main>
    </>
  );
}

/** 復旧キーと、控えるためのボタン */
export function RecoveryKeyNote({ text }: { text: string }) {
  const [message, setMessage] = useState('');
  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setMessage('コピーしました');
      },
      () => {
        setMessage('コピーできませんでした。紙に書くか、ファイルに保存してください');
      },
    );
  };
  return (
    <>
      <p className="recovery-key" translate="no">
        {text.split('-').map((group, index) => (
          <span key={index}>{group} </span>
        ))}
      </p>
      <div className="button-pair">
        <button type="button" className="button" onClick={copy}>
          コピー
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            saveFile(text);
            setMessage('ファイルに保存しました');
          }}
        >
          ファイルに保存
        </button>
      </div>
      <p className="aside">
        コピーして貼った後は、別のものをコピーして、復旧キーをクリップボードから消してください。
      </p>
      <p role="status" className="status-line">
        {message}
      </p>
    </>
  );
}

function ResetBar({ identity }: { identity: Identity }) {
  return <BackBar title="作り直す" onBack={() => void identity.reset.leave()} />;
}

/** 控えたことを確かめて、登録する */
export function RecoveryKeyCheckScreen({
  identity,
  view,
  state,
}: ScreenProps<'recovery-key-check'>) {
  const id = useId();
  const [ending, setEnding] = useState('');
  const [remember, setRemember] = useState(true);
  return (
    <>
      {view.purpose === 'reset' && <ResetBar identity={identity} />}
      <Steps current={2} total={stepsOf(identity)} />
      <main className="column screen">
        <Heading>
          最後の 4 文字を
          <br />
          入れてください
        </Heading>
        <p className="text">控えた復旧キーを見ながら入れてください。</p>
        <form
          className="stack grow"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void identity.register(ending, remember);
          }}
        >
          <CharacterField
            label="復旧キーの最後の 4 文字"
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
              void identity.showRecoveryKey();
            }}
          >
            復旧キーをもう一度見る
          </button>
          <RememberChoice checked={remember} onChange={setRemember}>
            鍵を閉じずに置いておきます。共用の端末では外してください。
          </RememberChoice>
          <div className="stack push-down">
            {view.replacesOther && <ReplacesOther />}
            <ProblemText id={`${id}-problem`} problem={state.problem} />
            <MainButton busy={state.busy}>
              {view.purpose === 'reset' ? 'この復旧キーで作り直す' : '登録する'}
            </MainButton>
          </div>
        </form>
      </main>
    </>
  );
}

/** 登録を送ったが、結果が分からない */
export function RegistrationUnknownScreen({
  identity,
  view,
  state,
}: ScreenProps<'registration-unknown'>) {
  const name = view.purpose === 'reset' ? '作り直し' : '登録';
  return (
    <main className="column screen">
      <Heading>
        {view.purpose === 'reset' ? '作り直せたか' : '登録できたか'}
        <br />
        確かめられません
      </Heading>
      <p className="note">
        <strong>復旧キーを捨てないでください。</strong>
        {name}が済んでいれば、控えた復旧キーがそのまま使えます。
      </p>
      <p className="text">
        送った後に、返事が届きませんでした。電波を確かめて、もう一度送ってください。何度送っても、できるアカウントは
        1 つだけです。
      </p>
      <form
        className="stack push-down"
        onSubmit={(event) => {
          event.preventDefault();
          void identity.retryRegistration();
        }}
      >
        <ProblemText problem={state.problem} />
        <MainButton busy={state.busy}>もう一度送る</MainButton>
      </form>
    </main>
  );
}

const VOID = {
  'registered-elsewhere': {
    text: 'このメールアドレスは、ほかの端末かタブで登録が済んでいました。中身を開けるのは、そのとき控えた復旧キーだけです。',
    note: 'いま控えたほうは捨て、登録したときのものを残してください。',
  },
  'reset-elsewhere': {
    text: 'ほかの端末かタブで、先に作り直したか、前のアカウントに戻していました。いま控えた復旧キーでは、どのアカウントも開けません。',
    note: 'いま控えたほうだけを捨ててください。ほかの復旧キーは残してください。',
  },
  'reset-refused': {
    text: '作り直しの期限が過ぎたか、ログインが続いている端末が使われて申し込みが取り消されていました。アカウントは、前のまま変わっていません。',
    note: 'いま控えたほうだけを捨ててください。前の復旧キーがあれば、そのまま使えます。',
  },
} as const;

/** 控えてもらった復旧キーが、使えなくなった */
export function RecoveryKeyVoidScreen({ identity, view, state }: ScreenProps<'recovery-key-void'>) {
  const { text, note } = VOID[view.reason];
  return (
    <main className="column screen">
      <Heading>
        いま控えた復旧キーは
        <br />
        使えません
      </Heading>
      <p className="text">{text}</p>
      <p className="note">{note}</p>
      <form
        className="stack push-down"
        onSubmit={(event) => {
          event.preventDefault();
          void identity.start();
        }}
      >
        <MainButton busy={state.busy}>わかりました</MainButton>
      </form>
    </main>
  );
}

export function ReplacesOther() {
  return (
    <p className="note">
      この端末には、別のアカウントの鍵が残っています。進むと、その鍵と製品の控えを、この端末から消します。
    </p>
  );
}

function saveFile(text: string): void {
  const lines = [
    `${import.meta.env.APP_NAME}の復旧キー`,
    // 作り直したときに、前のものと見分ける
    `控えた日時: ${new Date().toLocaleString('ja-JP')}`,
    '',
    text,
    '',
    'メールのログインとこの復旧キーの両方がそろうと、中身を開けます。',
    '人に見られない場所に置いてください。',
    '',
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = FILE_NAME;
  link.click();
  // すぐに消すと、保存が始まらないブラウザがある
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}
