/** メンバーに許すこと。「見るだけ」か「編集できる」 */
export const MEMBER_ROLES = ['view', 'edit'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

/** 1 つの保管庫に、オーナー (`manager`) はいつも 1 人だけ */
export type HouseholdRole = 'manager' | MemberRole;

/** `own` は、自分が入れたものだけできる */
type Rule = 'yes' | 'own' | 'no';

/** できることの表 (docs/stage-5.md の「言葉と権限」)。断るのはサーバーで、画面も同じ表を見る */
const RULES = {
  /** 見る、書き出す、端末に置く */
  view: { manager: 'yes', edit: 'yes', view: 'yes' },
  /** 記録とファイルを、足す・直す・消す・戻す */
  change: { manager: 'yes', edit: 'yes', view: 'no' },
  /** 別の保管庫へ移す */
  move: { manager: 'yes', edit: 'own', view: 'no' },
  /** 記録か書類を、すぐに完全に消す */
  erase: { manager: 'yes', edit: 'own', view: 'no' },
  /** 招く、招待を取り消す */
  invite: { manager: 'yes', edit: 'no', view: 'no' },
  approve: { manager: 'yes', edit: 'no', view: 'no' },
  remove: { manager: 'yes', edit: 'no', view: 'no' },
  /** 「見るだけ」と「編集できる」を切り替える */
  'change-role': { manager: 'yes', edit: 'no', view: 'no' },
  'replace-key': { manager: 'yes', edit: 'no', view: 'no' },
  /** 保管庫の名前を変える */
  rename: { manager: 'yes', edit: 'no', view: 'no' },
  /** 保管庫をなくす */
  disband: { manager: 'yes', edit: 'no', view: 'no' },
  /** エージェントに使わせるか、だれのエージェントに使わせるか、「人」を見せるかを決める */
  'configure-agents': { manager: 'yes', edit: 'no', view: 'no' },
  /** オーナーを譲る頼みを出す・取り消す、替える */
  'hand-over': { manager: 'yes', edit: 'no', view: 'no' },
  /** 譲る頼みを、引き受けるか断る。頼まれた人かどうかは、別に確かめる */
  'answer-handover': { manager: 'no', edit: 'yes', view: 'no' },
  /** あとを頼む人を選ぶ・取り消す */
  'choose-successor': { manager: 'yes', edit: 'no', view: 'no' },
  /** オーナーの引き継ぎを申し出る、替える。選ばれた人かどうかは、別に確かめる */
  'take-over': { manager: 'no', edit: 'yes', view: 'no' },
  /** 抜ける。オーナーは、譲ってから */
  leave: { manager: 'no', edit: 'yes', view: 'yes' },
} as const satisfies Record<string, Record<HouseholdRole, Rule>>;

export type HouseholdAction = keyof typeof RULES;

/** 入れた人によって変わる操作 */
export type OwnedAction = 'move' | 'erase';

/** 入れた人によらない操作ができるか */
export function canInHousehold(
  role: HouseholdRole,
  action: Exclude<HouseholdAction, OwnedAction>,
): boolean {
  return RULES[action][role] === 'yes';
}

/** @param isOwn 自分が入れたものか。ほかの人のファイルが付いていないことは、別に確かめる */
export function canWithProduct(role: HouseholdRole, action: OwnedAction, isOwn: boolean): boolean {
  const rules: Record<HouseholdRole, Rule> = RULES[action];
  const rule = rules[role];
  return rule === 'yes' || (rule === 'own' && isOwn);
}
