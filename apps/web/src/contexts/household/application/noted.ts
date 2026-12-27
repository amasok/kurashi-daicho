import type { Contact, NotedMember } from '@torisetsu/crypto';
import type { HouseholdKeys } from '../../vault/index.ts';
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
): readonly Contact[] =>
  noted.filter(({ account }) =>
    [...members, ...directInvites].some(({ accountId }) => accountId === account),
  );

/** 公開鍵が同じか */
export const isSameKey = (
  { publicKey: a }: Pick<Contact, 'publicKey'>,
  { publicKey: b }: Pick<Contact, 'publicKey'>,
): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);
