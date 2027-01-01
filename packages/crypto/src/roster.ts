import { type Bytes, equalInConstantTime, sha256 } from './bytes.ts';
import {
  type Contact,
  decodeContent,
  encodeContact,
  encodeContent,
  encodeNamedContact,
  isSameContact,
  type NamedContact,
  requireDistinct,
  toCount,
  toList,
  toNamedContact,
  toText,
} from './content.ts';
import { CryptoError } from './error.ts';
import { type ExchangeKeyPair, rosterSealKeyFor, toExchangePublicKey } from './exchange.ts';
import type { NotedMember } from './notes.ts';
import { recordAdditionalData, type RecordKey } from './record.ts';
import { open, seal } from './seal.ts';

/** 名簿の印を暗号化する、2 人だけの鍵。共有の VK を包む鍵とは別のもの */
export interface RosterSealKey {
  readonly kind: 'roster-seal';
  readonly key: CryptoKey;
}

/** どの名簿か。開くときに 1 つでも違えば失敗する */
export interface RosterContext {
  /** 共有の保管庫の ID */
  readonly vault: string;
  /** 名簿を暗号化した、保管庫の鍵の版 */
  readonly keyVersion: number;
  /**
   * 印を付けたオーナーの代。古さは (代, 版) の順で比べる。見たことのある名簿の代より前なら、
   * 版が大きくても、開く前に断る。前のオーナーは、前の代の名簿をいつまでも作れるため
   */
  readonly term: number;
  /** 名簿の版。1 から始め、書き直すたびに進める */
  readonly version: number;
}

export interface SealedRoster {
  readonly roster: Bytes;
  /** オーナーのほかの全員の印。頼めば、オーナーの分も。包みと同じ 61 バイト */
  readonly seals: readonly { readonly account: string; readonly seal: Bytes }[];
}

/** オーナーが選んだ「あとを頼む人」(docs/takeover.md)。名前は、オーナーが確かめたときのもの */
export interface Successor extends Contact {
  readonly name: string;
}

export interface Roster {
  /** 名前は、あとを頼む人を選んでいる間だけ入る */
  readonly members: readonly NamedContact[];
  readonly successor?: Successor;
}

const DIGEST_LENGTH = 32;
/** サーバーが受け取る名簿の、平文の大きさ (contract の rosterContentSchema) */
const MAX_ROSTER_BYTES = 2048;
/** 8 人分でも、上の大きさに収まる長さ */
const SHORT_NAME_LENGTH = 16;

/**
 * 名簿と、オーナーのほかの全員の印を作る
 * @param recordKey 共有の VK の記録の鍵
 * @param members オーナーも、名前で招いている人も入れた全員。公開鍵は控えからだけ取る
 * @param successor あとを頼む人。はじめて選ぶときは控えから、書き写すときは `openRoster` が返したものから取る。
 * サーバーの言う ID から作らない。別の人に印を付けさせられる
 * @param sealsManager オーナーの分の印も付けるか。付けないと、あとを頼む人を取り消したことに、オーナーの別の端末が
 * 気づけず、前に選んだ人の、古い名簿での引き継ぎを受け入れてしまう
 */
export async function sealRoster(
  recordKey: RecordKey,
  manager: { readonly account: string; readonly keyPair: ExchangeKeyPair },
  context: RosterContext,
  members: readonly NotedMember[],
  successor?: Successor,
  sealsManager = successor !== undefined,
): Promise<SealedRoster> {
  requireDistinct(members);
  requireListed(members, { account: manager.account, publicKey: manager.keyPair.publicKey });
  const content = successor
    ? encodeWithSuccessor(manager.account, members, successor, context)
    : encodeContent({ members: members.map(encodeContact) });
  // 待つ間に元のバッファが変わっても、名簿に入れた公開鍵で印を付ける
  const keyPair = {
    privateKey: manager.keyPair.privateKey,
    publicKey: toExchangePublicKey(manager.keyPair.publicKey),
  };
  const { members: listed } = toRoster(content, context);
  const digest = await sha256(content);
  const recipients = sealsManager
    ? listed
    : listed.filter(({ account }) => account !== manager.account);
  const seals = await Promise.all(
    recipients.map(async ({ account, publicKey }) => {
      const { key } = await rosterSealKeyFor(keyPair, publicKey);
      return { account, seal: await seal(key, sealAdditionalData(context, account), digest) };
    }),
  );
  return { roster: await seal(recordKey.key, rosterAdditionalData(context), content), seals };
}

