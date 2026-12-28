import type { ReactNode } from 'react';
import type { HouseholdState } from '../contexts/household/index.ts';
import { PERSONAL_NAME, vaultTitle } from '../contexts/household/ui/messages.ts';
import { deviceLabel } from '../contexts/identity/infrastructure/browser.ts';
import type { Delivers } from '../contexts/library/ui/messages.ts';
import type { Reminder, ReminderState } from '../contexts/reminder/index.ts';
import { ReminderSection } from '../contexts/reminder/ui/reminder-section.tsx';

/** 設定の「お知らせ」。保管庫の名前は household が持つので、ここでつなぐ */
export function Reminders({
  personalId,
  openedIds,
  household: { list },
  ...section
}: {
  reminder: Reminder;
  state: ReminderState;
  personalId: string | undefined;
  /** 中のものを見られる保管庫。見るだけのものも、知らせは受け取れる */
  openedIds: readonly string[];
  household: HouseholdState;
  online: boolean;
  installGuide: ReactNode;
  hasSignals: boolean;
}) {
  const known = typeof list === 'object' ? list.households : [];
  const vaults = openedIds.map((id) => {
    const found = known.find((household) => household.id === id);
    const shared = found?.name ?? vaultTitle({ name: null });
    return { id, name: id === personalId ? PERSONAL_NAME : shared };
  });
  const isApple = ['iphone', 'ipad'].includes(deviceLabel());
  return <ReminderSection {...section} {...{ vaults, isApple }} isPhone={isPhone()} />;
}

/** 知らせる日を選ぶところに、何と書くか */
export function delivers({ status, on, broken }: ReminderState): Delivers {
  if (status === 'unavailable') return 'unavailable';
  if (on) return broken ? 'off' : 'on';
  return status === 'ready' ? 'off' : 'unknown';
}

function isPhone(): boolean {
  const device = deviceLabel();
  return device === 'iphone' || (device === 'android' && navigator.userAgent.includes('Mobile'));
}
