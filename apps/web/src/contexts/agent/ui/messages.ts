import {
  type AgentAssetScope,
  type AgentIdleDays,
  MAX_AGENT_COUNTRIES,
  MAX_AGENT_TOKENS,
} from '@torisetsu/domain/agent';
import type { Connection } from '../../identity/index.ts';
import type { AgentErrorCode } from '../application/ports.ts';

/** 失敗の文。文字列や名前は入れない */
export const PROBLEMS: Record<AgentErrorCode, string> = {
  unreachable: 'つながりませんでした。電波を確かめて、もう一度押してください。',
  'too-many-requests': '短い間に何度も試したので、少し止めています。1 分ほど待ってください。',
  unauthenticated: 'ログインが切れています。もう一度ログインしてください。',
  'too-many-agents': `つなげるのは ${String(MAX_AGENT_TOKENS)} つまでです。使わないものをやめてから、もう一度つないでください。`,
  'daily-limit':
    '今日は、つなげる数に達しました。日本時間の朝 9 時を過ぎてから、もう一度試してください。',
  'too-many-countries': `いつもの国は ${String(MAX_AGENT_COUNTRIES)} つまでです。使わない国を外してから、もう一度試してください。`,
  'read-only': 'このアカウントは見ることだけができるので、つなげません。',
  closed: 'いまは、新しくつなげません。',
  rejected: 'つなげませんでした。画面を開き直して、もう一度試してください。',
  'vault-unavailable':
    '選んだ共有の保管庫の鍵を開けませんでした。保管庫の画面を開いて、様子を確かめてください。',
  trouble: 'うまくいきませんでした。少し待って、もう一度押してください。',
};

/** 自分だけの保管庫の設定を変えられなかったとき */
export const SETTING_PROBLEMS: Record<AgentErrorCode, string> = {
  ...PROBLEMS,
  'daily-limit':
    '今日は、これ以上許せません。日本時間の朝 9 時を過ぎてから、もう一度試してください。',
  'read-only': 'このアカウントは見ることだけができるので、変えられません。',
  closed: 'いまは、変えられません。',
  rejected: '変えられませんでした。画面を開き直して、もう一度試してください。',
};

/** 一時停止・再開・止まるまでの日数・資産を見せる範囲を、変えられなかったとき */
export const REST_PROBLEMS: Record<AgentErrorCode, string> = {
  ...SETTING_PROBLEMS,
  'daily-limit':
    '今日は、これ以上、再開したり、日数を長くしたり、資産を見せる範囲を広げたりできません。日本時間の朝 9 時を過ぎてから、もう一度試してください。',
  closed: 'もうつながっていないので、変えられません。',
};

/** 使える国を、変えられなかったとき */
export const PLACE_PROBLEMS: Record<AgentErrorCode, string> = {
  ...SETTING_PROBLEMS,
  closed: REST_PROBLEMS.closed,
};

/** 資産を見せる範囲の、名前と説明 */
export const ASSET_SCOPES: Record<
  AgentAssetScope,
  { readonly name: string; readonly note: string }
> = {
  none: { name: '見せない', note: '資産があることも、伝えません。' },
  prices: {
    name: '値段の更新だけ',
    note: '銘柄の名前と前の値段を見て、新しい値段・配当の予定・会社のこと・次の決算発表日を入れます。数・買値・持ち主・口座・入った配当・株主優待と、現金・預金と MMF があることは見せません。「追加」の許可が要ります。',
  },
  all: {
    name: '全部',
    note: '数・買値・持ち主・口座と、現金・預金と MMF の残高も、すべて見せます。足すか直すには「追加」、消すには「削除」の許可も要ります。',
  },
};

/** 何日使わなかったら止めるか */
export const idleText = (days: AgentIdleDays): string =>
  days === null ? '自動では止めない' : `${String(days)} 日で一時停止`;

/** つなぐことも、やめることもできない理由。できるなら null */
export const BLOCKED: Record<Connection, string | null> = {
  online: null,
  checking: 'つながりを確かめています。',
  offline: 'オフラインなので、つなぐことも、止めることもできません。電波のある所で開いてください。',
  trouble: 'いまはサーバーにつながらないので、つなぐことも、止めることもできません。',
  'signed-out':
    'ログインが切れているので、つなぐことも、止めることもできません。もう一度ログインしてください。',
};

/** 設定を変えられない理由。変えられるなら null */
export const BLOCKED_SETTING: Record<Connection, string | null> = {
  online: null,
  checking: null,
  offline: 'オフラインなので、変えられません。電波のある所で開いてください。',
  trouble: 'いまはサーバーにつながらないので、変えられません。',
  'signed-out': 'ログインが切れているので、変えられません。もう一度ログインしてください。',
};

function dateText(year: number, month: number, day: number): string {
  const thisYear = year === new Date().getFullYear();
  return `${thisYear ? '' : `${String(year)}年`}${String(month)}月${String(day)}日`;
}

/** 期限の日 (この端末の時計) */
export function expiryText(time: number): string {
  const date = new Date(time);
  return dateText(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

/** @param day サーバーが残した日付 (YYYY-MM-DD) */
export function lastUsedText(day: string | null): string {
  if (day === null) return 'まだありません';
  const [year = 0, month = 0, date = 0] = day.split('-').map(Number);
  return dateText(year, month, date);
}

/** 日本の日付と時刻 */
const JAPAN_TIME = new Intl.DateTimeFormat('ja-JP', {
  ...{ month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' },
  timeZone: 'Asia/Tokyo',
});

function japanParts(time: number): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
  return Object.fromEntries(
    JAPAN_TIME.formatToParts(time).map(({ type, value }) => [type, value] as const),
  );
}

/** 日本時間の時刻 */
export function clockText(time: number): string {
  const { hour = '', minute = '' } = japanParts(time);
  return `${hour}:${minute}`;
}

/** 日本時間の日付と時刻 */
export function momentText(time: number): string {
  const { month = '', day = '' } = japanParts(time);
  return `${month}月${day}日 ${clockText(time)}`;
}
