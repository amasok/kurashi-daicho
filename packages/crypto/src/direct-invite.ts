import type { Bytes } from './bytes.ts';
import {
  decodeContent,
  encodeContent,
  type InvitedRole,
  toCount,
  toFields,
  toRole,
  toText,
  toTime,
} from './content.ts';
import { CryptoError } from './error.ts';
import { recordAdditionalData } from './record.ts';
import { open, seal } from './seal.ts';

/** 名前の招待の中身を暗号化する、2 人だけの鍵。共有の VK を包む鍵とは別のもの */
export interface DirectInviteKey {
  readonly kind: 'direct-invite';
  readonly key: CryptoKey;
}

/** どの招待か。開くときに 1 つでも違えば失敗する */
export interface DirectInviteContext {
  /** 共有の保管庫の ID */
  readonly vault: string;
  /** 招いたときの、保管庫の鍵の版 */
  readonly keyVersion: number;
  /** 招待の ID */
  readonly invite: string;
  /** 招いたオーナーのアカウントの ID。鍵に使った公開鍵の持ち主として、相手の控えにあるもの */
  readonly manager: string;
  /** 宛先のアカウントの ID */
  readonly recipient: string;
}

/** 名前は、出す前に domain の shownHouseholdName を通す */
export interface DirectInvite {
  /** 保管庫の名前 */
  readonly household: string;
  readonly manager: {
    readonly name: string;
    /** 代 */
    readonly term: number;
  };
  /** できること。受け取る端末は、サーバーが返した権限と違えば止める */
  readonly role: InvitedRole;
  /** 期限 (1970 年からのミリ秒)。この時刻から後は開けない */
  readonly expiresAt: number;
}

/** 招待は書き直さない */
const CONTENT_VERSION = 1;

export async function sealDirectInvite(
  directInviteKey: DirectInviteKey,
  context: DirectInviteContext,
  { household, manager, role, expiresAt }: DirectInvite,
): Promise<Bytes> {
  const content = encodeContent({
    vault: toText(context.vault),
    household: toText(household),
    manager: {
      account: toText(context.manager),
      name: toText(manager.name),
      term: toCount(manager.term),
    },
    recipient: toText(context.recipient),
    role: toRole(role),
    expiresAt: toTime(expiresAt),
  });
  return seal(directInviteKey.key, additionalData(context), content);
}

/**
 * @param now いまの時刻 (1970 年からのミリ秒)。期限を過ぎていれば `expired` で断る
 */
export async function openDirectInvite(
  directInviteKey: DirectInviteKey,
  context: DirectInviteContext,
  sealed: Bytes,
  now: number,
): Promise<DirectInvite> {
  const content = decodeContent(await open(directInviteKey.key, additionalData(context), sealed));
  const manager = toFields(content.manager);
  // 申し込む人は、ほかの人の公開鍵を自分のものとして出せる。その人の控えを使って、
  // 公開鍵の本当の持ち主からの招待を、別の人からのものに見せられないようにする
  if (
    content.vault !== context.vault ||
    manager.account !== context.manager ||
    content.recipient !== context.recipient
  ) {
    throw new CryptoError('invalid-input');
  }
  const invite = {
    household: toText(content.household),
    manager: { name: toText(manager.name), term: toCount(manager.term) },
    role: toRole(content.role),
    expiresAt: toTime(content.expiresAt),
  };
  // 時刻が数でないときも、期限の中とはみなさない
  if (!(now < invite.expiresAt)) throw new CryptoError('expired');
  return invite;
}

function additionalData({ vault, keyVersion, invite }: DirectInviteContext): Bytes {
  return recordAdditionalData({
    vault,
    keyVersion,
    type: 'household-direct-invite',
    id: invite,
    version: CONTENT_VERSION,
  });
}
