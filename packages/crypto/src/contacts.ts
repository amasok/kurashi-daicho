import type { Bytes } from './bytes.ts';
import {
  type Contact,
  decodeContent,
  encodeContact,
  encodeContent,
  isSameContact,
  requireDistinct,
  toContact,
  toFields,
  toList,
  toText,
  toTime,
} from './content.ts';
import { CryptoError } from './error.ts';
import { ACCOUNT_KEY_VERSION, type NotesKey } from './notes.ts';
import { recordAdditionalData } from './record.ts';
import { open, seal } from './seal.ts';

/** 覚える人数。超えたら、古いものから外す */
export const MAX_CONTACTS = 50;

/** 相手の控えの置き場所。開くときに 1 つでも違えば失敗する */
export interface ContactsContext {
  /** 自分だけの保管庫の ID */
  readonly vault: string;
  /** 控えの持ち主のアカウントの ID */
  readonly account: string;
  /** 控えの版。1 から始め、書き直すたびに進める */
  readonly version: number;
}

/** リンクで確かめ合った相手。譲る伝言や名簿で知った人は入れない */
export interface ConfirmedContact extends Contact {
  /** 確かめたときに見せていた名前。長いままためないように、入れる前にも domain の shownHouseholdName を通す */
  readonly name: string;
  /** 確かめた日時 (1970 年からのミリ秒) */
  readonly confirmedAt: number;
}

export async function sealContacts(
  notesKey: NotesKey,
  context: ContactsContext,
  contacts: readonly ConfirmedContact[],
): Promise<Bytes> {
  requireAllowed(context, contacts);
  const content = encodeContent({
    contacts: contacts.map((contact) => ({
      ...encodeContact(contact),
      name: toText(contact.name),
      confirmedAt: toTime(contact.confirmedAt),
    })),
  });
  return seal(notesKey.key, additionalData(context), content);
}

export async function openContacts(
  notesKey: NotesKey,
  context: ContactsContext,
  sealed: Bytes,
): Promise<ConfirmedContact[]> {
  const content = decodeContent(await open(notesKey.key, additionalData(context), sealed));
  const contacts = toList(content.contacts, toConfirmedContact);
  requireAllowed(context, contacts);
  return contacts;
}

/**
 * 確かめた相手を足す。もういる人は、名前と日時を新しくする。
 * 鍵の組は替えないので、同じ人に違う公開鍵が来たら、書き換えずに断る。
 * 招待と申し込みの中身のアカウントの ID は、相手が好きに書ける。サーバーが返した相手の ID と
 * 同じことを確かめてから呼ぶ。違うまま入れると、名乗られた本人を後から足せなくなる
 * @param account 控えの持ち主のアカウントの ID。自分は足さない
 */
export function rememberContact(
  account: string,
  contacts: readonly ConfirmedContact[],
  confirmed: ConfirmedContact,
): ConfirmedContact[] {
  if (confirmed.account === account) throw new CryptoError('invalid-input');
  const known = contacts.find((contact) => contact.account === confirmed.account);
  if (known && !isSameContact(known, confirmed)) throw new CryptoError('invalid-input');
  const others = contacts
    .filter((contact) => contact !== known)
    .sort((a, b) => a.confirmedAt - b.confirmedAt);
  return [...others.slice(-(MAX_CONTACTS - 1)), confirmed];
}

function toConfirmedContact(value: unknown): ConfirmedContact {
  const { name, confirmedAt } = toFields(value);
  return { ...toContact(value), name: toText(name), confirmedAt: toTime(confirmedAt) };
}

function requireAllowed({ account }: ContactsContext, contacts: readonly Contact[]): void {
  requireDistinct(contacts);
  if (contacts.length > MAX_CONTACTS || contacts.some((contact) => contact.account === account)) {
    throw new CryptoError('invalid-input');
  }
}

function additionalData({ vault, account, version }: ContactsContext): Bytes {
  return recordAdditionalData({
    vault,
    keyVersion: ACCOUNT_KEY_VERSION,
    type: 'contacts',
    id: account,
    version,
  });
}
