// 暗号化して渡す JSON の中身。開けたことは作った人を示すだけなので、形もここで確かめる
import { decodeBase64Url, encodeBase64Url } from './base64-url.ts';
import { type Bytes, uint32, utf8 } from './bytes.ts';
import { CryptoError } from './error.ts';
import { type ExchangePublicKey, PUBLIC_KEY_LENGTH, toExchangePublicKey } from './exchange.ts';

/** 中身の形の版 */
const CONTENT_FORMAT = 1;

/** 公開鍵を確かめた相手 */
export interface Contact {
  /** アカウントの ID */
  readonly account: string;
  readonly publicKey: ExchangePublicKey;
}

/** 招く人にできること。`view` は見るだけ、`edit` は編集できる */
export type InvitedRole = 'view' | 'edit';

/** 公開鍵と、確かめたときの名前 */
export interface NamedContact extends Contact {
  /** 前の版で確かめた人にはない。長いままためないように、入れる前にも domain の shownHouseholdName を通す */
  readonly name?: string;
}

type Fields = Readonly<Record<string, unknown>>;

export function encodeContent(fields: Fields): Bytes {
  return utf8(JSON.stringify({ format: CONTENT_FORMAT, ...fields }));
}

/** 知らない項目は無視する。JSON の例外には中身の一部が入るので、持ち出さない */
export function decodeContent(plaintext: Bytes): Fields {
  let content: unknown;
  try {
    content = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext));
  } catch {
    throw new CryptoError('invalid-input');
  }
  const fields = toFields(content);
  if (fields.format !== CONTENT_FORMAT) throw new CryptoError('unsupported-format');
  return fields;
}

export function toFields(value: unknown): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CryptoError('invalid-input');
  }
  return value as Fields;
}

/** 空の文字列と、対になっていないサロゲートを断る */
export function toText(value: unknown): string {
  if (typeof value !== 'string' || value === '' || !value.isWellFormed()) {
    throw new CryptoError('invalid-input');
  }
  return value;
}

/** 1 から始まる番号 (鍵の版と代) */
export function toCount(value: unknown): number {
  if (typeof value !== 'number' || value === 0) throw new CryptoError('invalid-input');
  uint32(value);
  return value;
}

/** 1970 年からのミリ秒 */
export function toTime(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new CryptoError('invalid-input');
  }
  return value;
}

export function toRole(value: unknown): InvitedRole {
  if (value !== 'view' && value !== 'edit') throw new CryptoError('invalid-input');
  return value;
}

export function toList<Item>(value: unknown, read: (item: unknown) => Item): Item[] {
  if (!Array.isArray(value)) throw new CryptoError('invalid-input');
  return value.map(read);
}

export function encodeContact({ account, publicKey }: Contact) {
  return {
    account: toText(account),
    publicKey: encodeBase64Url(toExchangePublicKey(publicKey)),
  };
}

export function toContact(value: unknown): Contact {
  const { account, publicKey } = toFields(value);
  const bytes = decodeBase64Url(toText(publicKey), PUBLIC_KEY_LENGTH);
  if (!bytes) throw new CryptoError('invalid-input');
  return { account: toText(account), publicKey: toExchangePublicKey(bytes) };
}

export const encodeNamedContact = ({
  name,
  ...contact
}: Contact & { readonly name?: string | undefined }) => ({
  ...encodeContact(contact),
  ...(name === undefined ? {} : { name: toText(name) }),
});

export function toNamedContact(value: unknown): NamedContact {
  const { name } = toFields(value);
  return { ...toContact(value), ...(name === undefined ? {} : { name: toText(name) }) };
}

/**
 * 名前は、なくても使える。人も名前も多くて置ける大きさを超えるときは、書けなくなるよりも、名前を落とす
 * @param encode 名前を落とす関数を受け取って、中身を作る
 */
export function encodeWithNames(
  maxBytes: number,
  encode: (
    named: <Named extends NamedContact>(
      contact: Named,
    ) => Omit<Named, 'name'> & { readonly name?: string | undefined },
  ) => Fields,
): Bytes {
  const content = encodeContent(encode((contact) => contact));
  return content.length <= maxBytes
    ? content
    : encodeContent(encode((contact) => ({ ...contact, name: undefined })));
}

export function isSameContact(a: Contact, b: Contact): boolean {
  return a.account === b.account && encodeContact(a).publicKey === encodeContact(b).publicKey;
}

/** 同じ人が 2 度あると、どちらの公開鍵を信じるかが決まらない */
export function requireDistinct(contacts: readonly Contact[]): void {
  if (new Set(contacts.map(({ account }) => account)).size !== contacts.length) {
    throw new CryptoError('invalid-input');
  }
}
