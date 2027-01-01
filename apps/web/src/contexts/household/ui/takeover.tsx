import { useState } from 'react';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { Household, Member, Offer, Successor } from '../application/state.ts';
import { canUseAgents } from './agent-settings.tsx';
import type { ScreenProps } from './household-screens.tsx';
import {
  CONFIRMED_NAME,
  dateText,
  isNameShared,
  PROBLEMS,
  ROLE_NAMES,
  UNKNOWN_NAME,
  vaultTitle,
} from './messages.ts';
import { OwnerDuties } from './owner-duties.tsx';
import { BackBar, ConfirmedName, Heading, ProblemText } from './parts.tsx';

// オーナーの引き継ぎの画面 (docs/takeover.md の「画面」)

const CHOICE_PROBLEMS: Record<HouseholdErrorCode, string> = {
  ...PROBLEMS,
  'not-found': 'いまは、あとを頼む人を選べません。少し待って、もう一度試してください。',
  'member-unverified': `${CONFIRMED_NAME}が控えにないので、この人は選べません。`,
};

const TAKEOVER_PROBLEMS: Record<HouseholdErrorCode, string> = {
  ...PROBLEMS,
  'not-found': 'この申し出は、もう使えません。オーナーが開いたか、期限が切れました。',
  'not-allowed': 'いまは、あなたがあとを頼む人に選ばれていません。',
  'member-unverified': 'オーナーの名簿にいない人がいるので、オーナーになれません。',
};

/** オーナーが、あとを頼む人を選ぶか、取り消す */
export function SuccessorScreen({
  households,
  state,
  blocked,
  busy,
  onBack,
  onSubmit,
  household,
  enabled,
}: ScreenProps & { household: Household; enabled: boolean }) {
  const { id, members, successor } = household;
  const before = successor?.accountId ?? null;
  const [chosen, setChosen] = useState(before);
  const others = members.filter(({ isSelf }) => !isSelf);
  const canChoose = enabled && others.some((member) => refusalOf(member) === null);
  const disabled = busy || blocked !== null;
  const submit = (member: string | null) => () => {
    if (disabled || member === before) return;
    households.prepare({});
    onSubmit({ kind: 'choose-successor', household: id, member });
  };
  return (
    <>
      <BackBar title={<Heading>あとを頼む人</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">
          あなたが使えなくなったときに、オーナーを引き継ぐ人です。選んだ人は、いつでも引き継ぎを申し出られます。あなたにメールが届き、30
          日の間にくらし台帳を開けば、取りやめになります。
        </p>
        <p className="caution">信頼できる人を選んでください。</p>
        <p className="text">選んだ人は、この保管庫の全員に見えます。</p>
        <fieldset className="role-choice successor-choice">
          <legend>{vaultTitle(household)}のあとを頼む人</legend>
          <div>
            {others.map((member) => (
              <Candidate
                key={member.accountId}
                member={member}
                members={members}
                disabled={!enabled}
                checked={chosen === member.accountId}
                onChoose={() => {
                  setChosen(member.accountId);
                }}
              />
            ))}
          </div>
        </fieldset>
        {!canChoose && (
          <p className="note">
            {enabled
              ? 'いまは、選べる人がいません。「編集できる」人だけを選べます。'
              : 'いまは、新しく選べません。取り消すことはできます。'}
          </p>
        )}
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          <ProblemText problem={state.problem} texts={CHOICE_PROBLEMS} />
          {canChoose && (
            <button
              type="button"
              className="button button-main"
              aria-disabled={disabled || chosen === before}
              onClick={submit(chosen)}
            >
              この人を選ぶ
            </button>
          )}
          {before !== null && (
            <button
              type="button"
              className="button button-stop"
              aria-disabled={disabled}
              onClick={submit(null)}
            >
              選んだことを取り消す
            </button>
          )}
        </div>
      </main>
    </>
  );
}

/** 選べない理由。名札は、メンバーとサーバーが組めば偽れるので、確かめたときの名前がない人は選ばせない */
const refusalOf = ({ role, confirmed, confirmedName }: Member): string | null =>
  role !== 'edit'
    ? '「見るだけ」の人は選べません'
    : confirmedName === null || confirmed !== 'yes'
      ? `${CONFIRMED_NAME}が控えにないので、選べません`
      : null;

function Candidate({
  member,
  members,
  disabled,
  checked,
  onChoose,
}: {
  member: Member;
  members: readonly Member[];
  disabled: boolean;
  checked: boolean;
  onChoose: () => void;
}) {
  const { name, confirmedName, role, joinedAt } = member;
  const refusal = refusalOf(member);
  return (
    <label>
      <input
        type="radio"
        name="successor"
        checked={checked}
        disabled={disabled || refusal !== null}
        onChange={onChoose}
      />
      <span>
        {name ?? UNKNOWN_NAME}
        <small>
          {ROLE_NAMES[role]}
          {isNameShared(member, members) && `・${dateText(joinedAt)}に参加`}
        </small>
        {confirmedName !== null && (
          <small>
            {CONFIRMED_NAME}：{confirmedName}
          </small>
        )}
        {refusal !== null && <small className="problem">{refusal}</small>}
      </span>
    </label>
  );
}

/** あとを頼まれた人が、申し出て、待って、オーナーになる */
export function TakeoverScreen({
  successor,
  enabled,
  showsAgents,
  ...props
}: ScreenProps & {
  household: Household;
  successor: Successor;
  enabled: boolean;
  showsAgents: boolean;
}) {
  const { households, state, blocked, busy, onBack, onSubmit, household } = props;
  const { id, offer, members } = household;
  const hasOwner = members.some(({ role }) => role === 'manager');
  const disabled = busy || blocked !== null || !enabled;
  const isReady = offer?.step === 'ready';
  const isAsking =
    !offer ||
    offer.step === 'unsent' ||
    offer.step === 'expired' ||
    (offer.step === 'cancelled' && offer.at === null);
  const canTakeOver = successor.people.every(({ isListed }) => isListed);
  const submit = (change: Parameters<typeof onSubmit>[0]) => {
    households.prepare({});
    onSubmit(change);
  };
  return (
    <>
      <BackBar title={<Heading>オーナーの引き継ぎ</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">{vaultTitle(household)}のオーナーを、あなたが引き継ぎます。</p>
        <div role="status">
          {offer && <p className={isReady ? 'caution' : 'note'}>{offerText(offer)}</p>}
        </div>
        {isReady ? (
          <>
            <Recipients household={household} successor={successor} showsAgents={showsAgents} />
            <OwnerDuties household={household} />
            <ul className="points">
              <li>招待は作り直しになります</li>
              {showsAgents && !household.agentAccess && <li>エージェントには、使わせていません</li>}
              {!hasOwner && household.agentAccess && (
                <li>オーナーがいなくて止まっていたエージェントは、また動きます</li>
              )}
              {!hasOwner && <li>替わった後に、続けて鍵を入れ替えてください</li>}
            </ul>
          </>
        ) : (
          <ul className="points">
            <li>まだ何も替わりません</li>
            {hasOwner ? (
              <>
                <li>オーナーにメールで知らせます</li>
                <li>30 日の間にオーナーがくらし台帳を開くと、取りやめになります</li>
              </>
            ) : (
              <li>7 日たつと、オーナーになれます</li>
            )}
            <li>オーナーになるときは、もう一度この画面で確かめます</li>
          </ul>
        )}
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          {!enabled && <p className="note">いまは、引き継ぎを進められません。</p>}
          <ProblemText problem={state.problem} texts={TAKEOVER_PROBLEMS} />
          {isAsking && (
            <button
              type="button"
              className="button button-main"
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) submit({ kind: 'offer-takeover', household: id });
              }}
            >
              引き継ぎを申し出る
            </button>
          )}
          {isReady && (
            <button
              type="button"
              className="button button-main"
              aria-disabled={disabled || !canTakeOver}
              onClick={() => {
                if (disabled || !canTakeOver || offer.id === null) return;
                submit({
                  ...{ kind: 'complete-takeover', household: id },
                  ...{ request: offer.id, people: successor.people },
                });
              }}
            >
              オーナーになる
            </button>
          )}
        </div>
      </main>
    </>
  );
}

