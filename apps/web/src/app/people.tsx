import { useEffect, useId, useRef, useState } from 'react';
import type {
  AllowedPerson,
  Identity,
  IdentityState,
  Problem,
  WaitingPeople,
} from '../contexts/identity/index.ts';
import { dateOf, KEY_CHANGE_NOTICES } from '../contexts/identity/ui/messages.ts';
import { BackBar, Heading, MainButton, ProblemText } from '../contexts/identity/ui/parts.tsx';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import { useRemote } from '../contexts/identity/ui/use-remote.ts';

export const PEOPLE_PATH = '/settings/people';

const STATES: Record<AllowedPerson['state'], string> = {
  waiting: 'まだ登録していません',
  using: '使っています',
  leaving: '退会などで、消えるのを待っています',
  stopped: '止めています',
};

/** 運営者だけが開ける、「使える人」 */
export function PeopleScreen({
  identity,
  state,
  online,
  operator,
  onBack,
}: {
  identity: Identity;
  state: Pick<IdentityState, 'busy' | 'problem' | 'notice'>;
  online: boolean;
  /** 運営者だと確かめ終わったか */
  operator: 'yes' | 'loading' | 'failed';
  onBack: () => void;
}) {
  return (
    <>
      <BackBar title={<Heading>使える人</Heading>} onBack={onBack} />
      <main className="column screen sections">
        <div role="status">
          {(state.notice === 'person-added' || state.notice === 'person-approved') && (
            <p className="note">{KEY_CHANGE_NOTICES[state.notice]}</p>
          )}
        </div>
        {/* 足すときも、待っている人を使えるようにするときも、鍵の画面から戻って最初に見える所に出す */}
        {state.problem !== 'invalid-email' && <ProblemText problem={state.problem} />}
        {operator === 'yes' ? (
          <People identity={identity} state={state} online={online} />
        ) : (
          <p className="text">
            {!online
              ? 'つながっているときに出ます。'
              : operator === 'loading'
                ? '確かめています。'
                : 'いまは確かめられません。'}
          </p>
        )}
      </main>
    </>
  );
}

