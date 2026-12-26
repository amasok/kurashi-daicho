const DAY = 24 * 60 * 60_000;

/** 1 つの保管庫の製品の数。「消したもの」は数え、完全に消した印は数えない */
export const MAX_PRODUCTS = 2_000;

/** 記録の暗号文の合計 (バイト)。D1 の無料の枠は 1 つの DB で 500 MB */
export const MAX_RECORD_BYTES_TOTAL = { perAccount: 20_000_000, all: 200_000_000 } as const;

/**
 * 消すときだけ使える予備 (バイト)。消す印の分だけ記録が増えても、上限に達したまま消せる。
 * 合計にも限りを置くのは、消して戻すことを繰り返して、記録を大きくさせないため
 */
export const DELETION_RESERVE = {
  perProduct: 1024,
  perAccount: 2_000_000,
  all: 20_000_000,
} as const;

/** 1 回に返す数と、暗号文の合計。1 つ目は、大きさによらず返す */
export const PAGE = { products: 100, recordBytes: 512 * 1024 } as const;

/** 送信の ID を残す長さ */
export const WRITE_ID_LIFETIME = 90 * DAY;

/** 消したものを戻せる長さ */
export const DELETED_LIFETIME = 30 * DAY;
