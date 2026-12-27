import { parseHouseholdName } from '@torisetsu/domain/household';
import { useEffect, useId, useState } from 'react';
import type { Household, HouseholdState, Joining } from '../application/state.ts';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { ScreenProps } from './household-screens.tsx';
import { dateText, JOIN_PROBLEMS, UNKNOWN_NAME } from './messages.ts';
import { BackBar, Heading, NameField, ProblemText } from './parts.tsx';

/** 同じリンクでは、何度開いても変わらない理由。ほかは、つながり直すなどすれば開ける */
const UNUSABLE: readonly HouseholdErrorCode[] = ['not-found', 'invite-taken', 'not-an-invite'];

/** ログインする前の画面に出す案内 */
export function JoinNote({ state: { joining } }: { state: HouseholdState }) {
  return (
    <div role="status">
      {joining && (
        <div className="connection">
          <p>
            <strong>招待のリンクを開きました</strong>
            {joining.step === 'failed'
              ? '読み取れませんでした。ログインした後に、設定の「家族」から貼ってください'
              : 'ログインするか登録すると、続きが出ます。この画面を閉じたら、リンクを開き直してください'}
          </p>
        </div>
      )}
    </div>
  );
}

/** 招待を開いて、参加を申し込む */
export function JoinScreen({
  household,
  ...props
}: ScreenProps & {
  /** もう入っている家族 */
  household: Household | null;
}) {
  const { households, state, blocked, onBack } = props;
  const { joining } = state;
  const isReady = joining?.step === 'ready' && blocked === null && !household;
  useEffect(() => {
    if (isReady) void households.openLink();
  }, [households, isReady]);
  return (
    <>
      <BackBar title={<Heading>家族に参加する</Heading>} onBack={onBack} />
      <main className="column screen">
        {household ? (
          <p className="text">
            もう「{household.name ?? '名前を開けない家族'}
            」に入っています。1 人が入れる家族は 1 つです。
          </p>
        ) : joining?.step === 'failed' && !UNUSABLE.includes(joining.problem) ? (
          <div className="stack grow">
            <ProblemText problem={joining.problem} texts={JOIN_PROBLEMS} />
            <div className="stack push-down">
              {blocked && <p className="note">{blocked}</p>}
              <button
                type="button"
                className="button button-main"
                aria-disabled={blocked !== null}
                onClick={() => {
                  if (!blocked) void households.openLink();
                }}
              >
                もう一度開く
              </button>
            </div>
          </div>
        ) : joining === null || joining.step === 'failed' ? (
          <PasteForm {...props} problem={joining?.problem ?? null} />
        ) : joining.step === 'opened' ? (
          <RequestForm {...props} joining={joining} />
        ) : (
          ((blocked && <p className="note">{blocked}</p>) ?? (
            <p role="status" className="text">
              招待を開いています。
            </p>
          ))
        )}
      </main>
    </>
  );
}

function PasteForm({
  households,
  blocked,
  problem,
}: ScreenProps & { problem: Extract<Joining, { step: 'failed' }>['problem'] | null }) {
  const id = useId();
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const shown = invalid ? 'not-an-invite' : problem;
  return (
    <form
      className="stack grow"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (blocked) return;
        // 秘密を、入力欄に残さない
        const isReceived = households.receive(text);
        setInvalid(!isReceived);
        if (isReceived) setText('');
      }}
    >
      <p className="text">管理者からもらったリンクを貼ってください。</p>
      <div className="field">
        <label htmlFor={id}>招待のリンク</label>
        <input
          id={id}
          value={text}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={shown !== null}
          aria-describedby={`${id}-problem`}
          onChange={({ target }) => {
            setText(target.value);
          }}
        />
      </div>
      <ProblemText id={`${id}-problem`} problem={shown} texts={JOIN_PROBLEMS} />
      <div className="stack push-down">
        {blocked && <p className="note">{blocked}</p>}
        <button type="submit" className="button button-main" aria-disabled={blocked !== null}>
          招待を開く
        </button>
      </div>
    </form>
  );
}

function RequestForm({
  households,
  state,
  blocked,
  busy,
  joining: { household, manager, members, expiresAt, requested },
  onBack,
  onSubmit,
}: ScreenProps & { joining: Extract<Joining, { step: 'opened' }> }) {
  const [name, setName] = useState(() => households.draft().memberName);
  const [checked, setChecked] = useState(false);
  const parsed = parseHouseholdName(name);
  return (
    <form
      className="stack grow"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (!parsed || busy || blocked) return;
        households.prepare({ memberName: parsed });
        onSubmit({ kind: 'join', memberName: parsed });
      }}
    >
      <dl className="facts">
        <div>
          <dt>家族</dt>
          <dd>{household ?? '名前を開けない家族'}</dd>
        </div>
        <div>
          <dt>招いた人</dt>
          <dd>{manager ?? UNKNOWN_NAME}</dd>
        </div>
        <div>
          <dt>いまの人数</dt>
          <dd>{members} 人</dd>
        </div>
        <div>
          <dt>期限</dt>
          <dd>{dateText(expiresAt)}</dd>
        </div>
      </dl>
      {requested ? (
        <>
          <p className="note">もう申し込んでいます。管理者が認めると、家族のものが見えます。</p>
          <button type="button" className="button push-down" onClick={onBack}>
            閉じる
          </button>
        </>
      ) : (
        <>
          <p className="text">招いた人に心当たりがあるときだけ、申し込んでください。</p>
          <NameField
            label="あなたの名前"
            note="家族に見せる名前です。管理者が、あなたかどうかを確かめるのにも使います。"
            value={name}
            invalid={checked && !parsed}
            onChange={setName}
          />
          <div className="stack push-down">
            {blocked && <p className="note">{blocked}</p>}
            <ProblemText problem={state.problem} texts={JOIN_PROBLEMS} />
            <button
              type="submit"
              className="button button-main"
              aria-disabled={busy || blocked !== null}
            >
              参加を申し込む
            </button>
          </div>
        </>
      )}
    </form>
  );
}
