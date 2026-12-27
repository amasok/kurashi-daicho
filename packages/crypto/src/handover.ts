import type { Bytes } from './bytes.ts';
import {
  type Contact,
  decodeContent,
  encodeContact,
  encodeNamedContact,
  encodeWithNames,
  type NamedContact,
  requireDistinct,
  toContact,
  toCount,
  toList,
  toNamedContact,
} from './content.ts';
import { CryptoError } from './error.ts';
import type { NotedMember } from './notes.ts';
import { recordAdditionalData } from './record.ts';
import { open, seal } from './seal.ts';

/** 引き継ぎの伝言を暗号化する、2 人だけの鍵。共有の VK を包む鍵とは別のもの */
export interface HandoverKey {
  readonly kind: 'handover';
  readonly key: CryptoKey;
}

/** どの伝言か。開くときに 1 つでも違えば失敗する */
export interface HandoverContext {
  /** 保管庫の ID */
  readonly vault: string;
  /** 伝言を受け取る人のアカウントの ID */
  readonly recipient: string;
  /** 新しい代。はじめのオーナーが 1 なので、2 から始まる */
  readonly term: number;
  /** 引き継いだときの、保管庫の鍵の版 */
  readonly keyVersion: number;
}

export interface Handover {
  /** 新しいオーナー */
  readonly manager: Contact;
  /** いまのメンバー全員。名前は、いまのオーナーが確かめたときのもの。新しいオーナーへの伝言にだけ入る */
  readonly members?: readonly NamedContact[];
}

const FIRST_HANDOVER_TERM = 2;
/** サーバーが受け取る伝言の、平文の大きさ (contract の handoverContentSchema) */
const MAX_HANDOVER_BYTES = 2048;

/**
 * @param members いまのメンバー全員 (伝言を作る、いまのオーナーも)。受け取るのが新しいオーナーのときだけ、伝言に入る。
 * 招待中の人は、入れたら断る。伝言に印は入らないので、新しいオーナーが、鍵を渡す相手とみなしてしまうため
 */
export async function sealHandover(
  handoverKey: HandoverKey,
  context: HandoverContext,
  manager: Contact,
  members: readonly NotedMember[],
): Promise<Bytes> {
  requireMembers(manager, members);
  if (members.some(({ isInvited }) => isInvited)) throw new CryptoError('invalid-input');
  const content = encodeWithNames(MAX_HANDOVER_BYTES, (named) => ({
    manager: encodeContact(manager),
    term: toCount(context.term),
    keyVersion: toCount(context.keyVersion),
    ...(context.recipient === manager.account
      ? { members: members.map((it) => encodeNamedContact(named(it))) }
      : {}),
  }));
  return seal(handoverKey.key, additionalData(context), content);
}

export async function openHandover(
  handoverKey: HandoverKey,
  context: HandoverContext,
  sealed: Bytes,
): Promise<Handover> {
  const content = decodeContent(await open(handoverKey.key, additionalData(context), sealed));
  if (content.term !== context.term || content.keyVersion !== context.keyVersion) {
    throw new CryptoError('invalid-input');
  }
  const manager = toContact(content.manager);
  if (context.recipient !== manager.account) return { manager };
  const members = toList(content.members, toNamedContact);
  requireMembers(manager, members);
  return { manager, members };
}

/** 新しいオーナーも、同じ公開鍵でメンバーの中にいる */
function requireMembers(manager: Contact, members: readonly Contact[]): void {
  requireDistinct(members);
  const listed = members.find(({ account }) => account === manager.account);
  if (!listed || encodeContact(listed).publicKey !== encodeContact(manager).publicKey) {
    throw new CryptoError('invalid-input');
  }
}

function additionalData({ vault, recipient, term, keyVersion }: HandoverContext): Bytes {
  if (term < FIRST_HANDOVER_TERM) throw new CryptoError('invalid-input');
  return recordAdditionalData({
    vault,
    keyVersion,
    type: 'household-handover',
    id: recipient,
    version: term,
  });
}
