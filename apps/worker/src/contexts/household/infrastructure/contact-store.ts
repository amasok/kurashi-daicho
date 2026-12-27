import { eq, type SQL, sql } from 'drizzle-orm';
import type { BatchItem } from 'drizzle-orm/batch';
import { type DrizzleD1Database, drizzle } from 'drizzle-orm/d1';
import type { Versioned } from '../application/ports.ts';
import { accountContacts } from './schema.ts';

// 相手の控え (docs/stage-5.md の「名前で招く」)。1 人に 1 行。中身は、本人の鍵で暗号化してあり、読めない

/** 次に書く版は、これに 1 を足したもの。渡さなければ、確かめることはない */
export const contactsFollow = (accountId: string, contacts: Versioned | undefined): SQL =>
  contacts
    ? sql`coalesce((SELECT kept.version FROM account_contacts AS kept WHERE kept.account_id = ${accountId}), 0) + 1 = ${contacts.version}`
    : sql`1`;

/** 相手の控えを書き直す文。渡さなければ、何もしない */
export function putContacts(
  d1: D1Database,
  accountId: string,
  contacts: Versioned | undefined,
  when: SQL,
): BatchItem<'sqlite'>[] {
  if (!contacts) return [];
  const { version, content } = contacts;
  return [
    drizzle(d1)
      .insert(accountContacts)
      .select(sql`SELECT ${accountId}, ${content}, ${version} WHERE ${when}`)
      .onConflictDoUpdate({
        target: accountContacts.accountId,
        set: { content: sql`excluded.content`, version: sql`excluded.version` },
      }),
  ];
}

export const selectContacts = (db: DrizzleD1Database, accountId: string, allowed: SQL) =>
  db
    .select({ version: accountContacts.version, content: accountContacts.content })
    .from(accountContacts)
    .where(sql`${eq(accountContacts.accountId, accountId)} AND ${allowed}`);
