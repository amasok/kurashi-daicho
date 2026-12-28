import type { Permission, ReminderErrorCode } from './ports.ts';

export type ReminderProblem =
  | ReminderErrorCode
  /** 許可を選ばずに閉じた */
  | 'dismissed'
  /** 宛先のサービスが、送ってよいものの中にない */
  | 'unknown-service'
  /** ブラウザが宛先を作れなかった */
  | 'not-subscribed'
  /** 端末に覚えられなかった */
  | 'not-kept';

export interface ReminderState {
  /**
   * - `unknown`: まだ聞けていない
   * - `unavailable`: 機能が切
   */
  readonly status: 'unknown' | 'failed' | 'unavailable' | 'ready';
  /** この端末を覚えている。覚えなければ、使えない */
  readonly remembered: boolean;
  readonly permission: Permission;
  /** この端末に知らせる */
  readonly on: boolean;
  /** 入れてあるのに、届かない */
  readonly broken: boolean;
  /** この端末で切った保管庫 */
  readonly muted: readonly string[];
  /** 通知に、期限の名前を出す */
  readonly names: boolean;
  readonly busy: boolean;
  readonly problem: ReminderProblem | null;
  /** 「知らせを受け取りますか」に、もう答えた */
  readonly answered: boolean;
}

/** この端末に、いま知らせが届く */
export const receivesNotices = ({ on, broken, permission }: ReminderState): boolean =>
  on && !broken && permission === 'granted';

export const CLOSED: ReminderState = {
  status: 'unknown',
  remembered: false,
  permission: 'unsupported',
  on: false,
  broken: false,
  muted: [],
  names: false,
  busy: false,
  problem: null,
  answered: true,
};
