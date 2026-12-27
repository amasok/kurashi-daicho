import {
  canInHousehold,
  MAX_HOUSEHOLD_INVITES,
  MAX_HOUSEHOLD_MEMBERS,
} from '@torisetsu/domain/household';
import { type ReactNode, useEffect } from 'react';
import type { Household, HouseholdState, Invite, Notice } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import { KEY_NOTES, timeText, UNKNOWN_NAME } from './messages.ts';
import { INVITE_PATH, JOIN_PATH, NEW_PATH } from './navigation.ts';
import { BackBar, ConfirmButton, Heading, Icon, ProblemText } from './parts.tsx';

const DONE = {
  create: '家族を作りました。「家族に招く」から、ほかの人を招けます。',
  join: '参加を申し込みました。管理者が認めると、家族のものが見えます。',
  approve: '参加を認めました。',
};

/** 一覧などの上に出す、してほしいこと */
export function HouseholdBar({
  state: { list },
  hidden,
  action,
}: {
  state: HouseholdState;
  hidden: boolean;
  action: (text: string) => ReactNode;
}) {
  const household = typeof list === 'object' ? list.household : null;
  const isAsked = household?.invites.some(({ requestedAt }) => requestedAt !== null) ?? false;
  const text =
    household?.keys === 'locked'
      ? '家族の鍵を開くと、家族のものが見えます'
      : household && household.keys !== 'open'
        ? '家族の鍵を確かめられません'
        : isAsked
          ? '参加の申し込みがあります'
          : null;
  return (
    <div role="status">
      {!hidden && text && (
        <div className="connection">
          <p>{text}</p>
          {action('見る')}
        </div>
      )}
    </div>
  );
}

/** 設定の「家族」 */
export function HouseholdScreen({
  goTo,
  ...props
}: ScreenProps & { goTo: (path: string) => void }) {
  const { households, state, blocked, onBack } = props;
  const { list, done, problem } = state;
  const known = typeof list === 'object' ? list : null;
  const household = known?.household ?? null;
  const go = (path: string) => () => {
    if (blocked) return;
    households.dismiss();
    goTo(path);
  };
  return (
    <>
      <BackBar title={<Heading>家族</Heading>} onBack={onBack} />
      <main className="column screen">
        <div role="status">{done && <p className="note">{DONE[done]}</p>}</div>
        {blocked && <p className="note">{blocked}</p>}
        <ProblemText problem={problem} />
        {household ? (
          <Joined {...props} household={household} />
        ) : known && done !== 'create' ? (
          <>
            {known.waiting ? (
              done !== 'join' && (
                <p className="note">
                  参加を申し込んでいます。管理者が認めると、家族のものが見えます。長く待つときは、管理者に確かめてください。
                </p>
              )
            ) : (
              <p className="text">
                家族を作って招くと、製品や説明書を一緒に見たり、直したりできます。
              </p>
            )}
            {known.enabled && (
              <div className="stack">
                {/* 断られたことは分からないので、待っている間も、ほかの道を選べるようにする */}
                <button
                  type="button"
                  className={known.waiting ? 'button' : 'button button-main'}
                  aria-disabled={blocked !== null}
                  onClick={go(NEW_PATH)}
                >
                  <Icon name="add" />
                  家族を作る
                </button>
                <button
                  type="button"
                  className="button"
                  aria-disabled={blocked !== null}
                  onClick={go(JOIN_PATH)}
                >
                  招待のリンクを貼る
                </button>
              </div>
            )}
          </>
        ) : (
          !blocked && (
            <p className="text">
              {list === 'failed' ? 'いまは確かめられません。' : '確かめています。'}
            </p>
          )
        )}
        {known?.enabled && household && canInHousehold(household.role, 'invite') && (
          <InviteButton
            household={household}
            disabled={blocked !== null}
            onInvite={go(INVITE_PATH)}
          />
        )}
      </main>
    </>
  );
}

function Joined({
  households,
  blocked,
  busy,
  onSubmit,
  household,
}: ScreenProps & { household: Household }) {
  const { name, keys, members, invites, notices, role } = household;
  const submit = (change: Parameters<typeof onSubmit>[0]) => () => {
    if (busy || blocked) return;
    households.prepare({});
    onSubmit(change);
  };
  const canApprove = canInHousehold(role, 'approve');
  return (
    <>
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
              家族の鍵を開く
            </button>
          )}
        </div>
      )}
      {canApprove &&
        invites.map(
          ({ id, requestedAt }) =>
            requestedAt !== null && (
              <section key={id} className="caution">
                <h2 className="subheading">参加の申し込みがあります</h2>
                <p>{timeText(requestedAt)} に届きました。だれかを確かめてから、認めてください。</p>
                <button
                  type="button"
                  className="button"
                  aria-disabled={busy || blocked !== null}
                  onClick={submit({ kind: 'review', inviteId: id })}
                >
                  申し込みを見る
                </button>
              </section>
            ),
        )}
      <section>
        <h2 className="subheading">
          {name ?? (keys === 'locked' ? 'メンバー' : '名前を開けない家族')}
        </h2>
        <ul className="rows">
          {members.map((member) => (
            <li key={member.accountId}>
              <div>
                <strong>{member.name ?? UNKNOWN_NAME}</strong>
                <span>
                  {[member.role === 'manager' && '管理者', member.isSelf && 'あなた']
                    .filter(Boolean)
                    .join('、') || 'メンバー'}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>
      {canInHousehold(role, 'invite') && invites.length > 0 && (
        <Invites households={households} invites={invites} disabled={blocked !== null} />
      )}
      <Notices households={households} notices={notices} />
    </>
  );
}

function Invites({
  households,
  invites,
  disabled,
}: {
  households: ScreenProps['households'];
  invites: readonly Invite[];
  disabled: boolean;
}) {
  return (
    <section>
      <h2 className="subheading">招待</h2>
      <ul className="agents">
        {invites.map(({ id, expiresAt, requestedAt }) => (
          <li key={id}>
            <p>
              <strong>
                {requestedAt === null ? 'まだ使われていません' : '申し込みがあります'}
              </strong>
            </p>
            <p>期限：{timeText(expiresAt)}</p>
            <ConfirmButton
              label="取り消す"
              name={`${timeText(expiresAt)}までの招待を取り消す`}
              question="このリンクは、すぐに使えなくなります。"
              confirm="取り消す"
              disabled={disabled}
              action={() => households.cancel(id)}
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
    return <p className="text">家族は {MAX_HOUSEHOLD_MEMBERS} 人までなので、もう招けません。</p>;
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
      className="button button-main push-down"
      aria-disabled={disabled}
      onClick={onInvite}
    >
      <Icon name="invite" />
      家族に招く
    </button>
  );
}
