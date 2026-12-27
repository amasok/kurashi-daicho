/** 1 つの家族に、管理者はいつも 1 人だけ */
export type HouseholdRole = 'manager' | 'member';

/** `own` は、自分が入れたものだけできる */
type Rule = 'yes' | 'own' | 'no';

/** できることの表 (docs/stage-5.md の「言葉と決まり」)。断るのはサーバーで、画面も同じ表を見る */
const RULES = {
  /** 製品を見る・足す・直す・消す・戻す */
  'use-products': { manager: 'yes', member: 'yes' },
  /** 自分用から家族用へ移す */
  'move-in': { manager: 'yes', member: 'yes' },
  /** 家族用から自分用へ移す */
  'move-out': { manager: 'yes', member: 'own' },
  /** 製品か書類を、すぐに完全に消す */
  erase: { manager: 'yes', member: 'own' },
  /** 招く、招待を取り消す */
  invite: { manager: 'yes', member: 'no' },
  approve: { manager: 'yes', member: 'no' },
  remove: { manager: 'yes', member: 'no' },
  'replace-key': { manager: 'yes', member: 'no' },
  /** 家族の名前を変える */
  rename: { manager: 'yes', member: 'no' },
  /** 家族をなくす */
  disband: { manager: 'yes', member: 'no' },
  /** エージェントの設定を入れる・切る、削除を許す */
  'configure-agents': { manager: 'yes', member: 'no' },
  /** エージェントを許可する。引き継いだ管理者は、まだ許可していないことがある */
  'allow-agents': { manager: 'yes', member: 'yes' },
  /** 引き継ぎを頼む・取り消す、管理者を替える */
  'hand-over': { manager: 'yes', member: 'no' },
  /** 頼まれた引き継ぎを、引き受けるか断る。頼まれた人かどうかは、別に確かめる */
  'answer-handover': { manager: 'no', member: 'yes' },
  /** 抜ける。管理者は、引き継いでから */
  leave: { manager: 'no', member: 'yes' },
} as const satisfies Record<string, Record<HouseholdRole, Rule>>;

export type HouseholdAction = keyof typeof RULES;

/** 入れた人によって変わる操作 */
export type OwnedAction = 'move-out' | 'erase';

/** 入れた人によらない操作ができるか */
export function canInHousehold(
  role: HouseholdRole,
  action: Exclude<HouseholdAction, OwnedAction>,
): boolean {
  return RULES[action][role] === 'yes';
}

/** @param isOwn 自分が入れた製品か。書類だけを消すときは、自分が入れたファイルか */
export function canWithProduct(role: HouseholdRole, action: OwnedAction, isOwn: boolean): boolean {
  const rules: Record<HouseholdRole, Rule> = RULES[action];
  const rule = rules[role];
  return rule === 'yes' || (rule === 'own' && isOwn);
}
