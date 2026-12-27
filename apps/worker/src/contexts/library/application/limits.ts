import { DELETED_LIFETIME } from '@torisetsu/domain/library';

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

/** エージェントの 1 回の要求で、サーバーが復号する分。CPU の枠 (10 ミリ秒) から決める (docs/stage-4.md) */
export const AGENT_PAGE = { products: 100, recordBytes: 256 * 1024 } as const;

/** 送信の ID を残す長さ */
export const WRITE_ID_LIFETIME = 90 * DAY;

/** 1 人が置けるファイル。全体の量は、環境ごとに wrangler.jsonc で決める */
export const MAX_FILES_PER_ACCOUNT = { bytes: 1_000_000_000, files: 5_000 } as const;

/** 外した書類を戻せる長さ。製品と同じ */
export const DETACHED_FILE_LIFETIME = DELETED_LIFETIME;

/**
 * 登録か、最後に断片の許可を出してから、R2 から消すまでの長さ。遅れて届いた書き込みが、
 * 消した後に残らないように、CHUNK_TIMEOUT より十分長くする
 */
export const UPLOAD_LIFETIME = DAY;

/** 1 断片を受け取る時間の限り */
export const CHUNK_TIMEOUT = 10 * 60_000;
