import {
  type HouseholdRole,
  looksLikeWord,
  looksSame,
  MAX_HOUSEHOLD_INVITES,
  MAX_HOUSEHOLD_MEMBERS,
  MAX_JOINED_HOUSEHOLDS,
  MAX_OWNED_HOUSEHOLDS,
} from '@torisetsu/domain/household';
import type { Connection } from '../../identity/index.ts';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type {
  Departure,
  Gone,
  Household,
  HouseholdState,
  KeyState,
  KnownPerson,
  Member,
  Notice,
} from '../application/state.ts';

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
  'owner-returned':
    'データを前に戻したため、オーナーが前の人に戻っています。保管庫の画面で確かめてください。',
  'handed-over': 'もう、オーナーは替わっています。',
  'key-missing': 'この保管庫の新しい鍵が、まだ届いていません。オーナーに伝えてください。',
  'key-went-back':
    '前に見たものより古い鍵が届いたので、使いませんでした。オーナーに伝えてください。',
  'contact-missing':
    'この人の鍵を、前に確かめたものと比べられません。「新しい人」を選んで、リンクで招いてください。',
  'accepted-first':
    '取り消す前に、この人が受けたので、もう中のものが見えています。やめるときは、この保管庫から外してください。',
  'sender-unknown':
    'だれからの招待かを確かめられないので、開けません。招いた人に、リンクで招き直してもらってください。',
  'member-unverified': '新しい鍵を渡せない人がいます。一緒に外してください。',
  'has-members': 'ほかの人がいるので、なくせません。先に、全員を外してください。',
  'not-empty':
    'まだ中身が残っているので、なくせません。先に、入っているものをすべて消してください。',
  unsettled:
    '前にこの保管庫から外れたときの、送っていない変更が残っています。先に、設定の「まだ送っていない変更」で、どうするかを決めてください。',
  'not-an-invite': '招待のリンクではありません。リンクをすべてコピーして、貼ってください。',
  trouble: 'うまくいきませんでした。少し待って、もう一度押してください。',
};