function People({
  identity,
  state,
  online,
}: Pick<Parameters<typeof PeopleScreen>[0], 'identity' | 'state' | 'online'>) {
  /** 外したら、聞き直す */
  const [changes, setChanges] = useState(0);
  const [removed, setRemoved] = useState<{ ids: readonly string[]; email: string } | null>(null);
  const [refused, setRefused] = useState<Problem | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const list = useRemote(identity.people.list, online, changes);
  const waiting = useRemote(identity.people.waiting, online, changes);
  const unsent = typeof waiting === 'object' ? waiting.unsent : [];
  // 聞き直せなくても、外した人は出さない
  const known =
    typeof list === 'object'
      ? {
          ...list,
          people: list.people.filter((one) => !removed?.ids.includes(one.removableId ?? '')),
        }
      : null;
  const by = (addedBy: AllowedPerson['addedBy']) =>
    (known?.people ?? []).filter((person) => person.addedBy === addedBy);
  const [added, commanded, unlisted] = [by('screen'), by('command'), by('none')];
  // 許可から外れたままの人は、もう数に入っているので、上限でも足せる
  const isFull = known !== null && known.people.length >= known.limit && unlisted.length === 0;
  return (
    <>
      <section className="section">
        <h2>人を足す</h2>
        <p className="text">
          足した人は、このアプリに登録できます。
          {known &&
            `使えるのは全部で ${String(known.limit)} 人までで、いまは ${String(known.people.length)} 人です。`}
        </p>
        {isFull && (
          <p className="note">人数の上限です。足すには、使っていない人を外してください。</p>
        )}
        <AddForm identity={identity} state={state} disabled={!online || isFull} />
      </section>
      <Waiting
        identity={identity}
        waiting={waiting}
        online={online}
        busy={state.busy}
        isFull={isFull}
        onDismissed={() => {
          setChanges((count) => count + 1);
        }}
      />
      <section className="section">
        <h2 ref={heading} tabIndex={-1}>
          足した人
        </h2>
        <div role="status">
          {removed?.email && (
            <p className="note">
              <span className="email">{removed.email}</span> を外しました。
            </p>
          )}
        </div>
        <ProblemText problem={refused} />
        {!known ? (
          <p className="text">
            {!online
              ? 'つながっているときに出ます。'
              : list === 'loading'
                ? '確かめています。'
                : 'いまは確かめられません。'}
          </p>
        ) : added.length === 0 ? (
          <p className="text">まだいません。</p>
        ) : (
          <ul className="agents">
            {added.map((person) => (
              <li key={person.email}>
                <p>
                  <strong>{person.email}</strong>
                </p>
                <p>{STATES[person.state]}</p>
                {person.state === 'waiting' && unsent.includes(person.removableId ?? '') && (
                  <p className="note">
                    使えるようになったことを知らせるメールを、まだ送れていません。7 日の間は、1 日 1
                    回送り直します。急ぐときは、下の文を写して、本人に送ってください。
                  </p>
                )}
                {person.state === 'waiting' && <CopyMessage email={person.email} />}
                {person.removableId !== null && (
                  <Remove
                    email={person.email}
                    action="外す"
                    question="外すと、このアドレスでは登録できなくなります。"
                    disabled={!online}
                    remove={() => identity.people.remove(person.removableId ?? '')}
                    onRemoved={() => {
                      const id = person.removableId ?? '';
                      setRemoved((before) => ({
                        ids: [...(before?.ids ?? []), id],
                        email: person.email,
                      }));
                      setRefused(null);
                      setChanges((count) => count + 1);
                      heading.current?.focus();
                    }}
                    onInUse={() => {
                      // 聞き直すと、外すボタンごと消えるので、理由は一覧の上に出す
                      setRemoved((before) => before && { ...before, email: '' });
                      setRefused('person-in-use');
                      setChanges((count) => count + 1);
                      heading.current?.focus();
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {added.some(({ state }) => state === 'using' || state === 'leaving') && (
          <p className="aside">
            登録した人は、ここからは外せません。止めるには、手順書の「アカウントを無効にする」を行います。
          </p>
        )}
      </section>
      {commanded.length > 0 && (
        <section className="section">
          <h2>コマンドで入れた人</h2>
          <p className="text">運営者です。ここからは外せません。</p>
          <Rows people={commanded} />
        </section>
      )}
      {unlisted.length > 0 && (
        <section className="section">
          <h2>許可から外れている人</h2>
          <p className="text">
            アカウントは残っていて、人数に数えます。メールは届きませんが、パスキーでは入れます。足すと、またメールが届きます。
          </p>
          <Rows people={unlisted} />
        </section>
      )}
    </>
  );
}

/** 待機リストに申し込んだ人。1 人もいなければ、申し込みを受け付けていないときも、同じに見せる */
function Waiting({
  identity,
  waiting,
  online,
  busy,
  isFull,
  onDismissed,
}: {
  identity: Identity;
  waiting: WaitingPeople | 'loading' | 'failed';
  online: boolean;
  busy: boolean;
  isFull: boolean;
  onDismissed: () => void;
}) {
  // 聞き直せなくても、消した人は出さない
  const [dismissed, setDismissed] = useState<{ ids: readonly string[]; email: string } | null>(
    null,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const known = typeof waiting === 'object' ? waiting : null;
  const people = (known?.people ?? []).filter(({ id }) => !dismissed?.ids.includes(id));
  const more = known ? known.count - known.people.length : 0;
  return (
    <section className="section">
      <h2 ref={heading} tabIndex={-1}>
        待っている人
      </h2>
      <div role="status">
        {dismissed && (
          <p className="note">
            <span className="email">{dismissed.email}</span> を、待っている人から消しました。
          </p>
        )}
      </div>
      {known?.full && (
        <p className="note">
          いっぱいなので、新しい申し込みを断っています。使えるようにするか消すと、また受け付けます。
        </p>
      )}
      {!known ? (
        <p className="text">
          {!online
            ? 'つながっているときに出ます。'
            : waiting === 'loading'
              ? '確かめています。'
              : 'いまは確かめられません。'}
        </p>
      ) : people.length === 0 ? (
        <p className="text">いまはいません。</p>
      ) : (
        <>
          <p className="text">
            申し込みの古い順です。使えるようにすると、本人にメールで知らせます。アドレスが本人のものかは、確かめていません。
          </p>
          <ul className="agents">
            {people.map((person) => (
              <li key={person.id}>
                <p>
                  <strong>{person.email}</strong>
                </p>
                <p>{dateOf(person.requestedAt)}に申し込み</p>
                <button
                  type="button"
                  className="button"
                  aria-label={`${person.email} を使えるようにする`}
                  aria-disabled={!online || busy || isFull}
                  onClick={() => {
                    if (online && !busy && !isFull) void identity.people.approve(person);
                  }}
                >
                  使えるようにする
                </button>
                <Remove
                  email={person.email}
                  action="消す"
                  question="消すと、申し込みがなかったことになります。本人には知らせません。"
                  disabled={!online}
                  remove={() => identity.people.dismiss(person.id)}
                  onRemoved={() => {
                    setDismissed((before) => ({
                      ids: [...(before?.ids ?? []), person.id],
                      email: person.email,
                    }));
                    onDismissed();
                    heading.current?.focus();
                  }}
                />
              </li>
            ))}
          </ul>
          {more > 0 && <p className="aside">ほかに {more} 人が待っています。</p>}
        </>
      )}
    </section>
  );
}

function Rows({ people }: { people: readonly AllowedPerson[] }) {
  return (
    <ul className="rows">
      {people.map(({ email, state }) => (
        <li key={email}>
          <Icon name="person" />
          <div>
            <strong>{email}</strong>
            <span>{STATES[state]}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function AddForm({
  identity,
  state: { busy, problem },
  disabled,
}: Pick<Parameters<typeof PeopleScreen>[0], 'identity' | 'state'> & { disabled: boolean }) {
  const id = useId();
  const [email, setEmail] = useState('');
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled) void identity.people.add(email);
      }}
    >
      <div className="field">
        <label htmlFor={id}>足す人のメールアドレス</label>
        <input
          id={id}
          name="person"
          type="email"
          // 自分のアドレスを勧めさせない
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          aria-invalid={problem === 'invalid-email'}
          aria-describedby={`${id}-problem`}
          onChange={({ target }) => {
            setEmail(target.value);
          }}
        />
      </div>
      <ProblemText id={`${id}-problem`} problem={problem === 'invalid-email' ? problem : null} />
      <MainButton busy={busy} disabled={disabled}>
        足す
      </MainButton>
    </form>
  );
}

/** サーバーからは知らせないので、本人に送る文を写してもらう */
function CopyMessage({ email }: { email: string }) {
  const id = useId();
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  const message = `${import.meta.env.APP_NAME}を使えるようにしました。\n${window.location.origin}/\n次のアドレスで登録してください。\n${email}`;
  return (
    <div className="stack">
      <button
        type="button"
        className="button"
        aria-label={`${email} に送る文をコピー`}
        onClick={() => {
          // 使えないブラウザでは navigator.clipboard がなく、その場で例外になる
          void Promise.resolve()
            .then(() => navigator.clipboard.writeText(message))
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
        送る文をコピー
      </button>
      <p role="status" className="aside">
        {result === 'copied' && 'コピーしました。本人に送ってください。'}
        {result === 'failed' && 'コピーできませんでした。下の欄を長く押して、コピーしてください。'}
      </p>
      {result === 'failed' && (
        <div className="field">
          <label htmlFor={id}>送る文</label>
          <textarea
            id={id}
            className="copyable"
            readOnly
            rows={5}
            value={message}
            onFocus={({ target }) => {
              target.select();
            }}
          />
        </div>
      )}
    </div>
  );
}

/** 押したら、その場で確かめてから、外すか消す */
function Remove({
  email,
  action,
  question: questionText,
  disabled,
  remove,
  onRemoved,
  onInUse,
}: {
  email: string;
  /** ボタンの名前 */
  action: string;
  /** 押した後に確かめる文 */
  question: string;
  disabled: boolean;
  remove: () => Promise<Problem | null>;
  onRemoved: () => void;
  onInUse?: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (asking) question.current?.focus();
  }, [asking]);
  if (!asking) {
    return (
      <button
        type="button"
        className="button button-stop"
        aria-label={`${email} を${action}`}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) setAsking(true);
        }}
      >
        {action}
      </button>
    );
  }
  return (
    <div className="stack">
      <p ref={question} tabIndex={-1}>
        {questionText}
      </p>
      <ProblemText problem={problem} />
      <div className="button-pair">
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) setAsking(false);
          }}
        >
          戻る
        </button>
        <button
          type="button"
          className="button button-stop"
          aria-label={`${email} を${action}`}
          aria-disabled={busy || disabled}
          onClick={() => {
            if (busy || disabled) return;
            setBusy(true);
            setProblem(null);
            void remove().then((found) => {
              if (!found) {
                onRemoved();
                return;
              }
              setBusy(false);
              // もう登録していたら、外せない人として出し直す
              if (found === 'person-in-use' && onInUse) onInUse();
              else setProblem(found);
            });
          }}
        >
          {action}
        </button>
      </div>
      <span role="status" className="visually-hidden">
        {busy && '処理しています'}
      </span>
    </div>
  );
}
