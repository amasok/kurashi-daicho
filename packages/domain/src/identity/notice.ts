/** 1 つの宛先に、1 日 (UTC) に送る知らせのメールの数。残りは次の日から送る */
export const NOTICE_SENDS_PER_ADDRESS = {
  /** 下のほかの知らせを合わせた数 */
  ordinary: 3,
  /** アカウントを失うことにつながる知らせの、種類ごとの数。ほかの知らせでは使い切れない。1 度送り損ねても足りる */
  perImportantKind: 2,
} as const;
