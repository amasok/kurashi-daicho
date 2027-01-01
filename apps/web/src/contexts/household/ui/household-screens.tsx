import { canInHousehold } from '@torisetsu/domain/household';
import { type ReactNode, useEffect } from 'react';
import type { Connection, HouseholdChange } from '../../identity/index.ts';
import type { Households } from '../application/household.ts';
import type { HouseholdState } from '../application/state.ts';
import { NewHouseholdScreen } from './create.tsx';
import { InvitedScreen, ReceivedScreen } from './direct-invite.tsx';
import { HouseholdScreen, MissingScreen, PersonalScreen } from './household.tsx';
import { InviteMadeScreen, InviteScreen } from './invite.tsx';
import { JoinScreen } from './join.tsx';
import { BLOCKED, READ_ONLY } from './messages.ts';
import { handoverPath, invitePath, rotatePath, vaultPath, vaultRouteOf } from './navigation.ts';
import type { OwnerScreensProps } from './owner-screens.tsx';
import { MemberScreen, NamesScreen } from './people.tsx';
import { ReviewScreen } from './review.tsx';
import { RotateScreen } from './rotate.tsx';
import { SendingScreen } from './sending.tsx';

/** どの画面も受け取るもの */
export interface ScreenProps {
  readonly households: Households;
  readonly state: HouseholdState;
  /** いまは変えられない理由。変えられるなら null */
  readonly blocked: string | null;
  /** 鍵を開く画面へ移っている */
  readonly busy: boolean;
  readonly onBack: () => void;
  /** 鍵を開いてもらってから行う */
  readonly onSubmit: (change: HouseholdChange) => void;
}

/**
 * 保管庫への入口を出すか。機能が切で、共有の保管庫とのつながりが何もなければ出さない
 * @param hasKeys この端末に、共有の保管庫の鍵か、申し込んだときの鍵がある。まだ聞けていないときの手がかりにする
 */
export const showsVaults = ({ list, sending }: HouseholdState, hasKeys: boolean): boolean =>
  sending !== null ||
  (typeof list === 'object'
    ? list.enabled || list.households.length > 0 || list.waiting > 0 || list.received.length > 0
    : hasKeys);

const SETTINGS_PATH = '/settings';

