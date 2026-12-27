import { MEMBER_ROLES, type MemberRole, parseHouseholdName } from '@torisetsu/domain/household';
import { useState } from 'react';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { Household, Member } from '../application/state.ts';
import { MemberAgents } from './agent-settings.tsx';
import type { ScreenProps } from './household-screens.tsx';
import { dateText, ROLE_NAMES, UNKNOWN_NAME, vaultTitle } from './messages.ts';
import { BackBar, ConfirmedName, Heading, NameField, ProblemText } from './parts.tsx';

/** 権限を選ぶ。招くときと、後から変えるときで同じ */
export function RoleChoice({
  role,
  onChange,
}: {
  role: MemberRole;
  onChange: (role: MemberRole) => void;
}) {
  return (
    <fieldset className="role-choice">
      <legend>できること</legend>
      <div>
        {MEMBER_ROLES.map((choice) => (
          <label key={choice}>
            <input
              type="radio"
              name="role"
              checked={role === choice}
              onChange={() => {
                onChange(choice);
              }}
            />
            {ROLE_NAMES[choice]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** 1 人の画面。できることを変えるか、外す。オーナーだけが開ける */
export function MemberScreen({
  households,
  state,
  blocked,
  busy,
  onBack,
  onSubmit,
  household,
  member,
  showsAgents,
  onHandOver,
  onRemove,
}: ScreenProps & {
  household: Household;
  member: Member;
  showsAgents: boolean;
  onHandOver: () => void;
  onRemove: () => void;
}) {
  const before: MemberRole = member.role === 'edit' ? 'edit' : 'view';
  const [role, setRole] = useState<MemberRole>(before);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<HouseholdErrorCode | null>(null);
  const disabled = busy || saving || blocked !== null;
  const save = async () => {
    if (disabled) return;
    if (role === before) {
      onBack();
      return;
    }
    if (role === 'edit') {
      households.prepare({});
      onSubmit({ kind: 'raise', household: household.id, member: member.accountId });
      return;
    }
    setSaving(true);
    setProblem(null);
    // できたら、保管庫の画面に移る
    const found = await households.lower(household.id, member.accountId);
    setSaving(false);
    setProblem(found);
  };
  return (
    <>
      <BackBar title={<Heading>{member.name ?? UNKNOWN_NAME}</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">
          {vaultTitle(household)}・{dateText(member.joinedAt)}に参加
          <ConfirmedName member={member} members={household.members} />
        </p>
        <RoleChoice role={role} onChange={setRole} />
        {before === 'edit' && role === 'view' && (
          <p className="caution">これからも見られます。見せたくないときは、外してください。</p>
        )}
        {showsAgents && (
          <MemberAgents {...{ households, blocked, busy, onSubmit, household, member }} />
        )}
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          <ProblemText problem={problem ?? state.problem} />
          <button
            type="button"
            className="button button-main"
            aria-disabled={disabled}
            onClick={() => void save()}
          >
            保存
          </button>
          <button type="button" className="button button-text" onClick={onHandOver}>
            オーナーを譲る
          </button>
          <button
            type="button"
            className="button button-text button-stop"
            aria-disabled={disabled}
            onClick={() => {
              if (!disabled) onRemove();
            }}
          >
            この保管庫から外す
          </button>
          <span role="status" className="visually-hidden">
            {saving && '処理しています'}
          </span>
        </div>
      </main>
    </>
  );
}

/** 保管庫の名前 (オーナーだけ) と、自分の名前を変える */
export function NamesScreen({
  households,
  blocked,
  busy,
  onBack,
  household,
}: ScreenProps & { household: Household }) {
  const self = household.members.find(({ isSelf }) => isSelf);
  const before = { name: household.name ?? '', memberName: self?.name ?? '' };
  const [{ name, memberName }, setInput] = useState(before);
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<HouseholdErrorCode | null>(null);
  const isOwner = household.role === 'manager';
  const parsed = { name: parseHouseholdName(name), memberName: parseHouseholdName(memberName) };
  const disabled = busy || saving || blocked !== null;
  const save = async () => {
    setChecked(true);
    if (disabled || (isOwner && !parsed.name) || !parsed.memberName) return;
    setSaving(true);
    setProblem(null);
    let found: HouseholdErrorCode | null = null;
    if (parsed.memberName !== before.memberName) {
      found = await households.rename(household.id, 'household-member', parsed.memberName);
    }
    if (!found && isOwner && parsed.name && parsed.name !== before.name) {
      found = await households.rename(household.id, 'household', parsed.name);
    }
    setSaving(false);
    setProblem(found);
    if (!found) onBack();
  };
  return (
    <>
      <BackBar title={<Heading>名前を変える</Heading>} onBack={onBack} />
      <main className="column screen">
        <form
          className="stack grow"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {isOwner && (
            <NameField
              label="保管庫の名前"
              value={name}
              invalid={checked && !parsed.name}
              onChange={(value) => {
                setInput((input) => ({ ...input, name: value }));
              }}
            />
          )}
          <NameField
            label="あなたの名前"
            note="この保管庫の人に見せる名前です。ほかの人には見えません。"
            value={memberName}
            invalid={checked && !parsed.memberName}
            onChange={(value) => {
              setInput((input) => ({ ...input, memberName: value }));
            }}
          />
          <div className="stack push-down">
            {blocked && <p className="note">{blocked}</p>}
            <ProblemText problem={problem} />
            <button type="submit" className="button button-main" aria-disabled={disabled}>
              保存
            </button>
            <span role="status" className="visually-hidden">
              {saving && '処理しています'}
            </span>
          </div>
        </form>
      </main>
    </>
  );
}