/** オーナーを譲れなかったときの文 */
export const HANDOVER_PROBLEMS: Record<HouseholdErrorCode, string> = {
  ...PROBLEMS,
  'member-unverified':
    'あなたが確かめていない人がいるので、譲れません。先に、その人をこの保管庫から外してください。',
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

/** 届いた名前の招待を、開けないか受けられなかったときの文 */
export const RECEIVED_PROBLEMS: Record<HouseholdErrorCode, string> = {
  ...PROBLEMS,
  'not-found': 'この招待は使えません。期限が切れたか、取り消されています。',
  'already-in-household': 'もう入っている保管庫の招待です。',
  unverified:
    'この招待は使えません。中身が、前に確かめた人のものと合いません。招いた人に、会うか電話で確かめてください。',
};

/** 変えることができない理由。できるなら null */
export const BLOCKED: Record<Connection, string | null> = {
  online: null,
  checking: 'つながりを確かめています。',
  offline: 'オフラインなので、保管庫のことは変えられません。電波のある所で開いてください。',
  trouble: 'いまはサーバーにつながらないので、保管庫のことは変えられません。',
  'signed-out':
    'ログインが切れているので、保管庫のことは変えられません。もう一度ログインしてください。',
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
  'owner-returned':
    'オーナーが前の人に戻っているので、確かめるまで、新しい鍵を使いません。この端末にあるものは見られます。直したものは、この端末に貯めておきます。',
  'went-back':
    '前に見たものより古い鍵が届いたので、使いません。新しい鍵が届くまで、直したものは、この端末に貯めておきます。オーナーに伝えてください。',
  check:
    'サーバーのデータを前の時点に戻しました。だれが見てよいかを、確かめ直してください。済むまで、ほかの人はこの保管庫を開けません。',
  checking:
    'オーナーの確かめを待っています。サーバーのデータを前の時点に戻したためです。この端末にあるものは見られます。直したものは、確かめが済んだら送ります。',
};

export const ROLE_NAMES: Record<HouseholdRole, string> = {
  manager: 'オーナー',
  edit: '編集できる',
  view: '見るだけ',
};

/** サーバーの見せる人が、オーナーの確かめた人の並びにいないとき */
export const UNCONFIRMED = {
  yes: null,
  no: 'オーナーが確かめていません',
  unknown: '確かめた人かどうかは、鍵を開くと分かります',
};
export const UNKNOWN_NAME = '名前を開けない人';
export const UNKNOWN_VAULT = '名前を開けない保管庫';
/** 自分だけの保管庫の名前 */
export const PERSONAL_NAME = '自分';

/** 「キャンプの保管庫」。名前を開けなければ「共有の保管庫」 */
export function vaultTitle({ name }: Pick<Household, 'name'>): string {
  if (name === null) return '共有の保管庫';
  return name.endsWith('保管庫') ? name : `${sharedVaultName(name)}の保管庫`;
}

/** 自分だけの保管庫の題 */
export const PERSONAL_TITLE = `${PERSONAL_NAME}の保管庫`;

/** 共有の保管庫も「自分」と名付けられるので、自分だけの保管庫と見分けられるようにする */
export const sharedVaultName = (name: string): string =>
  looksLikeWord(name, PERSONAL_NAME) ? `${PERSONAL_NAME}（共有）` : name;

/** 設定の一覧で、名前の下に出す文 */
export function vaultText({ keys, role, members, invites, needsNewKey }: Household): string {
  if (keys === 'locked') return '鍵を開くと、中のものが見えます';
  if (keys === 'missing') return '新しい鍵を待っています';
  if (keys === 'check') return '人を確かめ直してください';
  if (keys === 'checking') return 'オーナーの確かめを待っています';
  if (keys === 'owner-returned') return 'オーナーを確かめてください';
  if (keys !== 'open') return '鍵を確かめられません';
  if (invites.some(({ requestedAt }) => requestedAt !== null)) return '参加の申し込みがあります';
  if (role === 'manager') {
    if (needsNewKey) return '鍵を入れ替えてください';
    const others = members.length - 1;
    return others === 0 ? 'オーナー：あなた' : `オーナー：あなた・ほか ${String(others)} 人`;
  }
  const owner = members.find((member) => member.role === 'manager');
  return `${owner ? `オーナー：${owner.name ?? UNKNOWN_NAME}` : 'オーナーはいません'}・${ROLE_NAMES[role]}`;
}

/** 同じ名前の人には、確かめた日を添える */
export const personText = (
  { accountId, name, confirmedAt }: KnownPerson,
  people: readonly KnownPerson[],
): string =>
  people.some((other) => other.accountId !== accountId && looksSame(other.name, name))
    ? `${name}（${dateText(confirmedAt)}に確かめました）`
    : name;

/** 「あおいさんとはるかさん」 */
export const namesText = (names: readonly (string | null)[]): string =>
  names.map((name) => (name === null ? UNKNOWN_NAME : `${name}さん`)).join('と');

const CONFIRMED_NAME = '確かめたときの名前';

/** 「そらさん（確かめたときの名前：うみ）が抜けました。」。印だけが付いていて、だれかが分からなければ空 */
export const leftText = ({ left }: Pick<Household, 'left'>): string => {
  const names = left.map((gone) => {
    if (!isRenamed(gone)) return namesText([gone.name]);
    const { name, confirmedName } = gone;
    return name === null
      ? namesText([confirmedName])
      : `${namesText([name])}（${CONFIRMED_NAME}：${confirmedName}）`;
  });
  return names.length > 0 ? `${names.join('と')}が抜けました。` : '';
};

/** 確かめたときと、いまの名前が違う */
const isRenamed = (
  member: Pick<Gone, 'name' | 'confirmedName'>,
): member is { name: string | null; confirmedName: string } =>
  member.confirmedName !== null && member.confirmedName !== member.name;

/** いまの名前か、確かめたときの名前が同じ人がいると、だれのことか分からない */
export const isNameShared = (
  { accountId, name, confirmedName }: Pick<Member, 'accountId' | 'name' | 'confirmedName'>,
  members: readonly Member[],
): boolean =>
  members.some(
    (other) =>
      other.accountId !== accountId &&
      (looksSame(other.name, name) ||
        (confirmedName !== null && looksSame(other.confirmedName, confirmedName))),
  );

/**
 * 名札は、メンバーとサーバーが組めば入れ替えられるので、確かめたときの名前を並べて出す文
 * @returns 同じ名前で、ほかに同じ名前の人もいなければ null
 */
export function confirmedText(member: Member, members: readonly Member[]): string | null {
  const { isSelf, confirmedName, confirmedAt } = member;
  if (isSelf) return null;
  if (confirmedName === null) return `${CONFIRMED_NAME}は、控えにありません`;
  const isShared = isNameShared(member, members);
  if (!isRenamed(member) && !isShared) return null;
  const when = isShared && confirmedAt !== null ? `（${timeText(confirmedAt)}に確かめました）` : '';
  return `${CONFIRMED_NAME}：${confirmedName}${when}`;
}

const AGENT_WRITES = {
  'agent-added': '足しました',
  'agent-edited': '直しました',
  'agent-deleted': '消しました',
} as const;

export function noticeText(notice: Notice): string {
  const { kind, name, isSelf, role, title, setting, allowed, agent } = notice;
  const who = isSelf ? 'あなた' : namesText([name]);
  switch (kind) {
    case 'joined':
      return `${who}が参加しました`;
    case 'left':
      return `${who}が抜けました`;
    case 'removed':
      return `オーナーが、${who}を外しました`;
    case 'role-changed':
      return role === null
        ? `${who}のできることが変わりました`
        : `${who}のできることが「${ROLE_NAMES[role]}」になりました`;
    case 'handed-over':
      return `オーナーが、${who}に替わりました`;
    case 'takeover-requested':
      return `${who}が、オーナーの引き継ぎを申し出ました`;
    case 'taken-over':
      return `${who}が、オーナーを引き継ぎました`;
    case 'moved-out':
      return `${who}が${title === null ? '記録' : `「${title}」`}を外へ移しました`;
    case 'agents-changed': {
      if (setting === null || allowed === null) {
        return 'オーナーが、エージェントの設定を変えました';
      }
      const what = setting === 'access' ? 'エージェントに使わせる' : '「人」をエージェントに見せる';
      return `オーナーが、${what}ことを${allowed ? '許しました' : '止めました'}`;
    }
    case 'agent-allowed':
      return allowed === null
        ? `${who}のエージェントの設定が変わりました`
        : `オーナーが、${who}のエージェントに使わせることを${allowed ? '許しました' : '止めました'}`;
    case 'agent-added':
    case 'agent-edited':
    case 'agent-deleted': {
      const by = agent?.name == null ? 'エージェント' : `エージェント「${agent.name}」`;
      // 種類「人」の名前は、知らせに入らない
      const what = agent?.record == null ? '記録' : `「${agent.record}」`;
      return `${who}の${by}が、${what}を${AGENT_WRITES[kind]}`;
    }
  }
}

/** もう入っていない保管庫について、いちばん先に伝えること */
export function departedText({ name, reason }: Departure): string {
  const title = vaultTitle({ name });
  switch (reason) {
    case 'left':
      return `${title}から抜けました。中のものは、この端末からも消しました。`;
    case 'disbanded':
    case 'account-deleted':
      return `${title}はなくなりました。中のものは、この端末からも消しました。`;
    default:
      return `${title}から外れました。中のものは、この端末からも消しました。`;
  }
}

/** オーナーがいないか、いなくなりそうなときの文。いつもどおりなら null */
export function ownerText({
  members,
  managerDetachedBy,
  role,
}: Pick<Household, 'members' | 'managerDetachedBy' | 'role'>): string | null {
  const limits =
    '見る・足す・直す・消すは、いまのできることのまま続けられます。招く・外す・できることを変える・エージェントに使わせることは、できません。';
  if (!members.some((member) => member.role === 'manager')) {
    return `この保管庫には、オーナーがいません。${limits}`;
  }
  if (managerDetachedBy === null || role === 'manager') return null;
  const why =
    managerDetachedBy === 'reset'
      ? 'オーナーのアカウントが作り直されました。'
      : 'オーナーが退会の手続きをしました。';
  return `${why}30 日たつと、オーナーのいない保管庫になります。${limits}`;
}

/** 「見るだけ」の人に出す文 */
export function viewOnlyText({ members }: Pick<Household, 'members'>): string {
  const owner = members.find((member) => member.role === 'manager');
  return `この保管庫は「見るだけ」です。${
    owner ? `直したいときは、オーナーの${namesText([owner.name])}に頼んでください。` : ''
  }`;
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
