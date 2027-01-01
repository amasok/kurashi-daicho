import type { Bytes } from './bytes.ts';
import {
  type Contact,
  decodeContent,
  encodeContact,
  encodeNamedContact,
  encodeWithNames,
  isSameContact,
  type NamedContact,
  requireDistinct,
  toContact,
  toCount,
  toList,
  toNamedContact,
} from './content.ts';
import { CryptoError } from './error.ts';
import {
  type ExchangeKeyPair,
  type ExchangePublicKey,
  handoverKeyFrom,
  rosterSealKeyFrom,
} from './exchange.ts';
import type { NotedMember } from './notes.ts';
import { recordAdditionalData, type RecordKey } from './record.ts';
import { openRoster, type RosterContext, type Successor } from './roster.ts';
import { open, seal } from './seal.ts';

/** オーナーが替わったことの伝言を暗号化する、2 人だけの鍵。共有の VK を包む鍵とは別のもの */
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

/** 譲る伝言と引き継ぎの伝言は、中身が同じ。認証データの種類を分けて、取り違えさせない */
type MessageType = 'household-handover' | 'household-takeover';

const FIRST_HANDOVER_TERM = 2;
/** サーバーが受け取る伝言の、平文の大きさ (contract の handoverContentSchema) */
const MAX_HANDOVER_BYTES = 2048;

/**
 * @param members いまのメンバー全員 (伝言を作る、いまのオーナーも)。受け取るのが新しいオーナーのときだけ、伝言に入る。
 * 招待中の人は、入れたら断る。伝言に印は入らないので、新しいオーナーが、鍵を渡す相手とみなしてしまうため
 */
export function sealHandover(
  handoverKey: HandoverKey,
  context: HandoverContext,
  manager: Contact,
  members: readonly NotedMember[],
): Promise<Bytes> {
  return sealMessage('household-handover', handoverKey, context, manager, members);
}

export function openHandover(
  handoverKey: HandoverKey,
  context: HandoverContext,
  sealed: Bytes,
): Promise<Handover> {
  return openMessage('household-handover', handoverKey, context, sealed);
}

/**
 * あとを頼まれた人が、オーナーになるときに、全員 (自分も、前のオーナーも) へ作る伝言 (docs/takeover.md)。
 * 「オーナーになる」を押すまで作らない。
 *
 * 呼ぶ側が先に、自分への印で開いた名簿の `successor` が自分で、代と鍵の版がいまのもので、(代, 版) が見たことのある
 * ものより前でないことを確かめる
 * @param handoverKey 自分と受け取る人の `handoverKeyFor`
 * @param manager 自分
 * @param members いまのメンバー全員。公開鍵と名前は、前のオーナーの名簿から取る
 */
export function sealTakeover(
  handoverKey: HandoverKey,
  context: HandoverContext,
  manager: Contact,
  members: readonly NamedContact[],
): Promise<Bytes> {
  return sealMessage('household-takeover', handoverKey, context, manager, members);
}

/** 引き継ぎの伝言と、サーバーが一緒に写した、前のオーナーの名簿 */
export interface TakeoverProof {
  readonly message: Bytes;
  readonly roster: Bytes;
  /** 自分への印 */
  readonly seal: Bytes;
}

/**
 * 届いた引き継ぎを確かめる。前のオーナーが名簿に書いた「あとを頼む人」が作った伝言だけを通す。
 *
 * 次の 2 つは、端末が覚えているものと比べるので、呼ぶ側が先に確かめる。名簿の (代, 版) が見たことのあるものより
 * 前でないことと、`recordKey` が、前のオーナーから受け取った、いちばん新しい版の VK であること
 * @param recordKey 伝言と同じ版の VK の記録の鍵
 * @param former 1 つ前までに確かめた、いまのオーナー
 * @param own 受け取る人の鍵の組
 * @returns 新しいオーナー。名前は、前のオーナーが確かめたときのもの。`members` は、受け取るのが新しいオーナーのときだけ
 */
export async function openTakeover(
  recordKey: RecordKey,
  former: { readonly publicKey: ExchangePublicKey; readonly term: number },
  own: ExchangeKeyPair,
  context: HandoverContext & { readonly roster: Pick<RosterContext, 'term' | 'version'> },
  { message, roster, seal: ownSeal }: TakeoverProof,
): Promise<{ readonly manager: Successor; readonly members?: readonly NamedContact[] }> {
  const { vault, recipient, term, keyVersion } = context;
  if (context.roster.term !== former.term || term <= former.term) {
    throw new CryptoError('invalid-input');
  }
  const { members: listed, successor } = await openRoster(
    recordKey,
    await rosterSealKeyFrom(former.publicKey, own),
    { ...context.roster, vault, keyVersion, recipient },
    { roster, seal: ownSeal },
  );
  if (!successor) throw new CryptoError('invalid-input');
  const { manager, members } = await openMessage(
    'household-takeover',
    await handoverKeyFrom(successor.publicKey, own),
    { vault, recipient, term, keyVersion },
    message,
  );
  if (!isSameContact(manager, successor)) throw new CryptoError('invalid-input');
  if (!members) return { manager: successor };
  // 伝言が大きすぎて名前が落ちていても、前のオーナーの名簿から補う
  const nameOf = (member: Contact) => listed.find((one) => isSameContact(one, member))?.name;
  return {
    manager: successor,
    members: members.map((member) => {
      const name = member.name ?? nameOf(member);
      return name === undefined ? member : { ...member, name };
    }),
  };
}

async function sealMessage(
  type: MessageType,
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
  return seal(handoverKey.key, additionalData(type, context), content);
}

async function openMessage(
  type: MessageType,
  handoverKey: HandoverKey,
  context: HandoverContext,
  sealed: Bytes,
): Promise<Handover> {
  const content = decodeContent(await open(handoverKey.key, additionalData(type, context), sealed));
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

function additionalData(
  type: MessageType,
  { vault, recipient, term, keyVersion }: HandoverContext,
): Bytes {
  if (term < FIRST_HANDOVER_TERM) throw new CryptoError('invalid-input');
  return recordAdditionalData({
    vault,
    keyVersion,
    type,
    id: recipient,
    version: term,
  });
}
