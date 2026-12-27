import { canInHousehold, MAX_HOUSEHOLD_MEMBERS } from '@torisetsu/domain/household';
import { type ReactNode, useEffect } from 'react';
import type { Households } from '../application/household.ts';
import type {
  Household,
  HouseholdState,
  Invite,
  KeyState,
  Member,
  Notice,
} from '../application/state.ts';
import { AgentSection, canUseAgents } from './agent-settings.tsx';
import { HandoverNote, ReturnedOwner } from './handover.tsx';
import type { ScreenProps } from './household-screens.tsx';
import {
  dateText,
  departedText,
  KEY_NOTES,
  namesText,
  noticeText,
  ownerText,
  PERSONAL_TITLE,
  ROLE_NAMES,
  timeText,
  UNCONFIRMED,
  UNKNOWN_NAME,
  vaultTitle,
  viewOnlyText,
} from './messages.ts';
import {
  handoverPath,
  memberPath,
  namesPath,
  receivedPath,
  rotatePath,
  vaultPath,
} from './navigation.ts';
import { BackBar, ConfirmButton, Heading, Icon, ProblemText } from './parts.tsx';

/** できたことの文 */
function doneText({ kind, people }: NonNullable<HouseholdState['done']>): string {
  switch (kind) {
    case 'create':
      return '保管庫を作りました。「人を招く」から、ほかの人を招けます。';
    case 'approve':
      return '参加を認めました。';
    case 'invite-by-name':
      return `${namesText(people)}を招きました。本人が受けると見えます。`;
    case 'accept':
      return '参加しました。';
    case 'raise':
      return 'できることを変えました。';
    case 'allow-agents':
      return 'エージェントの設定を変えました。';
    case 'rotate':
      return people.length > 0
        ? `${namesText(people)}を外しました。鍵も新しくしました。`
        : '鍵を新しくしました。';
    case 'take-over':
      return '引き受けました。いまのオーナーがもう一度確かめると替わります。';
    case 'hand-over':
      return `オーナーを${namesText(people)}に替えました。あなたは「編集できる」人として残っています。`;
    default:
      return '';
  }
}

/** 確かめられないのではなく、することがはっきりしているもの */
const SETTLED: readonly KeyState[] = ['open', 'locked', 'check', 'checking'];

/** 「○○さんが抜けました。」。印だけが付いていて、だれかが分からなければ空 */
const leftText = ({ left }: Household): string =>
  left.length > 0 ? `${namesText(left)}が抜けました。` : '';

/** もう入っていない保管庫の知らせ。閉じるまで出す */
export function DepartedBar({
  households,
  state: { departed },
}: {
  households: Households;
  state: HouseholdState;
}) {
  return (
    <div role="status">
      {departed.length > 0 && (
        <div className="connection">
          <p>
            {departed.map((departure) => (
              <span key={departure.id} className="departed">
                {departedText(departure)}
              </span>
            ))}
          </p>
          <button type="button" className="button" onClick={households.dismissDeparted}>
            閉じる
          </button>
        </div>
      )}
    </div>
  );
}

/** 一覧などの上に出す、してほしいこと。いちばん先にしてほしい 1 つだけを出す */
export function HouseholdBar({
  state: { list },
  hidden,
  action,
}: {
  state: HouseholdState;
  hidden: boolean;
  /** 保管庫の画面へのリンク */
  action: (path: string, text: string) => ReactNode;
}) {
  const households = typeof list === 'object' ? list.households : [];
  const locked = households.find(({ keys }) => keys === 'locked');
  const checked = households.find(({ keys }) => keys === 'check');
  const waiting = households.find(({ keys }) => keys === 'checking');
  const doubted = households.find(({ keys }) => !SETTLED.includes(keys));
  const stale = households.find(({ role, needsNewKey }) => role === 'manager' && needsNewKey);
  const received = typeof list === 'object' ? list.received[0] : undefined;
  // 答える番の人にだけ
  const handed = households.find(
    ({ keys, role, handover }) => keys === 'open' && handover?.isAccepted === (role === 'manager'),
  );
  const asked = households.find(({ invites }) => invites.some((it) => it.requestedAt !== null));
  // 鍵がおかしいままの保管庫があっても、期限のある申し込みを隠さない
  const urgent = locked ?? checked ?? asked ?? handed;
  const shown = urgent ?? stale ?? doubted ?? waiting;
  const text = locked
    ? '共有の保管庫の鍵を開くと、中のものが見えます'
    : checked
      ? `${vaultTitle(checked)}の人を、確かめ直してください`
      : asked
        ? `${vaultTitle(asked)}に、参加の申し込みがあります`
        : handed
          ? handed.role === 'manager'
            ? `${namesText([handed.handover?.name ?? null])}が、オーナーを引き受けました`
            : `${vaultTitle(handed)}のオーナーを、譲り受けてほしいと頼まれています`
          : stale
            ? `${leftText(stale)}鍵を入れ替えてください`
            : doubted
              ? `${vaultTitle(doubted)}の鍵を確かめられません`
              : waiting && `${vaultTitle(waiting)}は、オーナーの確かめを待っています`;
  if (!hidden && !urgent && received) {
    return (
      <div role="status">
        <div className="connection">
          <p>招待が届いています</p>
          {action(receivedPath(received.household), '見る')}
        </div>
      </div>
    );
  }
  return (
    <div role="status">
      {!hidden && shown && (
        <div className="connection">
          <p>{text}</p>
          {action(vaultPath(shown.id), '見る')}
        </div>
      )}
    </div>
  );
}

