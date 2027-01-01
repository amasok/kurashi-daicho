/** 保管庫の「知らせ」の種類 */
export const HOUSEHOLD_EVENT_KINDS = [
  'joined',
  'left',
  'removed',
  'role-changed',
  'handed-over',
  /** あとを頼まれた人が、オーナーの引き継ぎを申し出た・引き継いだ */
  'takeover-requested',
  'taken-over',
  /** 記録を、別の保管庫へ移した */
  'moved-out',
  /** エージェントの設定を変えた。`accountId` は、保管庫の設定ならオーナー、人ごとの可・不可ならその人 */
  'agents-changed',
  'agent-allowed',
  /** エージェントが足した・直した・消した。`accountId` は、トークンの持ち主 */
  'agent-added',
  'agent-edited',
  'agent-deleted',
] as const;
export type HouseholdEventKind = (typeof HOUSEHOLD_EVENT_KINDS)[number];

/** エージェントが書いたときの知らせの種類 */
export type AgentEventKind = Extract<
  HouseholdEventKind,
  'agent-added' | 'agent-edited' | 'agent-deleted'
>;

/**
 * もう保管庫に入っていない理由
 * - `disbanded`: オーナーが保管庫をなくした
 * - `account-deleted`: アカウントが消えた
 */
export const END_REASONS = ['left', 'removed', 'disbanded', 'account-deleted'] as const;
export type EndReason = (typeof END_REASONS)[number];
