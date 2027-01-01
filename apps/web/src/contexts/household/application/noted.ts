import type { Contact, HouseholdNotes, NotedMember } from '@torisetsu/crypto';
import type { HouseholdKeys } from '../../vault/index.ts';
import type { ContactBook } from './contacts.ts';
import type { StoredHousehold } from './ports.ts';

// 保管庫の控えに並ぶ人

/** 端末に置く、控えのメンバーの分 */
export type NotedOnDevice = Pick<HouseholdKeys, 'members' | 'memberNames' | 'guests'>;

export const toDevice = (noted: readonly NotedMember[]): NotedOnDevice => ({
  members: noted.map(({ account }) => account),
  memberNames: Object.fromEntries(
    noted.flatMap(({ account, name }) => (name === undefined ? [] : [[account, name]])),
  ),
  guests: noted.flatMap(({ account, isInvited }) => (isInvited ? [account] : [])),
});

type Present = Pick<StoredHousehold, 'members' | 'directInvites'>;

/** 控えの「招待中」を、いまの様子に合わせる。受けた人は外し、取り消した・断られた・切れた人は除く */
export const settledMembers = (
  { members, directInvites }: Present,
  noted: readonly NotedMember[],
): readonly NotedMember[] =>
  noted.flatMap((member) => {
    const { isInvited, ...joined } = member;
    const { account } = joined;
    if (!isInvited) return [member];
    if (members.some(({ accountId }) => accountId === account)) return [joined];
    return directInvites.some(({ accountId }) => accountId === account) ? [member] : [];
  });

/** 名簿に載せる人。控えには、抜けた人も、鍵を入れ替えるまで残っている */
export const presentMembers = (
  { members, directInvites }: Present,
  noted: readonly NotedMember[],
): readonly NotedMember[] =>
  noted.filter(({ account }) =>
    [...members, ...directInvites].some(({ accountId }) => accountId === account),
  );

/**
 * ほかの人に伝える、確かめたときの名前を付ける。相手の控え、保管庫の控え、オーナーだった人なら招待の中身にあった
 * 名前の順に取る (docs/stage-5.md の「確かめたときの名前」)。画面に出す順 (`confirmedOf`) と同じ
 * @param book 相手の控え。開けなければ null
 */
export const withConfirmedNames = (
  members: readonly NotedMember[],
  { managers }: Pick<HouseholdNotes, 'managers'>,
  book: ContactBook | null,
): readonly NotedMember[] =>
  members.map((member) => {
    const isMember = ({ account }: Pick<Contact, 'account'>) => account === member.account;
    const name = book?.list.find(isMember)?.name ?? member.name ?? managers.find(isMember)?.name;
    return name === undefined ? member : { ...member, name };
  });

/** 公開鍵が同じか */
export const isSameKey = (
  { publicKey: a }: Pick<Contact, 'publicKey'>,
  { publicKey: b }: Pick<Contact, 'publicKey'>,
): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);