function offerText({ step, at }: Offer): string {
  const date = at === null ? '' : dateText(at);
  switch (step) {
    case 'notifying':
      return 'オーナーに、知らせのメールを送っています。送れてから 30 日たつと、オーナーになれます。';
    case 'waiting':
      return `${date}から、オーナーになれます。`;
    case 'ready':
      return `オーナーになれます。${date}を過ぎると、もう一度、申し出るところからになります。`;
    case 'cancelled':
      return at === null
        ? 'オーナーが開いたので、取りやめになりました。もう一度申し出られます。'
        : `オーナーが開いたので、取りやめになりました。${date}から、もう一度申し出られます。`;
    case 'unsent':
      return 'オーナーに知らせを送れませんでした。もう一度申し出てください。';
    case 'expired':
      return '期限が切れました。もう一度申し出てください。';
  }
}

/** 鍵を配る相手。名札と、オーナーが名簿に書いた名前を並べ、サーバーが人を混ぜても、人が気づけるようにする */
function Recipients({
  household,
  successor: { people },
  showsAgents,
}: {
  household: Household;
  successor: Successor;
  showsAgents: boolean;
}) {
  const { members } = household;
  return (
    <section>
      <h2 className="subheading">見られる人</h2>
      <ul className="rows">
        {members.map((member) => {
          const { accountId, isSelf, role, joinedAt } = member;
          const listed = people.find((person) => person.accountId === accountId);
          return (
            <li key={accountId}>
              <div>
                <strong>
                  {member.name ?? UNKNOWN_NAME}
                  {isSelf && '（あなた）'}
                </strong>
                <span>
                  {ROLE_NAMES[role]}
                  {showsAgents &&
                    `・エージェント${canUseAgents(household, member) ? '可' : '不可'}`}
                  ・{dateText(joinedAt)}に参加
                </span>
                {!listed?.isListed ? (
                  <span className="problem">
                    オーナーの名簿にいないので、この人がいる間は、オーナーになれません
                  </span>
                ) : role === 'manager' ? (
                  <ConfirmedName member={member} members={members} />
                ) : (
                  !isSelf &&
                  (listed.name === null ? (
                    <span className="problem">オーナーが確かめた名前がありません</span>
                  ) : (
                    <span className={listed.name === member.name ? undefined : 'confirmed-name'}>
                      オーナーが確かめた名前：{listed.name}
                    </span>
                  ))
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="caution">抜けた人や、招いただけの人がいたら、進めないでください。</p>
    </section>
  );
}
