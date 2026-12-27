import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, asc, desc, eq, gt, gte, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { Household, HouseholdStore, Outcome, Refusal } from '../application/ports.ts';
import {
  countOperation,
  currentHousehold,
  firstUnmet,
  type HouseholdAccess,
  memberOf,
  ONE_ROW,
  permitted,
  proof,
  standing,
  toOutcome,
  versionBefore,
  WEIGHTS,
  withinLimit,
} from './conditions.ts';
import { householdEvents, householdInvites, householdMembers, households } from './schema.ts';

/** 1 回に返す知らせの数。新しいものから */
const MAX_EVENTS = 200;

/** @param weightPerDay アプリ全体で、1 日に数える、家族の操作の重さ (docs/cost.md) */
export function householdStore(
  d1: D1Database,
  access: HouseholdAccess,
  weightPerDay: number,
): HouseholdStore {
  const db = drizzle(d1);
  return {
    async find(session, since, now) {
      const { accountId } = session;
      const outcome = firstUnmet<Refusal>(standing(access, session, now));
      const allowed = sql`${outcome} IS NULL`;
      const vaultId = currentHousehold(accountId);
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
              permitted(accountId, 'invite'),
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
              sql`${householdEvents.createdAt} >= (SELECT joined.joined_at FROM household_members AS joined WHERE joined.account_id = ${accountId} AND joined.ended_at IS NULL)`,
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

    async create(household, proven) {
      const { id, keyWrap, keyPair, name, memberName, notes } = household;
      const { session, now } = proven;
      const { accountId } = session;
      const same = sql`EXISTS (SELECT 1 FROM households AS made WHERE made.vault_id = ${id} AND made.manager_id = ${accountId} AND made.name = ${name}) AND ${memberOf(accountId, sql`${id}`)}`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['done', sql`NOT (${same})`],
        ['already-in-household', sql`${currentHousehold(accountId)} IS NULL`],
        [
          'id-taken',
          sql`NOT ${access.vaultExists(id)} AND NOT EXISTS (SELECT 1 FROM households AS taken WHERE taken.vault_id = ${id})`,
        ],
        ['key-pair-changed', access.keyPairUsable(accountId, keyPair.publicKey)],
        ['daily-limit', withinLimit(WEIGHTS.create, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.create, now, outcome);
      const version = FIRST_VAULT_KEY_VERSION;
      const [[decided]] = await db.batch([
        decide,
        count,
        access.addKeyPair(d1, { ...keyPair, accountId, createdAt: now }, counted),
        ...access.addHouseholdVault(
          d1,
          { id, keyWrap, ownerId: accountId, createdAt: now },
          counted,
        ),
        db
          .insert(households)
          .select(
            sql`SELECT ${id}, ${accountId}, 1, ${name}, ${version}, 1, ${now} WHERE ${counted}`,
          ),
        db
          .insert(householdMembers)
          .select(
            sql`SELECT ${id}, ${accountId}, ${memberName}, ${version}, 1, ${notes}, 1, 1, ${now}, NULL WHERE ${counted}`,
          ),
      ]);
      return toOutcome(decided);
    },

    async rewrap({ keyVersion, keyWrap }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = currentHousehold(accountId);
      const me = sql`${accountId}`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', sql`${vaultId} IS NOT NULL`],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        // ほかの端末が先に包み直していても、いまの版の鍵を自分で開けるなら、することはない
        ['done', sql`${access.keyWrapOf('account', me, vaultId)} IS NULL`],
        ['not-found', sql`${access.keyWrapOf('member', me, vaultId)} IS NOT NULL`],
      ]);
      const wrap = { accountId, vaultId, keyVersion, keyWrap, createdAt: now };
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        ...access.replaceMemberWrap(d1, wrap, sql`${outcome} IS NULL`),
      ]);
      return toOutcome(decided);
    },
  };
}

function toKeyWrap(account: string | null, member: string | null): Household['keyWrap'] {
  if (account !== null) return { kind: 'account', wrap: account };
  if (member !== null) return { kind: 'member', wrap: member };
  throw new Error('household key wrap is missing');
}
