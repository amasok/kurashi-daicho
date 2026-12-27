import { canInHousehold } from '@torisetsu/domain/household';
import { useEffect } from 'react';
import type { Connection, HouseholdChange } from '../../identity/index.ts';
import type { Households } from '../application/household.ts';
import type { HouseholdState } from '../application/state.ts';
import { ReviewScreen } from './review.tsx';
import { NewHouseholdScreen } from './create.tsx';
import { HouseholdScreen } from './household.tsx';
import { InviteMadeScreen, InviteScreen } from './invite.tsx';
import { JoinScreen } from './join.tsx';
import { BLOCKED, READ_ONLY } from './messages.ts';
import { HOUSEHOLD_PATH, INVITE_PATH, JOIN_PATH, NEW_PATH } from './navigation.ts';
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
 * 入口を出すか。機能が切で、家族とのつながりが何もなければ出さない
 * @param hasKeys この端末に、家族の鍵か、申し込んだときの鍵がある。まだ聞けていないときの手がかりにする
 */
export const showsHousehold = ({ list, sending }: HouseholdState, hasKeys: boolean): boolean =>
  sending !== null ||
  (typeof list === 'object' ? list.enabled || list.household !== null || list.waiting : hasKeys);

/** 設定の「家族」から先 */
export function HouseholdScreens({
  households,
  state,
  path,
  connection,
  writable,
  busy,
  linkOf,
  goTo,
  onSubmit,
}: {
  households: Households;
  state: HouseholdState;
  path: string;
  connection: Connection;
  /** 付け戻しで切り離されたアカウントでは、変えられない */
  writable: boolean;
  busy: boolean;
  linkOf: (secret: string) => string;
  goTo: (path: string, options?: { replace?: boolean }) => void;
  onSubmit: (change: HouseholdChange) => void;
}) {
  const { list, sending, invite, review, done } = state;
  // できたら、家族の画面に戻る
  useEffect(() => {
    if (done !== null) goTo(HOUSEHOLD_PATH, { replace: true });
  }, [done, goTo]);
  const toHousehold = () => {
    households.dismiss();
    goTo(HOUSEHOLD_PATH, { replace: true });
  };
  const common = {
    ...{ households, state, busy, onSubmit },
    blocked: writable ? BLOCKED[connection] : READ_ONLY,
    onBack: toHousehold,
  };
  if (sending) {
    return <SendingScreen key={sending.step} households={households} sending={sending} />;
  }
  if (invite) return <InviteMadeScreen link={linkOf(invite.secret)} onDone={toHousehold} />;
  if (review) return <ReviewScreen {...common} review={review} />;
  const known = typeof list === 'object' ? list : null;
  const household = known?.household ?? null;
  if (done === null) {
    if (path === JOIN_PATH) return <JoinScreen {...common} household={household} />;
    if (path === NEW_PATH && known?.enabled && !household)
      return <NewHouseholdScreen {...common} />;
    if (
      path === INVITE_PATH &&
      known?.enabled &&
      household &&
      canInHousehold(household.role, 'invite')
    ) {
      return <InviteScreen {...common} />;
    }
  }
  return (
    <HouseholdScreen
      {...common}
      onBack={() => {
        goTo('/settings');
      }}
      goTo={goTo}
    />
  );
}