/** 自分だけの保管庫 */
export function PersonalScreen({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  return (
    <>
      <BackBar title={<Heading>{PERSONAL_TITLE}</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="note">
          あなただけが見られます。ほかの人は招けません。一緒に使うものは、共有の保管庫に入れます。
        </p>
        {children}
      </main>
    </>
  );
}

/** まだ聞けていないか、入っていない保管庫 */
export function MissingScreen({
  state,
  blocked,
  onBack,
  isWaiting,
}: ScreenProps & { isWaiting: boolean }) {
  return (
    <>
      <BackBar title={<Heading>保管庫</Heading>} onBack={onBack} />
      <main className="column screen">
        <p role="status" className={blocked && isWaiting ? 'note' : 'text'}>
          {!isWaiting
            ? 'この保管庫は見つかりません。入っている保管庫は、設定に並んでいます。'
            : (blocked ??
              (state.list === 'failed' ? 'いまは確かめられません。' : '確かめています。'))}
        </p>
      </main>
    </>
  );
}

/** 共有の保管庫。人と、できることと、入っているもの */
export function HouseholdScreen({
  household,
  canInvite,
  unsent,
  toUnsent,
  showsAgents,
  agentNote,
  onOpen,
  onInvite,
  children,
  ...props
}: ScreenProps & {
  household: Household;
  canInvite: boolean;
  /** この保管庫の、まだ送っていない変更の数 */
  unsent: number;
  /** まだ送っていない変更の画面へのリンク */
  toUnsent: ReactNode;
  showsAgents: boolean;
  /** エージェントに使わせてよい人に出す、つなぎ方 */
  agentNote: ReactNode;
  /** この保管庫の、先の画面へ移る */
  onOpen: (path: string) => void;
  onInvite: () => void;
  /** 入っているもの */
  children: ReactNode;
}) {
  const { households, state, blocked, busy, onBack, onSubmit } = props;
  const { done, problem, notices } = state;
  const { id, keys, members, invites, invited, role, needsNewKey } = household;
  const isOwner = role === 'manager';
  const owner = ownerText(household);
  useEffect(() => {
    households.watch(id);
    return () => {
      households.watch(null);
    };
  }, [households, id]);
  const submit = (change: Parameters<typeof onSubmit>[0]) => () => {
    if (busy || blocked) return;
    households.prepare({});
    onSubmit(change);
  };
  return (
    <>
      <BackBar title={<Heading>{vaultTitle(household)}</Heading>} onBack={onBack} />
      <main className="column screen">
        <div role="status">
          {done?.household === id && done.kind !== 'join' && (
            <p className="note">{doneText(done)}</p>
          )}
        </div>
        {blocked && <p className="note">{blocked}</p>}
        <ProblemText problem={problem} />
        {keys !== 'open' && (
          <div className="note stack">
            <p>{KEY_NOTES[keys]}</p>
            {keys === 'locked' && (
              <button
                type="button"
                className="button button-main"
                aria-disabled={busy || blocked !== null}
                onClick={submit({ kind: 'open' })}
              >
                共有の保管庫を開く
              </button>
            )}
            {keys === 'check' && (
              <button
                type="button"
                className="button button-main"
                onClick={() => {
                  onOpen(rotatePath(id));
                }}
              >
                人を確かめ直す
              </button>
            )}
          </div>
        )}
        {keys === 'owner-returned' && <ReturnedOwner {...props} household={household} />}
        {owner && <p className="note">{owner}</p>}
        {keys === 'open' && (
          <HandoverNote
            household={household}
            onOpen={(accountId) => {
              onOpen(handoverPath(id, accountId));
            }}
          />
        )}
        {keys === 'open' && role === 'view' && <p className="note">{viewOnlyText(household)}</p>}
        {isOwner && needsNewKey && keys === 'open' && (
          <section className="caution">
            <p>
              <strong>{leftText(household)}鍵を入れ替えてください。</strong>
              <br />
              入れ替えると、もう入っていない人は、これから入れるものを開けません。それまでも、いつもどおり使えます。
            </p>
            <button
              type="button"
              className="button"
              onClick={() => {
                onOpen(rotatePath(id));
              }}
            >
              鍵を入れ替える
            </button>
          </section>
        )}
        {canInHousehold(role, 'approve') &&
          invites.map(
            (invite) =>
              invite.requestedAt !== null && (
                <section key={invite.id} className="caution">
                  <h2 className="subheading">参加の申し込みがあります</h2>
                  <p>
                    {timeText(invite.requestedAt)}{' '}
                    に届きました。だれかを確かめてから、認めてください。
                  </p>
                  <button
                    type="button"
                    className="button"
                    aria-disabled={busy || blocked !== null}
                    onClick={submit({ kind: 'review', household: id, inviteId: invite.id })}
                  >
                    申し込みを見る
                  </button>
                </section>
              ),
          )}
        {/* 鍵を開くまでは、名前が分からない */}
        {keys !== 'locked' && (
          <section>
            <div className="section-head">
              <h2 className="subheading">見られる人</h2>
              {keys === 'open' && (
                <button
                  type="button"
                  className="text-link"
                  onClick={() => {
                    onOpen(namesPath(id));
                  }}
                >
                  名前を変える
                </button>
              )}
            </div>
            <ul className="rows">
              {members.map((member) => (
                <li key={member.accountId}>
                  {isOwner && keys === 'open' && !member.isSelf ? (
                    <button
                      type="button"
                      className="row-open"
                      onClick={() => {
                        onOpen(memberPath(id, member.accountId));
                      }}
                    >
                      <MemberText {...{ member, household, showsAgents }} />
                      <Icon name="forward" size={20} />
                    </button>
                  ) : (
                    <MemberText {...{ member, household, showsAgents }} />
                  )}
                </li>
              ))}
              {invited.map((guest) => (
                <li key={guest.id}>
                  <button
                    type="button"
                    className="row-open"
                    onClick={() => {
                      onOpen(memberPath(id, guest.accountId));
                    }}
                  >
                    <div>
                      <strong>{guest.name ?? UNKNOWN_NAME}</strong>
                      <span>招待中。本人が受けると見えます</span>
                    </div>
                    <Icon name="forward" size={20} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {canInvite && (
          <InviteButton household={household} disabled={blocked !== null} onInvite={onInvite} />
        )}
        {canInHousehold(role, 'invite') && invites.length > 0 && (
          <Invites
            households={households}
            household={id}
            invites={invites}
            disabled={blocked !== null}
          />
        )}
        {showsAgents && keys === 'open' && (
          <AgentSection {...{ households, blocked, busy, onSubmit, household }} note={agentNote} />
        )}
        {children}
        {notices?.household === id && <Notices households={households} notices={notices.found} />}
        {isOwner ? (
          <Disband
            isAlone={members.length === 1}
            disabled={busy || blocked !== null}
            onDisband={submit({ kind: 'disband', household: id })}
          />
        ) : (
          <Quit {...props} household={household} unsent={unsent} toUnsent={toUnsent} />
        )}
      </main>
    </>
  );
}

function MemberText({
  member,
  household,
  showsAgents,
}: {
  member: Member;
  household: Household;
  showsAgents: boolean;
}) {
  return (
    <div>
      <strong>
        {member.name ?? UNKNOWN_NAME}
        {member.isSelf && '（あなた）'}
      </strong>
      <span>
        {ROLE_NAMES[member.role]}
        {showsAgents && `・エージェント${canUseAgents(household, member) ? '可' : '不可'}`}
        {isNameShared(member, household.members) && `・${dateText(member.joinedAt)}に参加`}
      </span>
      {member.confirmed !== 'yes' && (
        <span className="problem">{UNCONFIRMED[member.confirmed]}</span>
      )}
    </div>
  );
}

/** 保管庫をなくす。オーナーは、ほかの人を外してからでないと、なくせない */
function Disband({
  isAlone,
  disabled,
  onDisband,
}: {
  isAlone: boolean;
  disabled: boolean;
  onDisband: () => void;
}) {
  return (
    <section className="stack">
      <h2 className="subheading">保管庫をなくす</h2>
      <p className="text">
        なくせるのは、ほかの人がいなくて、中身が空のときだけです。「消したもの」も一緒に消え、もう戻せません。
      </p>
      {isAlone && (
        <ConfirmButton
          label="保管庫をなくす"
          name="保管庫をなくす"
          question="保管庫と、「消したもの」を、完全に消します。元に戻せません。"
          confirm="なくす"
          disabled={disabled}
          action={() => {
            onDisband();
            return Promise.resolve(null);
          }}
        />
      )}
    </section>
  );
}

/** 抜ける。送っていない変更は、抜けると送れないので、先に決めてもらう */
function Quit({
  households,
  blocked,
  onBack,
  household: { id },
  unsent,
  toUnsent,
}: ScreenProps & { household: Household; unsent: number; toUnsent: ReactNode }) {
  return (
    <section className="stack">
      <h2 className="subheading">この保管庫から抜ける</h2>
      <p className="text">
        入れたものは保管庫に残ります。持っていくものは、先に移してください。抜けると、中のものは見えなくなります。
      </p>
      {unsent > 0 ? (
        <p className="note">
          この保管庫に、まだ送っていない変更が {unsent}{' '}
          件あります。先に、送るか捨てるかを決めてください。{toUnsent}
        </p>
      ) : (
        <ConfirmButton
          label="抜ける"
          name="この保管庫から抜ける"
          question="抜けると、もう一度入るには、オーナーに招いてもらいます。"
          confirm="抜ける"
          disabled={blocked !== null}
          action={async () => {
            const problem = await households.quit(id);
            if (!problem) onBack();
            return problem;
          }}
        />
      )}
    </section>
  );
}

/** 同じ名前の人がいると、だれのことか分からない */
const isNameShared = ({ accountId, name }: Member, members: readonly Member[]): boolean =>
  members.some((other) => other.accountId !== accountId && other.name === name);

function Invites({
  households,
  household,
  invites,
  disabled,
}: {
  households: ScreenProps['households'];
  household: string;
  invites: readonly Invite[];
  disabled: boolean;
}) {
  return (
    <section>
      <h2 className="subheading">招待</h2>
      <ul className="agents">
        {invites.map(({ id, role, expiresAt, requestedAt }) => (
          <li key={id}>
            <p>
              <strong>
                {requestedAt === null ? 'まだ使われていません' : '申し込みがあります'}
              </strong>
            </p>
            <p>できること：{ROLE_NAMES[role]}</p>
            <p>期限：{timeText(expiresAt)}</p>
            <ConfirmButton
              label="取り消す"
              name={`${timeText(expiresAt)}までの招待を取り消す`}
              question="このリンクは、すぐに使えなくなります。"
              confirm="取り消す"
              disabled={disabled}
              action={() => households.cancel(household, id)}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Notices({
  households,
  notices,
}: {
  households: ScreenProps['households'];
  notices: readonly Notice[];
}) {
  const latest = notices[0]?.createdAt;
  useEffect(() => {
    if (latest !== undefined) void households.markSeen();
  }, [households, latest]);
  if (notices.length === 0) return null;
  return (
    <section>
      <h2 className="subheading">知らせ</h2>
      <ul className="rows">
        {notices.map((notice) => (
          <li key={notice.id}>
            <div>
              <strong>{noticeText(notice)}</strong>
              <span>
                {timeText(notice.createdAt)}
                {notice.isNew && '（新しい知らせ）'}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function InviteButton({
  household: { members, invited, keys },
  disabled,
  onInvite,
}: {
  household: Household;
  disabled: boolean;
  onInvite: () => void;
}) {
  if (keys !== 'open') return null;
  if (members.length + invited.length >= MAX_HOUSEHOLD_MEMBERS) {
    return (
      <p className="text">
        1 つの保管庫は{invited.length > 0 && '、招待中の人も入れて'} {MAX_HOUSEHOLD_MEMBERS}{' '}
        人までなので、もう招けません。
      </p>
    );
  }
  return (
    <button
      type="button"
      className="button button-main"
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onInvite();
      }}
    >
      <Icon name="add" />
      人を招く
    </button>
  );
}
