import { type Bytes, equalInConstantTime, sha256 } from './bytes.ts';
import {
  type Contact,
  decodeContent,
  encodeContact,
  encodeContent,
  isSameContact,
  requireDistinct,
  toContact,
  toList,
} from './content.ts';
import { CryptoError } from './error.ts';
import { type ExchangeKeyPair, rosterSealKeyFor, toExchangePublicKey } from './exchange.ts';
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
  /** オーナーのほかの全員の印。包みと同じ 61 バイト */
  readonly seals: readonly { readonly account: string; readonly seal: Bytes }[];
}

const DIGEST_LENGTH = 32;

/**
 * 名簿と、オーナーのほかの全員の印を作る。
 * オーナーの分は、自分の控えから作り直せるので付けない。
 * @param recordKey 共有の VK の記録の鍵
 * @param members オーナーも、名前で招いている人も入れた全員。公開鍵は控えからだけ取る
 */
export async function sealRoster(
  recordKey: RecordKey,
  manager: { readonly account: string; readonly keyPair: ExchangeKeyPair },
  context: RosterContext,
  members: readonly Contact[],
): Promise<SealedRoster> {
  requireDistinct(members);
  requireListed(members, { account: manager.account, publicKey: manager.keyPair.publicKey });
  const content = encodeContent({ members: members.map(encodeContact) });
  // 待つ間に元のバッファが変わっても、名簿に入れた公開鍵で印を付ける
  const keyPair = {
    privateKey: manager.keyPair.privateKey,
    publicKey: toExchangePublicKey(manager.keyPair.publicKey),
  };
  const listed = toMembers(content);
  const digest = await sha256(content);
  const recipients = listed.filter(({ account }) => account !== manager.account);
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
): Promise<Contact[]> {
  const { recipient } = context;
  const [content, digest] = await Promise.all([
    open(recordKey.key, rosterAdditionalData(context), sealed.roster),
    open(rosterSealKey.key, sealAdditionalData(context, recipient), sealed.seal, DIGEST_LENGTH),
  ]);
  if (!equalInConstantTime(await sha256(content), digest)) throw new CryptoError('invalid-input');
  const members = toMembers(content);
  if (!members.some(({ account }) => account === recipient)) throw new CryptoError('invalid-input');
  return members;
}

function toMembers(content: Bytes): Contact[] {
  const members = toList(decodeContent(content).members, toContact);
  requireDistinct(members);
  return members;
}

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
