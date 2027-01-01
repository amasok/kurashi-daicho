/** 1 人がオーナーになれる保管庫の数。譲り受けた分も数える */
export const MAX_OWNED_HOUSEHOLDS = 10;

/** 1 人が入れる保管庫の数。オーナーの分も数える */
export const MAX_JOINED_HOUSEHOLDS = 20;

/** 1 つの保管庫の人数。オーナーも入れる */
export const MAX_HOUSEHOLD_MEMBERS = 8;

/** 1 つの保管庫で、同時に使えるリンクの招待の数 */
export const MAX_HOUSEHOLD_INVITES = 3;

const DAY = 24 * 60 * 60_000;

/** 招待が切れるまでの長さ (ミリ秒)。申し込みを認めるのも、その間だけ */
export const HOUSEHOLD_INVITE_LIFETIME = 7 * DAY;

/** 知らせを残す長さ (ミリ秒) */
export const HOUSEHOLD_EVENT_LIFETIME = 30 * DAY;

/** オーナーの引き継ぎ (docs/takeover.md)。どれもミリ秒 */
export const TAKEOVER = {
  /** オーナーに知らせを送れてから、替えられるようになるまで */
  wait: 30 * DAY,
  /** オーナーのアカウントがもうないとき。申し出てからか、消えてから */
  waitWithoutOwner: 7 * DAY,
  /** 替えられるようになってから、申し出が終わるまで */
  lifetime: 30 * DAY,
  /** 知らせを送れないまま、これを過ぎたら終わる。知らせの送り直しをあきらめる長さと同じ */
  noticeWithin: 7 * DAY,
  /** 申し出てから、次に申し出られるまで */
  interval: 7 * DAY,
} as const;
