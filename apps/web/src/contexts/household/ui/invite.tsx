import { MAX_HOUSEHOLD_INVITES, type MemberRole } from '@torisetsu/domain/household';
import { type ReactNode, useId, useState } from 'react';
import type { Household, KnownPerson } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import { personText } from './messages.ts';
import { BackBar, Heading, ProblemText } from './parts.tsx';
import { RoleChoice } from './people.tsx';
import { qrCode } from './qr.ts';

/** 招く相手を、前に確かめた人の名前か「新しい人」から選ぶ */
export function InviteScreen({
  households,
  state,
  blocked,
  busy,
  onBack,
  onSubmit,
  household,
  toPeople,
}: ScreenProps & { household: Household; toPeople: ReactNode }) {
  const list = typeof state.list === 'object' ? state.list : null;
  // もういる人と、招待中の人は出さない
  const present = [...household.members, ...household.invited].map(({ accountId }) => accountId);
  const people = (list?.people ?? []).filter(({ accountId }) => !present.includes(accountId));
  const [chosen, setChosen] = useState<string | null>(null);
  const [role, setRole] = useState<MemberRole>('view');
  // 選んだ後に招けなくなった人を、選んだままにしない
  const member =
    chosen === NEW_PERSON
      ? undefined
      : (people.find(({ accountId }) => accountId === chosen) ?? people[0]);
  const isFull = !member && household.invites.length >= MAX_HOUSEHOLD_INVITES;
  const disabled = busy || blocked !== null || isFull;
  const submit = (change: Parameters<typeof onSubmit>[0]) => {
    households.prepare({});
    onSubmit(change);
  };
  return (
    <>
      <BackBar title={<Heading>人を招く</Heading>} onBack={onBack} />
      <main className="column screen">
        <WhoChoice people={people} chosen={member?.accountId ?? NEW_PERSON} onChange={setChosen} />
        <p className="aside">
          前に確かめた人は、名前を選ぶだけで招けます。新しい人には、リンクか QR を渡します。
        </p>
        {list?.hasNewPeople && (
          <div className="note stack">
            <p>前に確かめた人の名前を、この端末でまだ開いていません。</p>
            <button
              type="button"
              className="button"
              aria-disabled={busy || blocked !== null}
              onClick={() => {
                if (!busy && !blocked) submit({ kind: 'open' });
              }}
            >
              鍵を開いて名前を出す
            </button>
          </div>
        )}
        <RoleChoice role={role} onChange={setRole} />
        <p className="caution">これまでに入れたものも、すべて見えるようになります。</p>
        <ul className="points">
          {member ? (
            <li>招待は 7 日で切れます。本人が受けると、すぐに見えるようになります。</li>
          ) : (
            <>
              <li>
                {toPeople ? (
                  <>
                    先に、この人のメールアドレスを足してください。足していないと、登録できません。
                    {toPeople}
                  </>
                ) : (
                  '先に、この人のメールアドレスを運営者に伝えてください。伝えていないと、登録できません。'
                )}
              </li>
              <li>リンクは 1 人だけが使えて、7 日で切れます。</li>
              <li>
                申し込みが届いたら、本人かどうかを確かめて認めます。それまでは何も見えません。
              </li>
            </>
          )}
        </ul>
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          {isFull && (
            <p className="note">
              リンクの招待は、同時に {MAX_HOUSEHOLD_INVITES}{' '}
              つまでです。新しく招くには、使わない招待を取り消してください。
            </p>
          )}
          <ProblemText problem={state.problem} />
          <button
            type="button"
            className="button button-main"
            aria-disabled={disabled}
            onClick={() => {
              if (disabled) return;
              const { id } = household;
              submit(
                member
                  ? { kind: 'invite-by-name', household: id, member: member.accountId, role }
                  : { kind: 'invite', household: id, role },
              );
            }}
          >
            {member ? '招く' : 'リンクを作る'}
          </button>
        </div>
      </main>
    </>
  );
}

const NEW_PERSON = 'new';

function WhoChoice({
  people,
  chosen,
  onChange,
}: {
  people: readonly KnownPerson[];
  chosen: string;
  onChange: (chosen: string) => void;
}) {
  const choices = [
    ...people.map((person) => ({ value: person.accountId, text: personText(person, people) })),
    { value: NEW_PERSON, text: '新しい人' },
  ];
  return (
    <fieldset className="role-choice">
      <legend>だれを</legend>
      <div>
        {choices.map(({ value, text }) => (
          <label key={value}>
            <input
              type="radio"
              name="who"
              checked={chosen === value}
              onChange={() => {
                onChange(value);
              }}
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** 作ったリンク。閉じると、もう出せない */
export function InviteMadeScreen({ link, onDone }: { link: string; onDone: () => void }) {
  const id = useId();
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  return (
    <main className="column screen">
      {/* 押し間違えると 2 度と出せないので、戻るボタンは置かない */}
      <p className="connect-title">人を招く</p>
      <Heading>
        リンクを
        <br />
        渡してください
      </Heading>
      <QrCode text={link} />
      <div className="field">
        <label htmlFor={id}>招待のリンク</label>
        {/* 読み上げでも選べるように、入力欄に出す。ブラウザには残させない */}
        <textarea
          id={id}
          className="copyable"
          readOnly
          rows={3}
          value={link}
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
              .then(() => navigator.clipboard.writeText(link))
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
          リンクをコピー
        </button>
        <p role="status" className="aside">
          {result === 'copied' && 'コピーしました。'}
          {result === 'failed' &&
            'コピーできませんでした。上の欄を長く押して、コピーしてください。'}
        </p>
      </div>
      <div className="caution">
        <p>
          <strong>リンクは、招く人だけに送ってください。</strong>
          この画面を閉じると、もう一度は出せません。
        </p>
      </div>
      <p className="text">
        7
        日で切れます。申し込みが届いたら、本人かどうかを確かめて認めます。それまでは何も見えません。
      </p>
      <div className="stack push-down">
        <button type="button" className="button button-main" onClick={onDone}>
          渡しました
        </button>
      </div>
    </main>
  );
}

/** 読み取るには、まわりに 4 つ分の余白が要る */
const QUIET = 4;

function QrCode({ text }: { text: string }) {
  const matrix = qrCode(text);
  if (!matrix) return null;
  const size = matrix.length + QUIET * 2;
  const path = matrix
    .flatMap((row, y) =>
      row.map((isDark, x) => (isDark ? `M${String(x + QUIET)} ${String(y + QUIET)}h1v1h-1z` : '')),
    )
    .join('');
  return (
    <div className="qr">
      <svg
        role="img"
        aria-label="招待のリンクの QR コード"
        viewBox={`0 0 ${String(size)} ${String(size)}`}
        shapeRendering="crispEdges"
      >
        <path d={path} />
      </svg>
      <p className="aside centered">近くにいる人は、カメラで読み取れます。</p>
    </div>
  );
}
