import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import { type ReactNode, useState } from 'react';
import type { AgentTarget } from '../application/agent-settings.ts';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { Household, Member } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import { ProblemText } from './parts.tsx';

/** 参加する前と、保管庫の画面に出す、エージェントに使わせると何が起きるか */
export const AGENT_NOTE =
  'オーナーがエージェントを許すと、ここに入れたものの名前・日付・金額・メモなども、呼び出しの間はサーバーが読める状態になり、許された人が選んだエージェントのサービスに渡ります。';

const allowedText = (agentAccess: boolean) =>
  `いまは、${agentAccess ? '許しています' : '許していません'}。`;

/** 参加を決める前に出す */
export const AgentNotice = ({ agentAccess }: { agentAccess: boolean }) => (
  <p className="aside">
    {AGENT_NOTE}
    {allowedText(agentAccess)}
  </p>
);

/** 許していて、その人にも許しているか */
export const canUseAgents = (
  { agentAccess }: Pick<Household, 'agentAccess'>,
  { role, agentAllowed }: Pick<Member, 'role' | 'agentAllowed'>,
): boolean => agentAccess && (role === 'manager' || agentAllowed);

type SettingProps = Pick<ScreenProps, 'households' | 'blocked' | 'busy' | 'onSubmit'> & {
  readonly household: Household;
};

/** 許すのは鍵を開いてから、止めるのはその場で */
function AgentSwitch({
  households,
  blocked,
  busy,
  onSubmit,
  household: { id },
  target,
  checked,
  children,
}: SettingProps & { target: AgentTarget; checked: boolean; children: ReactNode }) {
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<HouseholdErrorCode | null>(null);
  const disabled = busy || stopping || blocked !== null;
  const change = async () => {
    if (disabled) return;
    if (!checked) {
      households.prepare({});
      onSubmit({ kind: 'allow-agents', household: id, target });
      return;
    }
    setStopping(true);
    setProblem(null);
    const found = await households.stopAgents(id, target);
    setStopping(false);
    setProblem(found);
  };
  return (
    <li>
      <div>
        <button
          type="button"
          role="switch"
          className="switch-row"
          aria-checked={checked}
          aria-disabled={disabled}
          onClick={() => void change()}
        >
          <span className="switch-text">
            <strong>{children}</strong>
          </span>
          <span className="switch" />
        </button>
        <ProblemText problem={problem} />
        <span role="status" className="visually-hidden">
          {stopping && '処理しています'}
        </span>
      </div>
    </li>
  );
}

const SETTINGS: readonly [AgentVaultSetting, 'agentAccess' | 'agentPeople', string][] = [
  ['access', 'agentAccess', 'この保管庫を、エージェントに使わせる'],
  ['people', 'agentPeople', '種類「人」も、エージェントに見せる'],
];

/** 保管庫の画面の「エージェント」。オーナーだけが変えられる */
export function AgentSection({
  note,
  ...props
}: SettingProps & {
  /** つないであるエージェントについて、してほしいこと */
  note: ReactNode;
}) {
  const { household } = props;
  const isOwner = household.role === 'manager';
  const self = household.members.find(({ isSelf }) => isSelf);
  return (
    <section className="stack">
      <h2 className="subheading">エージェント</h2>
      {isOwner ? (
        <>
          <ul className="rows">
            {SETTINGS.map(([setting, key, label]) => (
              <AgentSwitch key={setting} {...props} target={{ setting }} checked={household[key]}>
                {label}
              </AgentSwitch>
            ))}
          </ul>
          <p className="aside">
            人ごとの可・不可は、名前を押して変えます。種類「人」は、許すまでエージェントに見せません。
          </p>
        </>
      ) : (
        <p className="text">{allowedText(household.agentAccess)}</p>
      )}
      <p className="aside">{AGENT_NOTE}</p>
      {self && canUseAgents(household, self) && note}
    </section>
  );
}

/** 1 人の画面の、可・不可 */
export function MemberAgents({ member, ...props }: SettingProps & { member: Member }) {
  return (
    <section className="stack">
      <ul className="rows">
        <AgentSwitch {...props} target={{ member: member.accountId }} checked={member.agentAllowed}>
          エージェントに使わせてよい
        </AgentSwitch>
      </ul>
      <p className="aside">
        見るだけの人のエージェントは、見ることしかできません。
        {!props.household.agentAccess && 'いまは、この保管庫全体でエージェントを止めています。'}
      </p>
    </section>
  );
}
