import type { Bytes } from './bytes.ts';
import {
  decodeContent,
  encodeContact,
  encodeNamedContact,
  encodeWithNames,
  type NamedContact,
  requireDistinct,
  toCount,
  toFields,
  toList,
  toNamedContact,
} from './content.ts';
import { CryptoError } from './error.ts';
import { recordAdditionalData } from './record.ts';
import { open, seal } from './seal.ts';
import { type InviteSecret, KEY_LENGTH } from './secrets.ts';

/** 控えの鍵。AK から導くので、本人しか読めず、書けない */
export interface NotesKey {
  readonly kind: 'notes';
  readonly key: CryptoKey;
}

/** 控えの置き場所。開くときに 1 つでも違えば失敗する */
export interface NotesContext {
  /** 保管庫の ID */
  readonly vault: string;
  /** 控えの持ち主のアカウントの ID */
  readonly account: string;
  /** 控えの版。1 から始め、書き直すたびに進める */
  readonly version: number;
}

/** 名前は、招待の中身にあったもの。参加したときに確かめたオーナーにだけある */
export interface NotedManager extends NamedContact {
  /** 代 */
  readonly term: number;
  /** 次の人に引き継いだときの、保管庫の鍵の版。最後の 1 人 (いまのオーナー) にはない */
  readonly lastKeyVersion?: number;
}

export interface NotedMember extends NamedContact {
  /** 名前で招いて、まだ受けたことを見ていない人。鍵を入れ替えても、新しい鍵を渡さない */
  readonly isInvited?: true;
}

/** 確かめた相手の公開鍵 */
export interface HouseholdNotes {
  /**
   * オーナーを代の順に。自分がオーナーなら、最後が自分。
   * D1 を戻して前のオーナーに戻ったら、その人より後を取り除き、いまのオーナーとして書く
   */
  readonly managers: readonly NotedManager[];
  /** オーナーだけが持つ、鍵を渡す相手。自分は入れない。引き継ぎの伝言には、招待中の人を除き、自分を足して渡す */
  readonly members?: readonly NotedMember[];
}

/** AK の版。いまは替える操作がないので、常に 1 */
export const ACCOUNT_KEY_VERSION = 1;
/** サーバーが受け取る控えの、平文の大きさ (contract の notesSchema) */
const MAX_NOTES_BYTES = 4096;
/** 招待の秘密は書き直さない */
const INVITE_SECRET_VERSION = 1;

export async function sealNotes(
  notesKey: NotesKey,
  context: NotesContext,
  { managers, members }: HouseholdNotes,
): Promise<Bytes> {
  requireConsistent({ managers, members: members ?? [] });
  const content = encodeWithNames(MAX_NOTES_BYTES, (named) => ({
    managers: managers.map((manager) => ({
      ...encodeNamedContact(named(manager)),
      term: toCount(manager.term),
      ...(manager.lastKeyVersion === undefined
        ? {}
        : { lastKeyVersion: toCount(manager.lastKeyVersion) }),
    })),
    ...(members ? { members: members.map((it) => encodeNotedMember(named(it))) } : {}),
  }));
  return seal(notesKey.key, notesAdditionalData(context), content);
}

export async function openNotes(
  notesKey: NotesKey,
  context: NotesContext,
  sealed: Bytes,
): Promise<HouseholdNotes> {
  const content = decodeContent(await open(notesKey.key, notesAdditionalData(context), sealed));
  const managers = toList(content.managers, toNotedManager);
  const members =
    content.members === undefined ? undefined : toList(content.members, toNotedMember);
  requireConsistent({ managers, members: members ?? [] });
  return members ? { managers, members } : { managers };
}

/** 招待の秘密を、オーナーのほかの端末でも使えるように、控えの鍵で暗号化する */
export async function sealInviteSecret(
  notesKey: NotesKey,
  context: { readonly vault: string; readonly invite: string },
  secret: InviteSecret,
): Promise<Bytes> {
  if (secret.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return seal(notesKey.key, inviteSecretAdditionalData(context), secret);
}

/** 使い終わったら 0 で埋める */
export async function openInviteSecret(
  notesKey: NotesKey,
  context: { readonly vault: string; readonly invite: string },
  sealed: Bytes,
): Promise<InviteSecret> {
  const secret = await open(notesKey.key, inviteSecretAdditionalData(context), sealed, KEY_LENGTH);
  return secret as InviteSecret;
}

function toNotedManager(value: unknown): NotedManager {
  const { term, lastKeyVersion } = toFields(value);
  return {
    ...toNamedContact(value),
    term: toCount(term),
    ...(lastKeyVersion === undefined ? {} : { lastKeyVersion: toCount(lastKeyVersion) }),
  };
}

function encodeNotedMember(
  member: Omit<NotedMember, 'name'> & { readonly name?: string | undefined },
) {
  return { ...encodeNamedContact(member), ...(member.isInvited ? { isInvited: true } : {}) };
}

function toNotedMember(value: unknown): NotedMember {
  const { isInvited } = toFields(value);
  if (isInvited !== undefined && isInvited !== true) throw new CryptoError('invalid-input');
  return { ...toNamedContact(value), ...(isInvited ? { isInvited } : {}) };
}

function requireConsistent({ managers, members }: Required<HouseholdNotes>): void {
  requireSuccession(managers);
  requireDistinct(members);
  // 鍵の組は替えないので、同じ人に違う公開鍵があれば誤り
  const publicKeys = new Map<string, string>();
  for (const { account, publicKey } of [...managers, ...members].map(encodeContact)) {
    if ((publicKeys.get(account) ?? publicKey) !== publicKey) {
      throw new CryptoError('invalid-input');
    }
    publicKeys.set(account, publicKey);
  }
}

/** どの版の鍵がどのオーナーからのものかが、1 つに決まる並びだけを通す */
function requireSuccession(managers: readonly NotedManager[]): void {
  const isOrdered = managers.every(({ term, lastKeyVersion }, index) => {
    const next = managers[index + 1];
    if (!next) return lastKeyVersion === undefined;
    return (
      lastKeyVersion !== undefined &&
      term < next.term &&
      lastKeyVersion <= (next.lastKeyVersion ?? Infinity)
    );
  });
  if (managers.length === 0 || !isOrdered) throw new CryptoError('invalid-input');
}

function notesAdditionalData({ vault, account, version }: NotesContext): Bytes {
  return recordAdditionalData({
    vault,
    keyVersion: ACCOUNT_KEY_VERSION,
    type: 'household-notes',
    id: account,
    version,
  });
}

function inviteSecretAdditionalData({ vault, invite }: { vault: string; invite: string }): Bytes {
  return recordAdditionalData({
    vault,
    keyVersion: ACCOUNT_KEY_VERSION,
    type: 'household-invite-secret',
    id: invite,
    version: INVITE_SECRET_VERSION,
  });
}
