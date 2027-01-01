import { MAX_JOINED_HOUSEHOLDS, MAX_OWNED_HOUSEHOLDS } from '@torisetsu/domain/household';
import { FIRST_VAULT_KEY_VERSION } from '@torisetsu/domain/vault';
import { and, asc, desc, eq, gt, gte, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type {
  Household,
  HouseholdStore,
  LiveInvite,
  Outcome,
  PreviousKey,
  Refusal,
} from '../application/ports.ts';
import { contactsFollow, putContacts, selectContacts } from './contact-store.ts';
import {
  countOperation,
  firstUnmet,
  type HouseholdAccess,
  type HouseholdSettings,
  joinedBy,
  MAX_EVENTS,
  memberOf,
  ONE_ROW,
  ownedBy,
  permitted,
  proof,
  standing,
  toOutcome,
  versionBefore,
  WEIGHTS,
  withinLimit,
} from './conditions.ts';
import { selectInvited, selectReceived } from './direct-invite-store.ts';
import {
  NO_HANDOVER_VALUES,
  selectHandoverMessages,
  selectHandoverRequests,
  toMessage,
} from './handovers.ts';
import { firstRoster, rosterFollows, rosterValues, toRoster } from './roster.ts';
import { householdEvents, householdInvites, householdMembers, households } from './schema.ts';
import { cancelOffers, NO_SUCCESSOR_VALUES, selectOffers } from './takeovers.ts';

/** 1 回に返す、もう入っていない保管庫の数。端末は、返ってこないものを消さないだけで済む */
const MAX_ENDED = 100;

export function householdStore(
  d1: D1Database,
  access: HouseholdAccess,
  { weightPerDay }: HouseholdSettings,
): HouseholdStore {
  const db = drizzle(d1);
  return {
    async list(session, now) {
      const { accountId } = session;
      const outcome = firstUnmet<Refusal>(standing(access, session, now));
      const allowed = sql`${outcome} IS NULL`;
      const me = sql`${accountId}`;
      const vault = sql`${households.vaultId}`;
      const mine = sql`(SELECT mine.vault_id FROM household_members AS mine WHERE mine.account_id = ${accountId} AND mine.ended_at IS NULL)`;
      // 1 つの batch で読むので、途中に書き込みが挟まって食い違うことはない
      const [[decided], found, members, invites, left, ended, invited, received, ...rest] =
        await db.batch([
          db.select({ outcome }).from(ONE_ROW),
          db
            .select({
              id: households.vaultId,
              keyVersion: access.keyVersionOf(vault),
              managerId: households.managerId,
              term: households.term,
              name: {
                content: households.name,
                keyVersion: households.nameKeyVersion,
                version: households.nameVersion,
              },
              sharedWrap: access.keyWrapOf('shared', me, vault),
              memberWrap: access.keyWrapOf('member', me, vault),
              notes: {
                version: householdMembers.notesVersion,
                term: householdMembers.notesTerm,
                content: householdMembers.notes,
              },
              latestChange: access.latestChange(vault),
              products: access.productsIn(vault),
              agentAccess: sql<boolean>`${access.agentSettingOf('access', vault)}`.mapWith(Boolean),
              agentPeople: sql<boolean>`${access.agentSettingOf('people', vault)}`.mapWith(Boolean),
              previousKeys: access.previousKeysOf(vault),
              needsNewKey: households.rotationDue,
              needsCheck: households.checkDue,
              versionFloor: households.versionFloor,
              managerDetachedBy: access.detachedByOf(sql`${households.managerId}`),
              roster: households.roster,
              rosterVersion: households.rosterVersion,
              successor: households.successorId,
              takeoverId: households.takeoverId,
              takeoverAt: households.takeoverAt,
              takeoverReadyAt: households.takeoverReadyAt,
              opened: sql<number>`${memberOf(accountId, vault)}`,
            })
            .from(householdMembers)
            .innerJoin(households, eq(households.vaultId, householdMembers.vaultId))
            .where(
              and(
                eq(householdMembers.accountId, accountId),
                isNull(householdMembers.endedAt),
                allowed,
              ),
            )
            .orderBy(asc(householdMembers.joinedAt), asc(householdMembers.vaultId)),
          db
            .select({
              vaultId: householdMembers.vaultId,
              accountId: householdMembers.accountId,
              name: {
                content: householdMembers.name,
                keyVersion: householdMembers.nameKeyVersion,
                version: householdMembers.nameVersion,
              },
              role: householdMembers.role,
              joinedAt: householdMembers.joinedAt,
              agentAllowed: householdMembers.agentAllowed,
            })
            .from(householdMembers)
            .where(
              and(
                sql`${householdMembers.vaultId} IN ${mine}`,
                isNull(householdMembers.endedAt),
                allowed,
              ),
            )
            .orderBy(asc(householdMembers.joinedAt), asc(householdMembers.accountId)),
          db
            .select({
              vaultId: householdInvites.vaultId,
              id: householdInvites.id,
              keyVersion: householdInvites.keyVersion,
              secret: householdInvites.secret,
              role: householdInvites.role,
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
                sql`${householdInvites.vaultId} IN ${mine}`,
                gt(householdInvites.expiresAt, now),
                permitted(accountId, sql`${householdInvites.vaultId}`, 'invite'),
                allowed,
              ),
            )
            .orderBy(asc(householdInvites.expiresAt), asc(householdInvites.id)),
          // 鍵を入れ替えると名札の鍵の版も進むので、いまの版の名札なら、入れ替えた後に出た人
          db
            .select({
              vaultId: householdMembers.vaultId,
              accountId: householdMembers.accountId,
              name: {
                content: householdMembers.name,
                keyVersion: householdMembers.nameKeyVersion,
                version: householdMembers.nameVersion,
              },
            })
            .from(householdMembers)
            .innerJoin(households, eq(households.vaultId, householdMembers.vaultId))
            .where(
              and(
                sql`${householdMembers.vaultId} IN ${mine}`,
                eq(households.managerId, accountId),
                eq(households.rotationDue, true),
                isNotNull(householdMembers.endedAt),
                sql`${householdMembers.nameKeyVersion} = ${access.keyVersionOf(vault)}`,
                allowed,
              ),
            )
            .orderBy(asc(householdMembers.endedAt), asc(householdMembers.accountId)),
          db
            .select({
              id: householdMembers.vaultId,
              reason: householdMembers.endedBy,
              endedAt: sql<number>`${householdMembers.endedAt}`,
            })
            .from(householdMembers)
            .where(
              and(
                eq(householdMembers.accountId, accountId),
                isNotNull(householdMembers.endedAt),
                allowed,
              ),
            )
            .orderBy(desc(householdMembers.endedAt), asc(householdMembers.vaultId))
            .limit(MAX_ENDED),
          selectInvited(db, access, accountId, now, allowed),
          selectReceived(db, access, accountId, now, allowed),
          selectContacts(db, accountId, allowed),
          selectHandoverRequests(db, accountId, now, allowed),
          selectHandoverMessages(db, accountId, allowed),
          selectOffers(d1, access, session, now),
        ]);
      if (!decided) throw new Error('households were not read');
      const [[contacts], asked, messages, offers] = rest;
      // 開いたオーナーへの申し出は、断る前でも取りやめにし、読み直して返す。なければ、書く文は流さない
      if (offers.length > 0) {
        await cancelOffers(d1, access, session, offers, now);
        return this.list(session, now);
      }
      if (decided.outcome) return { refusal: decided.outcome };
      return {
        households: found.map(
          ({
            sharedWrap,
            memberWrap,
            opened,
            rosterVersion,
            takeoverId,
            takeoverAt,
            takeoverReadyAt,
            ...household
          }) => ({
            ...household,
            roster: toRoster(household.roster, rosterVersion, accountId),
            directInvites: invited
              .filter(({ vaultId }) => vaultId === household.id)
              .map(({ id, accountId: guest, role, expiresAt }) => ({
                ...{ id, role, expiresAt },
                accountId: guest,
              })),
            handover: asked.find(({ vaultId }) => vaultId === household.id)?.request ?? null,
            handoverMessages: messages
              .filter(({ vaultId }) => vaultId === household.id)
              .map(({ message }) => toMessage(message)),
            takeover:
              takeoverAt === null
                ? null
                : { id: takeoverId, requestedAt: takeoverAt, readyAt: takeoverReadyAt },
            // 確かめ直しを待つ間は、オーナーのほかの人に鍵を渡さない
            keyWrap: opened ? toKeyWrap(sharedWrap, memberWrap) : null,
            previousKeys: opened ? (JSON.parse(household.previousKeys) as PreviousKey[]) : [],
            managerDetachedBy:
              household.managerDetachedBy && toDetachment(household.managerDetachedBy),
            left: left
              .filter(({ vaultId }) => vaultId === household.id)
              .map(({ accountId, name }) => ({ accountId, name })),
            members: members
              .filter(({ vaultId }) => vaultId === household.id)
              .map(({ accountId, name, role, joinedAt, agentAllowed }) => ({
                ...{ accountId, name, role, joinedAt },
                agentAllowed,
              })),
            invites: invites
              .filter(({ vaultId }) => vaultId === household.id)
              .map(({ id, keyVersion, secret, role, expiresAt, ...asked }) => ({
                ...{ id, keyVersion, secret, role, expiresAt },
                request: toRequest(asked),
              })),
          }),
        ),
        received,
        contacts: contacts ?? null,
        ended,
      };
    },

    async events(session, vaultId, since, now) {
      const { accountId } = session;
      const outcome = firstUnmet<Refusal>([
        ...standing(access, session, now),
        ['not-found', memberOf(accountId, sql`${vaultId}`)],
      ]);
      const [[decided], events] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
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
              sql`${householdEvents.createdAt} >= (SELECT joined.joined_at FROM household_members AS joined WHERE joined.vault_id = ${vaultId} AND joined.account_id = ${accountId})`,
              sql`${outcome} IS NULL`,
            ),
          )
          .orderBy(desc(householdEvents.createdAt), asc(householdEvents.id))
          .limit(MAX_EVENTS),
      ]);
      if (!decided) throw new Error('household events were not read');
      return decided.outcome ? { refusal: decided.outcome } : { events };
    },

    async create(household, proven) {
      const { id, keyWrap, keyPair, name, memberName, notes, roster } = household;
      const { session, now } = proven;
      const { accountId } = session;
      const same = sql`EXISTS (SELECT 1 FROM households AS made WHERE made.vault_id = ${id} AND made.manager_id = ${accountId} AND made.name = ${name}) AND ${memberOf(accountId, sql`${id}`)}`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['done', sql`NOT (${same})`],
        ['too-many-households', sql`${joinedBy(accountId)} < ${MAX_JOINED_HOUSEHOLDS}`],
        ['too-many-owned', sql`${ownedBy(accountId)} < ${MAX_OWNED_HOUSEHOLDS}`],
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
            sql`SELECT ${id}, ${accountId}, 1, ${name}, ${version}, 1, ${now}, 0, 0, 0, NULL, ${firstRoster(roster)}, ${NO_HANDOVER_VALUES}, ${NO_SUCCESSOR_VALUES} WHERE ${counted}`,
          ),
        db
          .insert(householdMembers)
          .select(
            sql`SELECT ${id}, ${accountId}, ${memberName}, ${version}, 1, ${notes}, 1, 1, ${now}, NULL, 'edit', NULL, 0 WHERE ${counted}`,
          ),
      ]);
      return toOutcome(decided);
    },

    async rewrap(vault, { keyVersion, keyWrap, notes, contacts, roster }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const me = sql`${accountId}`;
      const own = access.keyWrapOf('shared', me, vaultId);
      const received = access.keyWrapOf('member', me, vaultId);
      const term = sql`(SELECT host.term FROM households AS host WHERE host.vault_id = ${vaultId})`;
      const mine = (condition: SQL) =>
        sql`EXISTS (SELECT 1 FROM household_members AS mine WHERE mine.vault_id = ${vaultId} AND mine.account_id = ${accountId} AND ${condition})`;
      const allowedToAsk: Parameters<typeof firstUnmet<Outcome>>[0] = [
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        // 名簿を作れるのは、いまのオーナーだけ
        ['not-allowed', roster ? permitted(accountId, vaultId, 'approve') : sql`1`],
      ];
      const outcome = firstUnmet<Outcome>([
        ...allowedToAsk,
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        // 届いた包みがなければ、ほかの端末が先に包み直している。控えの代も新しければ、することはない
        [
          'done',
          sql`${own} IS NULL OR ${received} IS NOT NULL OR ${mine(sql`mine.notes_term < ${term}`)}`,
        ],
        // 開ける包みが 1 つもない人に、包みを足させない
        ['not-found', sql`${own} IS NOT NULL OR ${received} IS NOT NULL`],
        [
          'household-changed',
          sql`${notes.term} = ${term} AND ${versionBefore('notes_version', vaultId, me)} + 1 = ${notes.version} AND ${contactsFollow(accountId, contacts)} AND ${rosterFollows(vaultId, roster)}`,
        ],
      ]);
      const allowed = sql`${outcome} IS NULL`;
      const wrap = { accountId, vaultId, keyVersion, createdAt: now };
      const written = mine(
        sql`mine.notes_version = ${notes.version} AND mine.notes = ${notes.content}`,
      );
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        // 控えを書くまで、`outcome` は変わらない。届いた包みを消す文は、いま書けたものを見る
        access.putSharedWrap(
          d1,
          { ...wrap, keyWrap },
          // オーナーが替わって控えを書き足すだけなら、包みはそのまま
          sql`${allowed} AND (${own} IS NULL OR ${received} IS NOT NULL)`,
        ),
        db
          .update(householdMembers)
          .set({ notes: notes.content, notesVersion: notes.version, notesTerm: notes.term })
          .where(
            and(
              eq(householdMembers.vaultId, vault),
              eq(householdMembers.accountId, accountId),
              allowed,
            ),
          ),
        ...(roster
          ? [
              db
                .update(households)
                .set(rosterValues(roster, keyVersion))
                .where(
                  and(
                    eq(households.vaultId, vault),
                    written,
                    rosterFollows(vaultId, roster),
                    sql`${firstUnmet(allowedToAsk)} IS NULL`,
                  ),
                ),
            ]
          : []),
        ...putContacts(
          d1,
          accountId,
          contacts,
          sql`${written} AND ${contactsFollow(accountId, contacts)} AND ${firstUnmet(allowedToAsk)} IS NULL`,
        ),
        access.removeMemberWrap(
          d1,
          wrap,
          sql`${firstUnmet(allowedToAsk)} IS NULL AND ${own} = ${keyWrap} AND ${written}`,
        ),
      ]);
      return toOutcome(decided);
    },
  };
}

function toRequest({
  requestedBy,
  requestedAt,
  request,
  nameVersion,
}: {
  readonly requestedBy: string | null;
  readonly requestedAt: number | null;
  readonly request: string | null;
  readonly nameVersion: number;
}): LiveInvite['request'] {
  return requestedBy === null || requestedAt === null || request === null
    ? null
    : { accountId: requestedBy, content: request, requestedAt, nameVersion };
}

/** 付け戻しで切り離したのは、作り直した後のアカウント。使えなくなった理由としては、作り直しと同じ */
const toDetachment = (reason: 'reset' | 'restore' | 'withdrawal') =>
  reason === 'restore' ? 'reset' : reason;

function toKeyWrap(shared: string | null, member: string | null): Household['keyWrap'] {
  if (shared !== null) return { kind: 'shared', wrap: shared };
  return member === null ? null : { kind: 'member', wrap: member };
}
