const DAY = 24 * 60 * 60_000;

/** 鍵をすべてなくしたときの、作り直しの決まり */
export const RESET = {
  /** 知らせを送れないまま、これを過ぎたら無効。知らせの送り直しをあきらめる長さと同じ */
  noticeWithin: 7 * DAY,
  /** 知らせを送れてから、確定できるようになるまで */
  wait: 7 * DAY,
  /** 知らせを送れてから、申し込みが無効になるまで */
  lifetime: 14 * DAY,
  /** 取り消した後、新しい申し込みを受け付けない長さ */
  blockAfterCancel: 30 * DAY,
} as const;

/** 切り離したアカウントを残しておく長さ */
export const DETACHED_LIFETIME = 30 * DAY;

/**
 * - `reset`: 作り直しで切り離した。前と同じように使え、付け戻せる
 * - `restore`: 付け戻しで切り離した。見ることと書き出すことだけができる
 * - `withdrawal`: 本人が退会した。取り消すまで、見ることもできない
 */
export type DetachReason = 'reset' | 'restore' | 'withdrawal';

/** 作り直しの申し込み。日時は、どれもミリ秒 */
export interface ResetRequest {
  readonly requestedAt: number;
  /** 知らせを送れた日時 */
  readonly notifiedAt: number | null;
  readonly cancelledAt: number | null;
  /** 取り消した後、新しい申し込みを受け付けない期限 */
  readonly blockedUntil: number | null;
}

export type ResetPhase =
  /** 新しく申し込める */
  | { readonly phase: 'available' }
  /** 知らせを、まだ送れていない */
  | { readonly phase: 'requested' }
  | { readonly phase: 'waiting'; readonly confirmableAt: number; readonly expiresAt: number }
  | { readonly phase: 'confirmable'; readonly expiresAt: number }
  | { readonly phase: 'cancelled'; readonly cancelledAt: number; readonly blockedUntil: number };

export function resetPhase(request: ResetRequest | undefined, now: number): ResetPhase {
  if (!request) return { phase: 'available' };
  const { requestedAt, notifiedAt, cancelledAt, blockedUntil } = request;
  if (cancelledAt !== null) {
    return blockedUntil !== null && now < blockedUntil
      ? { phase: 'cancelled', cancelledAt, blockedUntil }
      : { phase: 'available' };
  }
  if (notifiedAt === null) {
    return { phase: now < requestedAt + RESET.noticeWithin ? 'requested' : 'available' };
  }
  const [confirmableAt, expiresAt] = [notifiedAt + RESET.wait, notifiedAt + RESET.lifetime];
  if (now < confirmableAt) return { phase: 'waiting', confirmableAt, expiresAt };
  return now < expiresAt ? { phase: 'confirmable', expiresAt } : { phase: 'available' };
}
