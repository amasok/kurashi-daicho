import {
  type HouseholdRole,
  MAX_HOUSEHOLD_INVITES,
  MAX_HOUSEHOLD_MEMBERS,
  MAX_JOINED_HOUSEHOLDS,
  MAX_OWNED_HOUSEHOLDS,
} from '@torisetsu/domain/household';
import type { Connection } from '../../identity/index.ts';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { Household, HouseholdState, KeyState } from '../application/state.ts';

/** 失敗の文。招待の秘密や名前は入れない */
export const PROBLEMS: Record<HouseholdErrorCode, string> = {
  unreachable: 'つながりませんでした。電波を確かめて、もう一度押してください。',
  'too-many-requests': '短い間に何度も試したので、少し止めています。1 分ほど待ってください。',
  unauthenticated: 'ログインが切れています。もう一度ログインしてください。',
  'daily-limit':
    '今日は、受け付けられる数に達しました。日本時間の朝 9 時を過ぎてから、もう一度試してください。',
  'not-allowed': 'このアカウントでは、できません。',
  'not-found': 'もう使えません。取り消されたか、期限が切れています。',
  'already-in-household': 'もう、この保管庫に入っています。',
  'too-many-joined': `1 人が入れる共有の保管庫は ${String(MAX_JOINED_HOUSEHOLDS)} 個までです。`,
  'too-many-owned': `1 人が作れる共有の保管庫は ${String(MAX_OWNED_HOUSEHOLDS)} 個までです。`,
  'key-pair-changed': 'ほかの端末でも、鍵を用意していました。もう一度押してください。',
  'invite-taken': 'このリンクは、もう使われています。招いた人に、新しいリンクを頼んでください。',
  'too-many-invites': `招待は、同時に ${String(MAX_HOUSEHOLD_INVITES)} つまでです。使わない招待を取り消してください。`,
  'household-full': `1 つの保管庫は ${String(MAX_HOUSEHOLD_MEMBERS)} 人までです。いまは、これ以上入れません。`,
  'household-changed':
    'ほかの端末で、保管庫の様子が変わりました。いまの様子を確かめて、もう一度押してください。',
  'vault-key-changed': '保管庫の鍵が新しくなりました。画面を開き直して、もう一度押してください。',
  rejected: 'できませんでした。画面を開き直して、もう一度試してください。',
  unverified: '保管庫の鍵を確かめられません。オーナーに伝えてください。',
  'owner-changed':
    'サーバーの言うオーナーが、前に確かめた人と違います。保管庫の人に確かめてください。',
  'key-missing': 'この保管庫の新しい鍵が、まだ届いていません。オーナーに伝えてください。',
  'key-went-back':
    '前に見たものより古い鍵が届いたので、使いませんでした。オーナーに伝えてください。',
  'not-an-invite': '招待のリンクではありません。リンクをすべてコピーして、貼ってください。',
  trouble: 'うまくいきませんでした。少し待って、もう一度押してください。',
};

/** 招待を開けなかったときの文 */
export const JOIN_PROBLEMS: Record<HouseholdErrorCode, string> = {
  ...PROBLEMS,
  'not-found':
    'このリンクは使えません。期限が切れたか、取り消されています。招いた人に、新しいリンクを頼んでください。',
  'already-in-household': 'もう入っている保管庫の招待です。',
  unverified:
    'この招待は使えません。中身が、サーバーの記録と合いません。招いた人に伝えて、新しいリンクを頼んでください。',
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

export const READ_ONLY = 'このアカウントは見ることだけができるので、保管庫のことは変えられません。';

/** 保管庫の鍵を使えないときの文 */
export const KEY_NOTES: Record<Exclude<KeyState, 'open'>, string> = {
  locked:
    'この端末では、はじめに 1 度だけ、パスキーか復旧キーが要ります。開くと、入っている共有の保管庫のすべてが見えます。',
  missing: '新しい鍵が、まだ届いていません。長く続くときは、オーナーに伝えてください。',
  unverified:
    '鍵を確かめられません。届いた鍵が、オーナーからのものではないかもしれないので、使いません。オーナーに伝えてください。',
  'owner-changed':
    'サーバーの言うオーナーが、前に確かめた人と違うので、新しい鍵を使いません。保管庫の人に、会うか電話で確かめてください。',
  'went-back': '前に見たものより古い鍵が届いたので、使いません。オーナーに伝えてください。',
};

export const ROLE_NAMES: Record<HouseholdRole, string> = {
  manager: 'オーナー',
  edit: '編集できる',
  view: '見るだけ',
};

export const UNKNOWN_NAME = '名前を開けない人';
export const UNKNOWN_VAULT = '名前を開けない保管庫';
/** 自分だけの保管庫の名前 */
export const PERSONAL_NAME = '自分';

/** 「キャンプの保管庫」。名前を開けなければ「共有の保管庫」 */
export const vaultTitle = ({ name }: Pick<Household, 'name'>): string =>
  name === null ? '共有の保管庫' : name.endsWith('保管庫') ? name : `${name}の保管庫`;

/** 設定の一覧で、名前の下に出す文 */
export function vaultText({ keys, role, members, invites }: Household): string {
  if (keys === 'locked') return '鍵を開くと、中のものが見えます';
  if (keys === 'missing') return '新しい鍵を待っています';
  if (keys !== 'open') return '鍵を確かめられません';
  if (invites.some(({ requestedAt }) => requestedAt !== null)) return '参加の申し込みがあります';
  if (role === 'manager') {
    const others = members.length - 1;
    return others === 0 ? 'オーナー：あなた' : `オーナー：あなた・ほか ${String(others)} 人`;
  }
  const owner = members.find((member) => member.role === 'manager');
  return `${owner ? `オーナー：${owner.name ?? UNKNOWN_NAME}` : 'オーナーはいません'}・${ROLE_NAMES[role]}`;
}

/** ほかの保管庫で見せている、自分の名前。はじめの値に使う */
export function ownName({ list }: HouseholdState): string {
  if (typeof list !== 'object') return '';
  const names = list.households.flatMap(
    ({ members }) => members.find(({ isSelf }) => isSelf)?.name ?? [],
  );
  return names.at(-1) ?? '';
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
