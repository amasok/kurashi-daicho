import type { Contact, NotedMember } from '@torisetsu/crypto';
import type { StoredHousehold } from './ports.ts';

// 保管庫の控えに並ぶ人

type Present = Pick<StoredHousehold, 'members' | 'directInvites'>;

/** 控えの「招待中」を、いまの様子に合わせる。受けた人は外し、取り消した・断られた・切れた人は除く */
export const settledMembers = (
  { members, directInvites }: Present,
  noted: readonly NotedMember[],
): readonly NotedMember[] =>
  noted.flatMap((member) => {
    const { account, publicKey, isInvited } = member;
    if (!isInvited) return [member];
    if (members.some(({ accountId }) => accountId === account)) return [{ account, publicKey }];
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
