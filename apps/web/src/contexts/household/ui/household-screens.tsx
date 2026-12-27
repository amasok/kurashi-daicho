import { canInHousehold } from '@torisetsu/domain/household';
import { type ReactNode, useEffect } from 'react';
import type { Connection, HouseholdChange } from '../../identity/index.ts';
import type { Households } from '../application/household.ts';
import type { HouseholdState } from '../application/state.ts';
import { NewHouseholdScreen } from './create.tsx';
import { HouseholdScreen, MissingScreen, PersonalScreen } from './household.tsx';
import { InviteMadeScreen, InviteScreen } from './invite.tsx';
import { JoinScreen } from './join.tsx';
import { BLOCKED, READ_ONLY } from './messages.ts';
import { invitePath, vaultPath, vaultRouteOf } from './navigation.ts';
import { ReviewScreen } from './review.tsx';
import { SendingScreen } from './sending.tsx';
import './household.css';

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
    ? list.enabled || list.households.length > 0 || list.waiting > 0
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
}) {
  const { list, sending, invite, review, done } = state;
  // できたら、その保管庫の画面へ。申し込んだだけの保管庫は、まだ見えないので、その場で伝える
  const reached = done && done.kind !== 'join' ? done.household : null;
  useEffect(() => {
    if (reached !== null) goTo(vaultPath(reached), { replace: true });
  }, [reached, goTo]);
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
    const isInside = kind === 'invite' || kind === 'approve';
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
  if (route?.screen === 'join') return <JoinScreen {...common} />;
  if (route?.screen === 'new' && known?.enabled && reached === null) {
    return <NewHouseholdScreen {...common} />;
  }
  const id = reached ?? (route && 'id' in route ? route.id : null);
  if (id !== null && id === personalId) {
    return <PersonalScreen onBack={common.onBack}>{contents(id)}</PersonalScreen>;
  }
  const household = known?.households.find((joined) => joined.id === id);
  if (!household) {
    return <MissingScreen {...common} isWaiting={known === null || reached !== null} />;
  }
  const canInvite = known?.enabled === true && canInHousehold(household.role, 'invite');
  if (route?.screen === 'invite' && canInvite && reached === null) {
    return (
      <InviteScreen {...common} household={household} onBack={backTo(vaultPath(household.id))} />
    );
  }
  return (
    <HouseholdScreen
      {...common}
      key={household.id}
      household={household}
      canInvite={canInvite}
      onInvite={() => {
        households.dismiss();
        goTo(invitePath(household.id));
      }}
    >
      {contents(household.id)}
    </HouseholdScreen>
  );
}
