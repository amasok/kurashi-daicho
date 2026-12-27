import { decodeBase64Url, encodeBase64Url } from './base64-url.ts';
import type { Bytes } from './bytes.ts';
import {
  type Contact,
  decodeContent,
  encodeContact,
  encodeContent,
  toContact,
  toCount,
  toFields,
  toText,
} from './content.ts';
import { CryptoError } from './error.ts';
import { recordAdditionalData } from './record.ts';
import { open, seal } from './seal.ts';
import { type InviteSecret, KEY_LENGTH } from './secrets.ts';

/** 招待と申し込みの中身を暗号化する鍵。招待の秘密から導く */
export interface InviteKey {
  readonly kind: 'invite';
  readonly key: CryptoKey;
}

/** どの招待か。開くときに 1 つでも違えば失敗する */
export interface InviteContext {
  /** 家族の保管庫の ID */
  readonly vault: string;
  /** 招いたときの、保管庫の鍵の版 */
  readonly keyVersion: number;
  /** 招待の ID */
  readonly invite: string;
}

/** 招待の中身。管理者が、招く人に伝える。名前は、出す前に domain の shownHouseholdName を通す */
export interface HouseholdInvite {
  /** 家族の名前 */
  readonly household: string;
  readonly manager: Contact & {
    readonly name: string;
    /** 代 */
    readonly term: number;
  };
}

/** 申し込みの中身。招かれた人が、管理者に伝える。名前は、出す前に shownHouseholdName を通す */
export type HouseholdRequest = Contact & { readonly name: string };

/** 招待と申し込みは 1 つずつで、書き直さない */
const CONTENT_VERSION = 1;

/** リンクの `#` の後ろに入れる形 (base64url の 43 文字) にする */
export function formatInviteSecret(secret: InviteSecret): string {
  if (secret.length !== KEY_LENGTH) throw new CryptoError('invalid-input');
  return encodeBase64Url(secret);
}

/** リンクの `#` の後ろを読む。形が違えば undefined。使い終わったら 0 で埋める */
export function parseInviteSecret(text: string): InviteSecret | undefined {
  return decodeBase64Url(text, KEY_LENGTH) as InviteSecret | undefined;
}

export async function sealInvite(
  inviteKey: InviteKey,
  context: InviteContext,
  { household, manager }: HouseholdInvite,
): Promise<Bytes> {
  const content = encodeContent({
    vault: toText(context.vault),
    household: toText(household),
    manager: {
      ...encodeContact(manager),
      name: toText(manager.name),
      term: toCount(manager.term),
    },
  });
  return seal(inviteKey.key, additionalData('household-invite', context), content);
}

export async function openInvite(
  inviteKey: InviteKey,
  context: InviteContext,
  sealed: Bytes,
): Promise<HouseholdInvite> {
  const content = decodeContent(
    await open(inviteKey.key, additionalData('household-invite', context), sealed),
  );
  if (content.vault !== context.vault) throw new CryptoError('invalid-input');
  const manager = toFields(content.manager);
  return {
    household: toText(content.household),
    manager: { ...toContact(manager), name: toText(manager.name), term: toCount(manager.term) },
  };
}

export async function sealRequest(
  inviteKey: InviteKey,
  context: InviteContext,
  request: HouseholdRequest,
): Promise<Bytes> {
  const content = encodeContent({ ...encodeContact(request), name: toText(request.name) });
  return seal(inviteKey.key, additionalData('household-request', context), content);
}

export async function openRequest(
  inviteKey: InviteKey,
  context: InviteContext,
  sealed: Bytes,
): Promise<HouseholdRequest> {
  const content = decodeContent(
    await open(inviteKey.key, additionalData('household-request', context), sealed),
  );
  return { ...toContact(content), name: toText(content.name) };
}

function additionalData(
  type: 'household-invite' | 'household-request',
  { vault, keyVersion, invite }: InviteContext,
): Bytes {
  return recordAdditionalData({ vault, keyVersion, type, id: invite, version: CONTENT_VERSION });
}
