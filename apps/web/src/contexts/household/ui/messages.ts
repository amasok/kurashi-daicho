import { MAX_HOUSEHOLD_INVITES, MAX_HOUSEHOLD_MEMBERS } from '@torisetsu/domain/household';
import type { Connection } from '../../identity/index.ts';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { HouseholdState, KeyState } from '../application/state.ts';

/** 失敗の文。招待の秘密や名前は入れない */
export const PROBLEMS: Record<HouseholdErrorCode, string> = {
  unreachable: 'つながりませんでした。電波を確かめて、もう一度押してください。',
  'too-many-requests': '短い間に何度も試したので、少し止めています。1 分ほど待ってください。',
  unauthenticated: 'ログインが切れています。もう一度ログインしてください。',
  'daily-limit':
    '今日は、受け付けられる数に達しました。日本時間の朝 9 時を過ぎてから、もう一度試してください。',
  'not-allowed': 'このアカウントでは、できません。',
  'not-found': 'もう使えません。取り消されたか、期限が切れています。',
  'already-in-household': 'もう家族に入っています。1 人が入れる家族は 1 つです。',
  'key-pair-changed': 'ほかの端末でも、鍵を用意していました。もう一度押してください。',
  'invite-taken': 'このリンクは、もう使われています。招いた人に、新しいリンクを頼んでください。',
  'too-many-invites': `招待は、同時に ${String(MAX_HOUSEHOLD_INVITES)} つまでです。使わない招待を取り消してください。`,
  'household-full': `家族は ${String(MAX_HOUSEHOLD_MEMBERS)} 人までです。いまは、これ以上入れません。`,
  'household-changed':
    'ほかの端末で、家族の様子が変わりました。いまの様子を確かめて、もう一度押してください。',
  'vault-key-changed': '家族の鍵が新しくなりました。画面を開き直して、もう一度押してください。',
  rejected: 'できませんでした。画面を開き直して、もう一度試してください。',
  unverified: '家族の鍵を確かめられません。管理者に伝えてください。',
  'key-went-back': '古い家族の鍵が届いたので、使いませんでした。管理者に伝えてください。',
  'not-an-invite': '招待のリンクではありません。リンクをすべてコピーして、貼ってください。',
  trouble: 'うまくいきませんでした。少し待って、もう一度押してください。',
};

/** 招待を開けなかったときの文 */
export const JOIN_PROBLEMS: Record<HouseholdErrorCode, string> = {
  ...PROBLEMS,
  'not-found':
    'このリンクは使えません。期限が切れたか、取り消されています。招いた人に、新しいリンクを頼んでください。',
};

/** 変えることができない理由。できるなら null */
export const BLOCKED: Record<Connection, string | null> = {
  online: null,
  checking: 'つながりを確かめています。',
  offline: 'オフラインなので、招くことも、参加することもできません。電波のある所で開いてください。',
  trouble: 'いまはサーバーにつながらないので、招くことも、参加することもできません。',
  'signed-out':
    'ログインが切れているので、招くことも、参加することもできません。もう一度ログインしてください。',
};

export const READ_ONLY = 'このアカウントは見ることだけができるので、家族のことは変えられません。';

/** 家族の鍵を使えないときの文 */
export const KEY_NOTES: Record<Exclude<KeyState, 'open'>, string> = {
  locked:
    'この端末では、はじめに 1 度だけ、パスキーか復旧キーが要ります。開くと、家族のものが見えます。',
  unverified:
    '家族の鍵を確かめられません。届いた鍵が、管理者からのものではないかもしれないので、使いません。管理者に伝えてください。',
  'went-back': '前に見たものより古い家族の鍵が届いたので、使いません。管理者に伝えてください。',
};

export const UNKNOWN_NAME = '名前を開けない人';

/** 設定の一覧に出す、家族の様子 */
export function householdText({ list }: HouseholdState): string {
  if (typeof list !== 'object') return 'つながっているときに出ます';
  const { household, waiting } = list;
  if (!household) return waiting ? '参加を申し込んでいます' : '製品を、家族で一緒に使えます';
  const { name, members, keys } = household;
  if (keys === 'locked') return '家族の鍵を開いてください';
  return `${name ?? '名前を開けない家族'}（${String(members.length)} 人）`;
}

/** この端末の時計での日付 */
export function dateText(time: number): string {
  const date = new Date(time);
  const year = date.getFullYear();
  const thisYear = year === new Date().getFullYear();
  return `${thisYear ? '' : `${String(year)}年`}${String(date.getMonth() + 1)}月${String(date.getDate())}日`;
}

export function timeText(time: number): string {
  const date = new Date(time);
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${dateText(time)} ${String(date.getHours())}:${minutes}`;
}
