/** 1 つの家族の人数。管理者も入れる */
export const MAX_HOUSEHOLD_MEMBERS = 8;

/** 1 つの家族で、同時に使える招待の数 */
export const MAX_HOUSEHOLD_INVITES = 3;

const DAY = 24 * 60 * 60_000;

/** 招待が切れるまでの長さ (ミリ秒)。申し込みを認めるのも、その間だけ */
export const HOUSEHOLD_INVITE_LIFETIME = 7 * DAY;

/** 知らせを残す長さ (ミリ秒) */
export const HOUSEHOLD_EVENT_LIFETIME = 30 * DAY;
