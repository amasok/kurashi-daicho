import { useState } from 'react';
import type { Household, Member } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import {
  dateText,
  leftText,
  namesText,
  ROLE_NAMES,
  UNCONFIRMED,
  UNKNOWN_NAME,
} from './messages.ts';
import { BackBar, ConfirmedName, Heading, ProblemText } from './parts.tsx';

const CHOICES = { keep: '残す', remove: '外す' } as const;
type Choice = keyof typeof CHOICES;

/**
 * 残す人と外す人を選んで、鍵を入れ替える。外すとき、抜けた人がいるとき、サーバーを前の時点に戻した後の
 * 確かめ直しで同じ。渡す相手をすべて見せ、サーバーが前に外した人を混ぜても、人が気づけるようにする
 */
export function RotateScreen({
  households,
  state,
  blocked,
  busy,
  onBack,
  onSubmit,
  household,
}: ScreenProps & { household: Household }) {
  const { id, keys, needsNewKey, missing } = household;
  const isCheck = keys === 'check';
  const [choices, setChoices] = useState(() => households.draft().choices);
  const [checked, setChecked] = useState(false);
  const others = household.members.filter(({ isSelf }) => !isSelf);
  const choiceOf = ({ accountId }: Member): Choice | undefined =>
    choices[accountId] ?? (isCheck ? undefined : 'keep');
  const chosen = (choice: Choice) =>
    others.filter((member) => choiceOf(member) === choice).map(({ accountId }) => accountId);
  const [keep, remove] = [chosen('keep'), chosen('remove')];
  const isUndecided = keep.length + remove.length < others.length;
  const isNeeded = isCheck || needsNewKey || remove.length > 0;
  const unverified = state.unverified?.household === id ? state.unverified.members : [];
  const stillKept = unverified.some((accountId) => keep.includes(accountId));
  const disabled = busy || blocked !== null || !isNeeded;
  return (
    <>
      <BackBar
        title={<Heading>{isCheck ? '人を確かめ直す' : '鍵を入れ替える'}</Heading>}
        onBack={onBack}
      />
      <main className="column screen">
        {isCheck ? (
          <p className="note">
            サーバーのデータを前の時点に戻しました。外した人や抜けた人が、戻っているかもしれません。1
            人ずつ、残すか外すかを選んでください。選び終わるまで、ほかの人はこの保管庫を開けません。できることも戻っているので、入れ替えた後に見直してください。
          </p>
        ) : (
          needsNewKey && (
            <p className="note">
              {leftText(household)}
              もう入っていない人が新しいものを見られないように、鍵を入れ替えます。
            </p>
          )
        )}
        {(isCheck || !needsNewKey) && household.left.length > 0 && (
          <p className="caution">{leftText(household)}</p>
        )}
        {missing.length > 0 && (
          <p className="caution">
            {namesText(missing.map(({ name }) => name))}が、一覧から消えています。
            {isCheck
              ? '続けて使う人なら、入れ替えた後に招き直してください。'
              : '抜けた知らせはありません。本人に、会うか電話で確かめてください。このまま入れ替えると、新しい鍵は渡りません。'}
          </p>
        )}
        {others.length > 0 && (
          <>
            <p className="text">
              新しい鍵は、残す人だけに渡します。抜けた人や、招くのをやめた人が入っていたら、外してください。
            </p>
            <div className="people">
              {others.map((member) => (
                <PersonChoice
                  key={member.accountId}
                  member={member}
                  members={household.members}
                  choice={choiceOf(member)}
                  missing={checked && choiceOf(member) === undefined}
                  unverified={unverified.includes(member.accountId)}
                  onChange={(choice) => {
                    setChoices((before) => ({ ...before, [member.accountId]: choice }));
                  }}
                />
              ))}
            </div>
          </>
        )}
        <ul className="points">
          {remove.length > 0 && (
            <>
              <li>外す人が入れたものは保管庫に残り、あなたの容量に数えます。</li>
              <li>外す人が見たものや写したものは、取り戻せません。</li>
            </>
          )}
          <li>
            鍵を替えるので、この保管庫を使うエージェントの文字列は、作り直しになります。まだ使われていない招待は、使えなくなります。
          </li>
        </ul>
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          <ProblemText problem={state.problem} />
          <div role="alert">
            {checked && isUndecided && (
              <p className="problem">まだ選んでいない人がいます。1 人ずつ選んでください。</p>
            )}
            {checked && !isUndecided && stillKept && (
              <p className="problem">確かめられない人がいます。一緒に外してください。</p>
            )}
          </div>
          <button
            type="button"
            className="button button-main"
            aria-disabled={disabled}
            onClick={() => {
              if (disabled) return;
              setChecked(true);
              if (isUndecided || stillKept) return;
              households.prepare({ choices });
              onSubmit({ kind: 'rotate', household: id, keep, remove });
            }}
          >
            {remove.length > 0 ? '外して鍵を入れ替える' : '鍵を入れ替える'}
          </button>
        </div>
      </main>
    </>
  );
}

function PersonChoice({
  member,
  members,
  choice,
  missing,
  unverified,
  onChange,
}: {
  member: Member;
  members: readonly Member[];
  choice: Choice | undefined;
  missing: boolean;
  unverified: boolean;
  onChange: (choice: Choice) => void;
}) {
  const { accountId, name, role, joinedAt, wasRemoved, confirmed } = member;
  return (
    <fieldset className="role-choice" aria-invalid={missing}>
      <legend>
        {name ?? UNKNOWN_NAME}
        <span>
          {ROLE_NAMES[role]}・{dateText(joinedAt)}に参加
        </span>
        <ConfirmedName member={member} members={members} />
        {wasRemoved && <span className="problem">前に外しました</span>}
        {confirmed !== 'yes' && !unverified && (
          <span className="problem">{UNCONFIRMED[confirmed]}</span>
        )}
        {unverified && (
          <span className="problem">
            本人かどうかを確かめられないので、新しい鍵を渡せません。一緒に外してください
          </span>
        )}
      </legend>
      <div>
        {(Object.keys(CHOICES) as Choice[]).map((value) => (
          <label key={value}>
            <input
              type="radio"
              name={`choice-${accountId}`}
              checked={choice === value}
              onChange={() => {
                onChange(value);
              }}
            />
            {CHOICES[value]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
