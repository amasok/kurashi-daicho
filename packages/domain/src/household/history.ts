/** 保管庫の「知らせ」の種類 */
export const HOUSEHOLD_EVENT_KINDS = [
  'joined',
  'left',
  'removed',
  'role-changed',
  'handed-over',
] as const;
export type HouseholdEventKind = (typeof HOUSEHOLD_EVENT_KINDS)[number];

/**
 * もう保管庫に入っていない理由
 * - `disbanded`: オーナーが保管庫をなくした
 * - `account-deleted`: アカウントが消えた
 */
export const END_REASONS = ['left', 'removed', 'disbanded', 'account-deleted'] as const;
export type EndReason = (typeof END_REASONS)[number];