/** 設定の「保管庫」から先 */
export function HouseholdScreens({
  households,
  state,
  path,
  personalId,
  connection,
  writable,
  busy,
  linkOf,
  goTo,
  onSubmit,
  contents,
  unsentOf,
  toUnsent,
  usesAgents,
  agentNoteOf,
  personalAgents,
  toPeople,
  ownerScreens,
}: {
  households: Households;
  state: HouseholdState;
  path: string;
  /** 自分だけの保管庫の ID */
  personalId: string | undefined;
  connection: Connection;
  /** 付け戻しで切り離されたアカウントでは、変えられない */
  writable: boolean;
  busy: boolean;
  linkOf: (secret: string) => string;
  goTo: (path: string, options?: { replace?: boolean }) => void;
  onSubmit: (change: HouseholdChange) => void;
  /** 保管庫に入っているもの */
  contents: (vaultId: string) => ReactNode;
  /** その保管庫の、まだ送っていない変更の数 */
  unsentOf: (vaultId: string) => number;
  toUnsent: ReactNode;
  /** エージェントの機能が入っているか。切でも、許してある保管庫では止められる */
  usesAgents: boolean;
  /** その保管庫を使うエージェントの、つなぎ方 */
  agentNoteOf: (vaultId: string) => ReactNode;
  /** 自分だけの保管庫の、エージェントの設定 */
  personalAgents: ReactNode;
  /** 運営者なら、「使える人」への道。ほかの人では null */
  toPeople: ReactNode;
  /** オーナーが替わることの画面。別の塊から読む */
  ownerScreens: (props: OwnerScreensProps) => ReactNode;
}) {
  const { list, sending, invite, review, received, done } = state;
  // できたら、その保管庫の画面へ。申し込んだだけの保管庫は、まだ見えないので、その場で伝える
  const reached = done && done.kind !== 'join' && done.kind !== 'disband' ? done.household : null;
  const isDisbanded = done?.kind === 'disband';
  useEffect(() => {
    if (reached !== null) goTo(vaultPath(reached), { replace: true });
    else if (isDisbanded) goTo(SETTINGS_PATH, { replace: true });
  }, [reached, isDisbanded, goTo]);
  const backTo = (to: string) => () => {
    households.dismiss();
    goTo(to, { replace: true });
  };
  const common = {
    ...{ households, state, busy, onSubmit },
    blocked: writable ? BLOCKED[connection] : READ_ONLY,
    onBack: backTo(SETTINGS_PATH),
  };
  if (sending) {
    const { kind, household } = sending;
    const isInside = !['create', 'join', 'accept'].includes(kind);
    return (
      <SendingScreen
        key={sending.step}
        households={households}
        sending={sending}
        onGiveUp={() => {
          households.giveUp();
          goTo(isInside ? vaultPath(household) : SETTINGS_PATH, { replace: true });
        }}
      />
    );
  }
  if (invite) {
    return (
      <InviteMadeScreen link={linkOf(invite.secret)} onDone={backTo(vaultPath(invite.household))} />
    );
  }
  if (review) {
    return (
      <ReviewScreen {...common} onBack={backTo(vaultPath(review.household))} review={review} />
    );
  }
  const route = vaultRouteOf(path);
  const known = typeof list === 'object' ? list : null;
  const invitedTo = received?.household ?? (route?.screen === 'received' ? route.household : null);
  // 開いた招待は、読み直すまで手元にあるので、一覧から先に消えていても出す
  if (invitedTo !== null && reached === null && known) {
    return (
      <ReceivedScreen
        {...common}
        key={invitedTo}
        invite={known.received.find(({ household }) => household === invitedTo)}
      />
    );
  }
  if (route?.screen === 'join') return <JoinScreen {...common} />;
  if (route?.screen === 'new' && known?.enabled && reached === null) {
    return <NewHouseholdScreen {...common} />;
  }
  const id = reached ?? (route && 'id' in route ? route.id : null);
  if (id !== null && id === personalId) {
    return (
      <PersonalScreen onBack={common.onBack}>
        {personalAgents}
        {contents(id)}
      </PersonalScreen>
    );
  }
  const household = known?.households.find((joined) => joined.id === id);
  if (!household) {
    return <MissingScreen {...common} isWaiting={known === null || reached !== null} />;
  }
  const canInvite = known?.enabled === true && canInHousehold(household.role, 'invite');
  if (route?.screen === 'invite' && canInvite && reached === null) {
    return (
      <InviteScreen
        {...common}
        household={household}
        toPeople={toPeople}
        onBack={backTo(vaultPath(household.id))}
      />
    );
  }
  const isManager = household.role === 'manager';
  const inside = {
    ...{ ...common, household },
    onBack: backTo(vaultPath(household.id)),
  };
  const enabled = known?.enabled === true;
  const showsAgents = usesAgents || household.agentAccess;
  const ownerScreen = (view: OwnerScreensProps['view']) =>
    ownerScreens({
      ...{ ...inside, view, enabled, showsAgents },
      onEnded: () => {
        goTo(vaultPath(household.id), { replace: true });
      },
    });
  if (reached === null && route) {
    if (route.screen === 'key' && isManager && ['open', 'check'].includes(household.keys)) {
      return <RotateScreen {...inside} key={household.id} />;
    }
    if (route.screen === 'names' && household.keys === 'open') {
      return <NamesScreen {...inside} key={household.id} />;
    }
    const member =
      route.screen === 'person' && isManager && household.keys === 'open'
        ? household.members.find(
            ({ accountId, isSelf }) => accountId === route.accountId && !isSelf,
          )
        : undefined;
    const guest =
      route.screen === 'person' && isManager
        ? household.invited.find(({ accountId }) => accountId === route.accountId)
        : undefined;
    const { handover } = household;
    if (route.screen === 'handover' && household.keys === 'open') {
      const heir = household.members.find(({ accountId }) => accountId === route.accountId);
      if (isManager && heir && !heir.isSelf) {
        return ownerScreen({ screen: 'hand-over', member: heir });
      }
      if (heir?.isSelf && handover?.accountId === heir.accountId) {
        return ownerScreen({ screen: 'take-over', handover });
      }
    }
    if (route.screen === 'successor' && isManager && household.keys === 'open') {
      return ownerScreen({ screen: 'successor' });
    }
    const { successor } = household;
    if (route.screen === 'takeover' && !isManager && successor?.isSelf) {
      return ownerScreen({ screen: 'takeover', successor });
    }
    if (guest) {
      return (
        <InvitedScreen
          {...inside}
          key={guest.id}
          invited={guest}
          onReplaceKey={() => {
            goTo(rotatePath(household.id), { replace: true });
          }}
          onMissed={() => {
            goTo(vaultPath(household.id), { replace: true });
          }}
        />
      );
    }
    if (member) {
      return (
        <MemberScreen
          {...inside}
          key={member.accountId}
          member={member}
          showsAgents={showsAgents}
          onHandOver={() => {
            households.dismiss();
            goTo(handoverPath(household.id, member.accountId));
          }}
          onRemove={() => {
            households.dismiss();
            households.prepare({ choices: { [member.accountId]: 'remove' } });
            goTo(rotatePath(household.id));
          }}
        />
      );
    }
  }
  return (
    <HouseholdScreen
      {...common}
      key={household.id}
      household={household}
      canInvite={canInvite}
      unsent={unsentOf(household.id)}
      toUnsent={toUnsent}
      showsAgents={showsAgents}
      enabled={enabled}
      agentNote={agentNoteOf(household.id)}
      onOpen={(to) => {
        households.dismiss();
        households.prepare({ choices: {} });
        goTo(to);
      }}
      onInvite={() => {
        households.dismiss();
        goTo(invitePath(household.id));
      }}
    >
      {contents(household.id)}
    </HouseholdScreen>
  );
}
