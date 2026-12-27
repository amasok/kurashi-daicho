import {
  type ConfirmedContact,
  CryptoError,
  openContacts,
  rememberContact,
  sealContacts,
} from '@torisetsu/crypto';
import type { HouseholdKeys } from '../../vault/index.ts';
import type { OwnKeys } from './keys.ts';
import type { Versioned } from './ports.ts';
import type { Member } from './state.ts';

// 相手の控え。リンクで確かめ合った相手の公開鍵と名前を、保管庫をまたいで覚える

/** 開いた相手の控え */
export interface ContactBook {
  /** 自分だけの保管庫の ID */
  readonly personal: string;
  /** まだなければ 0 */
  readonly version: number;
  readonly list: readonly ConfirmedContact[];
}

/** @returns 開けなければ null。覚えた相手を失わないように、上から書かない */
export async function openBook(
  { accountId, notesKey }: Pick<OwnKeys, 'accountId' | 'notesKey'>,
  personal: string | undefined,
  stored: Versioned | null,
): Promise<ContactBook | null> {
  if (personal === undefined) return null;
  if (!stored) return { personal, version: 0, list: [] };
  const { version, content } = stored;
  try {
    const context = { vault: personal, account: accountId, version };
    return { personal, version, list: await openContacts(notesKey, context, content) };
  } catch {
    return null;
  }
}

/**
 * 確かめた相手を足した控えと、サーバーに置く形
 * @returns 前に確かめた公開鍵と違うか、自分なら null
 */
export async function remember(
  { accountId, notesKey }: Pick<OwnKeys, 'accountId' | 'notesKey'>,
  { personal, version: before, list }: ContactBook,
  contact: ConfirmedContact,
): Promise<{ readonly book: ContactBook; readonly sealed: Versioned } | null> {
  const version = before + 1;
  try {
    const next = rememberContact(accountId, list, contact);
    const context = { vault: personal, account: accountId, version };
    const content = await sealContacts(notesKey, context, next);
    return { book: { personal, version, list: next }, sealed: { version, content } };
  } catch (error) {
    if (error instanceof CryptoError) return null;
    throw error;
  }
}

/** 端末に置く、相手の名前。招く相手を選ぶときは、まだ鍵を開いていないため */
export const withPeople = <Keys extends HouseholdKeys>(
  keys: Keys,
  book: ContactBook | null,
  now: number,
): Keys =>
  book
    ? {
        ...keys,
        contacts: {
          version: book.version,
          openedAt: now,
          people: book.list.map(({ account, name, confirmedAt }) => ({
            account,
            name,
            confirmedAt,
          })),
        },
      }
    : keys;

/**
 * 確かめたときの名前。リンクで自分が確かめたもの、保管庫の控えにあるもの、招いた人の順に探す。
 * どれも本人の鍵でしか書けず、サーバーが返す名札は使わない
 * @param people 端末にある、相手の控え
 */
export function confirmedOf(
  account: string,
  people: HouseholdKeys['contacts'],
  keys: Pick<HouseholdKeys, 'memberNames' | 'manager' | 'former'> | undefined,
): Pick<Member, 'confirmedName' | 'confirmedAt'> {
  const contact = people?.people.find((person) => person.account === account);
  if (contact) return { confirmedName: contact.name, confirmedAt: contact.confirmedAt };
  const owner =
    keys && [...(keys.former ?? []), keys.manager].find((noted) => noted.account === account);
  return { confirmedName: keys?.memberNames?.[account] ?? owner?.name ?? null, confirmedAt: null };
}

/** 端末にあるうちの、最後に開いたもの */
export const peopleIn = (keys: readonly HouseholdKeys[]): HouseholdKeys['contacts'] =>
  keys
    .flatMap(({ contacts }) => contacts ?? [])
    .reduce<HouseholdKeys['contacts']>(
      (newest, contacts) => (contacts.openedAt > (newest?.openedAt ?? 0) ? contacts : newest),
      undefined,
    );
