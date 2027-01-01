const MINUTE = 60_000;

/** メールで送るコードの決まり */
export const EMAIL_CODE = {
  digits: 6,
  lifetime: 10 * MINUTE,
  /** 1 つのコードで間違えられる回数 */
  maxFailures: 5,
  /** 1 つのアドレスで、1 日に間違えられる回数 */
  maxFailuresPerDay: 20,
} as const;

/** コードの間違いが、1 日 (UTC) にこの数に達したら、運営者に知らせる */
export const CODE_FAILURE_ALARM = {
  /** 1 つのアドレス。`maxFailuresPerDay` で止まる前に知らせる */
  perAddress: 10,
  /** アプリ全体 */
  total: 30,
} as const;

/** 1 つのアドレスに送れる数。区切りは countingPeriods */
export const EMAIL_SENDS_PER_ADDRESS = { perTenMinutes: 3, perDay: 10 } as const;
