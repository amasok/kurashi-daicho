import { and, asc, desc, eq, gt, gte, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Refusal, SingleHousehold, SingleHouseholdReader } from '../application/ports.ts';
import {
  firstUnmet,
  type HouseholdAccess,
  MAX_EVENTS,
  ONE_ROW,
  permitted,
  standing,
  versionBefore,
} from './conditions.ts';
import { householdEvents, householdInvites, householdMembers, households } from './schema.ts';

/**
 * 1 つ前の画面が見る保管庫。先に参加したもの。なければ NULL。
 * `shared` の包みを知らない画面なので、それがあるものは、入っていないことにする
 */
const singleHousehold = (access: HouseholdAccess, accountId: string): SQL =>
  sql`(SELECT single.vault_id FROM household_members AS single WHERE single.account_id = ${accountId} AND single.ended_at IS NULL AND ${access.keyWrapOf('shared', sql`single.account_id`, sql`single.vault_id`)} IS NULL ORDER BY single.joined_at, single.vault_id LIMIT 1)`;

/** `/api/household` で見る分。画面が `/api/shared` に移ったら消す (5-6) */
export function singleHouseholdReader(
  d1: D1Database,
  access: HouseholdAccess,
): SingleHouseholdReader {
  const db = drizzle(d1);
  return {
    async find(session, since, now) {
      const { accountId } = session;
      const outcome = firstUnmet<Refusal>(standing(access, session, now));
      const allowed = sql`${outcome} IS NULL`;
      const vaultId = singleHousehold(access, accountId);
      const me = sql`${accountId}`;
      const own = sql`${households.vaultId}`;
      // 1 つの batch で読むので、途中に書き込みが挟まって食い違うことはない
      const [[decided], [found], members, invites, events] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .select({
            id: households.vaultId,
            keyVersion: access.keyVersionOf(own),
            managerId: households.managerId,
            term: households.term,
            name: {
              content: households.name,
              keyVersion: households.nameKeyVersion,
              version: households.nameVersion,
            },
            accountWrap: access.keyWrapOf('account', me, own),
            memberWrap: access.keyWrapOf('member', me, own),
            notes: {
              version: householdMembers.notesVersion,
              term: householdMembers.notesTerm,
              content: householdMembers.notes,
            },
          })
          .from(households)
          .innerJoin(householdMembers, eq(householdMembers.vaultId, households.vaultId))
          .where(
            and(
              eq(households.vaultId, vaultId),
              eq(householdMembers.accountId, accountId),
              allowed,
            ),
          ),
        db
          .select({
            accountId: householdMembers.accountId,
            name: {
              content: householdMembers.name,
              keyVersion: householdMembers.nameKeyVersion,
              version: householdMembers.nameVersion,
            },
            joinedAt: householdMembers.joinedAt,
          })
          .from(householdMembers)
          .where(
            and(eq(householdMembers.vaultId, vaultId), isNull(householdMembers.endedAt), allowed),
          )
          .orderBy(asc(householdMembers.joinedAt), asc(householdMembers.accountId)),
        db
          .select({
            id: householdInvites.id,
            keyVersion: householdInvites.keyVersion,
            secret: householdInvites.secret,
            expiresAt: householdInvites.expiresAt,
            requestedBy: householdInvites.requestedBy,
            requestedAt: householdInvites.requestedAt,
            request: householdInvites.request,
            nameVersion: versionBefore(
              'name_version',
              sql`${householdInvites.vaultId}`,
              sql`${householdInvites.requestedBy}`,
            ),
          })
          .from(householdInvites)
          .where(
            and(
              eq(householdInvites.vaultId, vaultId),
              gt(householdInvites.expiresAt, now),
              permitted(accountId, vaultId, 'invite'),
              allowed,
            ),
          )
          .orderBy(asc(householdInvites.expiresAt), asc(householdInvites.id)),
        db
          .select({
            id: householdEvents.id,
            kind: householdEvents.kind,
            accountId: householdEvents.accountId,
            createdAt: householdEvents.createdAt,
            keyVersion: householdEvents.keyVersion,
            content: householdEvents.content,
          })
          .from(householdEvents)
          .where(
            and(
              eq(householdEvents.vaultId, vaultId),
              gte(householdEvents.createdAt, since),
              // 参加する前の知らせは返さない
              sql`${householdEvents.createdAt} >= (SELECT joined.joined_at FROM household_members AS joined WHERE joined.vault_id = ${householdEvents.vaultId} AND joined.account_id = ${accountId} AND joined.ended_at IS NULL)`,
              allowed,
            ),
          )
          .orderBy(desc(householdEvents.createdAt), asc(householdEvents.id))
          .limit(MAX_EVENTS),
      ]);
      if (!decided) throw new Error('household was not read');
      if (decided.outcome) return { refusal: decided.outcome };
      if (!found) return { household: null };
      const { accountWrap, memberWrap, ...rest } = found;
      return {
        household: {
          ...rest,
          keyWrap: toKeyWrap(accountWrap, memberWrap),
          members,
          invites: invites.map(({ requestedBy, requestedAt, request, nameVersion, ...invite }) => ({
            ...invite,
            request:
              requestedBy === null || requestedAt === null || request === null
                ? null
                : { accountId: requestedBy, content: request, requestedAt, nameVersion },
          })),
          events,
        },
      };
    },

    async current(accountId) {
      const [found] = await db
        .select({ id: sql<string | null>`${singleHousehold(access, accountId)}` })
        .from(ONE_ROW);
      return found?.id ?? undefined;
    },
  };
}

function toKeyWrap(account: string | null, member: string | null): SingleHousehold['keyWrap'] {
  if (account !== null) return { kind: 'account', wrap: account };
  if (member !== null) return { kind: 'member', wrap: member };
  throw new Error('household key wrap is missing');
}
