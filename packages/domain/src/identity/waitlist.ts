const DAY = 24 * 60 * 60_000;

/** 待機リストの決まり */
export const WAITLIST = {
  /** 申し込みを残す日数 */
  lifetime: 180 * DAY,
  /** 運営者の画面に 1 度に出す数。古い順 */
  shown: 50,
} as const;
