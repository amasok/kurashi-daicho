import { MAX_AGENT_NAME_LENGTH } from '@torisetsu/domain/agent';
import { type ReactNode, useId, useState } from 'react';
import type { Connection } from '../../identity/index.ts';
import type { Agents, AgentsState, Connecting } from '../application/agents.ts';
import { type AgentInput, parseAgentName } from '../application/sealed-token.ts';
import { BLOCKED } from './messages.ts';
import { BackBar, Heading, ProblemText } from './parts.tsx';

const TITLE = 'エージェントをつなぐ';

/** 名前と許可を選ぶ */
export function NewAgentScreen({
  agents,
  state,
  connection,
  busy,
  onBack,
  onSubmit,
}: {
  agents: Agents;
  state: AgentsState;
  connection: Connection;
  busy: boolean;
  onBack: () => void;
  /** 鍵を開いてもらって、文字列を作る */
  onSubmit: (input: AgentInput) => void;
}) {
  const id = useId();
  const [{ name, canAdd, canDelete }, setInput] = useState<AgentInput>(
    () => agents.draft() ?? { name: '', canAdd: true, canDelete: false },
  );
  const [invalid, setInvalid] = useState(false);
  const blocked = BLOCKED[connection];
  const change = (part: Partial<AgentInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  return (
    <>
      <BackBar title={<Heading>{TITLE}</Heading>} onBack={onBack} />
      <main className="column screen">
        <form
          className="stack grow"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const parsed = parseAgentName(name);
            setInvalid(parsed === null);
            if (parsed !== null && !busy && !blocked) onSubmit({ name: parsed, canAdd, canDelete });
          }}
        >
          <div className="field">
            <label htmlFor={`${id}-name`}>名前</label>
            <input
              id={`${id}-name`}
              value={name}
              maxLength={MAX_AGENT_NAME_LENGTH}
              autoComplete="off"
              aria-invalid={invalid}
              aria-describedby={`${id}-problem`}
              onChange={({ target }) => {
                change({ name: target.value });
              }}
            />
          </div>
          <div id={`${id}-problem`} role="alert">
            {invalid && (
              <p className="problem">
                「AI のアプリ」のように、どのエージェントかが分かる名前を入れてください。
              </p>
            )}
          </div>
          <fieldset className="permissions">
            <legend>できること</legend>
            <Permission label="閲覧" checked>
              製品と期限を調べます。必ず付きます。
            </Permission>
            <Permission
              label="追加"
              checked={canAdd}
              onChange={(checked) => {
                change({ canAdd: checked });
              }}
            >
              製品と説明書を登録します。登録した内容の書き換えもできます。
            </Permission>
            <Permission
              label="削除"
              checked={canDelete}
              onChange={(checked) => {
                change({ canDelete: checked });
              }}
            >
              製品を消します。30
              日は戻せます。保証とリンクを消すことと、項目を空にすることもできます。これらは戻せません。
            </Permission>
          </fieldset>
          <div className="stack push-down">
            <p className="text">90 日で切れます。</p>
            {blocked && <p className="note">{blocked}</p>}
            <ProblemText problem={state.problem} />
            <button
              type="submit"
              className="button button-main"
              aria-disabled={busy || blocked !== null}
            >
              接続用の文字列を作る
            </button>
          </div>
        </form>
      </main>
    </>
  );
}

function Permission({
  label,
  checked,
  onChange,
  children,
}: {
  label: string;
  checked: boolean;
  /** なければ、変えられない */
  onChange?: (checked: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="choice">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={!onChange}
        aria-describedby={`${id}-note`}
        onChange={({ target }) => onChange?.(target.checked)}
      />
      <div>
        <label htmlFor={id}>{label}</label>
        <p id={`${id}-note`}>{children}</p>
      </div>
    </div>
  );
}

/** 文字列を作った後。結果が分かるまでは、文字列を見せない */
export function ConnectingScreen({
  agents,
  connecting,
  endpoint,
  onDone,
}: {
  agents: Agents;
  connecting: Connecting;
  /** エージェントに入れる接続先 */
  endpoint: string;
  onDone: () => void;
}) {
  if (connecting.step === 'made') {
    return <MadeScreen name={connecting.name} text={connecting.text} {...{ endpoint, onDone }} />;
  }
  if (connecting.step === 'sending') {
    return (
      <main className="column screen">
        <Heading>つないでいます</Heading>
        <p className="text">返事を待っています。この画面を閉じないでください。</p>
      </main>
    );
  }
  const { busy, problem } = connecting;
  return (
    <main className="column screen">
      <Heading>
        つなげたか
        <br />
        確かめられません
      </Heading>
      <p className="text">
        送った後に、返事が届きませんでした。この画面を閉じずに、もう一度確かめてください。つながっていれば、文字列を見せます。
      </p>
      <form
        className="stack push-down"
        onSubmit={(event) => {
          event.preventDefault();
          void agents.retry();
        }}
      >
        <ProblemText problem={problem} />
        <button type="submit" className="button button-main" aria-disabled={busy}>
          もう一度確かめる
        </button>
        <button
          type="button"
          className="button button-text"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onDone();
          }}
        >
          確かめずにやめる
        </button>
        <span role="status" className="visually-hidden">
          {busy && '処理しています'}
        </span>
      </form>
    </main>
  );
}

function MadeScreen({
  name,
  text,
  endpoint,
  onDone,
}: {
  name: string;
  text: string;
  endpoint: string;
  onDone: () => void;
}) {
  return (
    <main className="column screen">
      {/* 押し間違えると 2 度と出せないので、戻るボタンは置かない */}
      <p className="connect-title">{TITLE}</p>
      <Heading>
        {name} の設定に
        <br />
        貼り付けてください
      </Heading>
      <Copyable label="接続先" copy="接続先をコピー" text={endpoint} />
      <Copyable label="接続用の文字列" copy="文字列をコピー" text={text} rows={2} />
      <div className="caution">
        <p>
          <strong>この文字列は、今しか見られません。</strong>
          持っている人は、選んだ範囲の中身を読めます。人に送らないでください。
        </p>
        <p>
          会話の中に貼らず、設定の欄に入れてください。貼った後は、別のものをコピーして、文字列をクリップボードから消してください。
        </p>
      </div>
      <div className="stack push-down">
        <button type="button" className="button button-main" onClick={onDone}>
          貼り付けました
        </button>
      </div>
    </main>
  );
}

function Copyable({
  label,
  copy,
  text,
  rows = 1,
}: {
  label: string;
  copy: string;
  text: string;
  rows?: number;
}) {
  const id = useId();
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {/* 読み上げでも選べるように、入力欄に出す。ブラウザには残させない */}
      <textarea
        id={id}
        className="copyable"
        readOnly
        rows={rows}
        value={text}
        autoComplete="off"
        spellCheck={false}
        onFocus={({ target }) => {
          target.select();
        }}
      />
      <button
        type="button"
        className="button"
        onClick={() => {
          // 使えないブラウザでは navigator.clipboard がなく、その場で例外になる
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(text))
            .then(
              () => {
                setResult('copied');
              },
              () => {
                setResult('failed');
              },
            );
        }}
      >
        {copy}
      </button>
      <p role="status" className="aside">
        {result === 'copied' && 'コピーしました。'}
        {result === 'failed' && 'コピーできませんでした。上の欄を長く押して、コピーしてください。'}
      </p>
    </div>
  );
}
