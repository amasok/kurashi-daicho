import {
  canInHousehold,
  MAX_HOUSEHOLD_INVITES,
  MAX_HOUSEHOLD_MEMBERS,
} from '@torisetsu/domain/household';
import { type ReactNode, useEffect } from 'react';
import type { Household, HouseholdState, Invite, Member, Notice } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import {
  dateText,
  KEY_NOTES,
  PERSONAL_NAME,
  ROLE_NAMES,
  timeText,
  UNKNOWN_NAME,
  vaultTitle,
} from './messages.ts';
import { vaultPath } from './navigation.ts';
import { BackBar, ConfirmButton, Heading, Icon, ProblemText } from './parts.tsx';

const DONE = {
  create: '保管庫を作りました。「人を招く」から、ほかの人を招けます。',
  approve: '参加を認めました。',
};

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
  const doubted = households.find(({ keys }) => keys !== 'open');
  const asked = households.find(({ invites }) => invites.some((it) => it.requestedAt !== null));
  // 鍵がおかしいままの保管庫があっても、期限のある申し込みを隠さない
  const shown = locked ?? asked ?? doubted;
  const text = locked
    ? '共有の保管庫の鍵を開くと、中のものが見えます'
    : asked
      ? `${vaultTitle(asked)}に、参加の申し込みがあります`
      : doubted && `${vaultTitle(doubted)}の鍵を確かめられません`;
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
      <BackBar title={<Heading>{vaultTitle({ name: PERSONAL_NAME })}</Heading>} onBack={onBack} />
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
  onInvite,
  children,
  ...props
}: ScreenProps & {
  household: Household;
  canInvite: boolean;
  onInvite: () => void;
  /** 入っているもの */
  children: ReactNode;
}) {
  const { households, state, blocked, busy, onBack, onSubmit } = props;
  const { done, problem, notices } = state;
  const { id, keys, members, invites, role } = household;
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
            <p className="note">{DONE[done.kind]}</p>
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
          </div>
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
            <h2 className="subheading">見られる人</h2>
            <ul className="rows">
              {members.map((member) => (
                <li key={member.accountId}>
                  <div>
                    <strong>
                      {member.name ?? UNKNOWN_NAME}
                      {member.isSelf && '（あなた）'}
                    </strong>
                    <span>
                      {ROLE_NAMES[member.role]}
                      {isNameShared(member, members) && `・${dateText(member.joinedAt)}に参加`}
                    </span>
                  </div>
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
        {children}
        {notices?.household === id && <Notices households={households} notices={notices.found} />}
      </main>
    </>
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
        {notices.map(({ id, name, createdAt, isNew }) => (
          <li key={id}>
            <div>
              <strong>{name ?? UNKNOWN_NAME}さんが参加しました</strong>
              <span>
                {timeText(createdAt)}
                {isNew && '（新しい知らせ）'}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function InviteButton({
  household: { members, invites, keys },
  disabled,
  onInvite,
}: {
  household: Household;
  disabled: boolean;
  onInvite: () => void;
}) {
  if (keys !== 'open') return null;
  if (members.length >= MAX_HOUSEHOLD_MEMBERS) {
    return (
      <p className="text">1 つの保管庫は {MAX_HOUSEHOLD_MEMBERS} 人までなので、もう招けません。</p>
    );
  }
  if (invites.length >= MAX_HOUSEHOLD_INVITES) {
    return (
      <p className="text">
        招待は、同時に {MAX_HOUSEHOLD_INVITES}{' '}
        つまでです。新しく招くには、使わない招待を取り消してください。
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