/**
 * 名簿を、自分への印と一緒に開く。VK はメンバー全員が持つので、印がなければ信じない。
 * @param recipient 開く人のアカウントの ID
 */
export async function openRoster(
  recordKey: RecordKey,
  rosterSealKey: RosterSealKey,
  context: RosterContext & { readonly recipient: string },
  sealed: { readonly roster: Bytes; readonly seal: Bytes },
): Promise<Roster> {
  const { recipient } = context;
  const [content, digest] = await Promise.all([
    open(recordKey.key, rosterAdditionalData(context), sealed.roster),
    open(rosterSealKey.key, sealAdditionalData(context, recipient), sealed.seal, DIGEST_LENGTH),
  ]);
  if (!equalInConstantTime(await sha256(content), digest)) throw new CryptoError('invalid-input');
  const roster = toRoster(content, context);
  if (!roster.members.some(({ account }) => account === recipient)) {
    throw new CryptoError('invalid-input');
  }
  return roster;
}

/** 印は鍵の版に結び付いていない。VK を持つ人が、選んだことの残る名簿を、後の版の VK で包み直すのを断る */
function toRoster(content: Bytes, { keyVersion }: Pick<RosterContext, 'keyVersion'>): Roster {
  const fields = decodeContent(content);
  const members = toList(fields.members, toNamedContact);
  requireDistinct(members);
  if (fields.successor === undefined) return { members };
  if (toCount(fields.keyVersion) !== keyVersion) throw new CryptoError('invalid-input');
  const chosen = toText(fields.successor);
  const found = members.find(({ account }) => account === chosen);
  if (found?.name === undefined) throw new CryptoError('invalid-input');
  return { members, successor: { ...found, name: found.name } };
}

/** 選べるのは、確かめたときの名前のある、オーナーのほかの人。招待中の人は選べない */
function encodeWithSuccessor(
  manager: string,
  members: readonly NotedMember[],
  successor: Successor,
  { keyVersion }: Pick<RosterContext, 'keyVersion'>,
): Bytes {
  const listed = members.find((member) => isSameContact(member, successor));
  if (!listed || listed.isInvited || successor.account === manager) {
    throw new CryptoError('invalid-input');
  }
  const named = members.map(({ account, publicKey, name }) => ({
    ...{ account, publicKey },
    name: account === successor.account ? toText(successor.name) : name,
  }));
  const encode = (shown: (name: string) => string) =>
    encodeContent({
      members: named.map(({ name, ...contact }) =>
        encodeNamedContact({ ...contact, name: name === undefined ? undefined : shown(name) }),
      ),
      successor: successor.account,
      keyVersion: toCount(keyVersion),
    });
  const full = encode((name) => name);
  const content = full.length <= MAX_ROSTER_BYTES ? full : encode(shorten);
  if (content.length > MAX_ROSTER_BYTES) throw new CryptoError('invalid-input');
  return content;
}

/** 絵文字の途中で切れたら、残った半分も落とす */
const shorten = (name: string): string =>
  name.slice(0, SHORT_NAME_LENGTH).replace(/\p{Surrogate}/gu, '');

function requireListed(members: readonly Contact[], contact: Contact): void {
  if (!members.some((member) => isSameContact(member, contact))) {
    throw new CryptoError('invalid-input');
  }
}

function rosterAdditionalData({ vault, keyVersion, version }: RosterContext): Bytes {
  return recordAdditionalData({ vault, keyVersion, type: 'household-roster', id: vault, version });
}

/** 鍵の版の所に代を入れる。印の鍵は VK ではなく、その代のオーナーの鍵から導くため */
function sealAdditionalData({ vault, term, version }: RosterContext, recipient: string): Bytes {
  return recordAdditionalData({
    vault,
    keyVersion: term,
    type: 'household-roster-seal',
    id: recipient,
    version,
  });
}
