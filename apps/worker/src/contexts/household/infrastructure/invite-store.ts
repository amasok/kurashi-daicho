import {
  HOUSEHOLD_INVITE_LIFETIME,
  MAX_HOUSEHOLD_INVITES,
  MAX_HOUSEHOLD_MEMBERS,
  MAX_JOINED_HOUSEHOLDS,
  type MemberRole,
} from '@torisetsu/domain/household';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import type { InviteStore, Outcome, Refusal } from '../application/ports.ts';
import {
  checked,
  countOperation,
  firstUnmet,
  headsIn,
  type HouseholdAccess,
  type HouseholdSettings,
  joinedBy,
  joinedTo,
  memberOf,
  ONE_ROW,
  permitted,
  proof,
  REJOINED,
  standing,
  takenSeats,
  toOutcome,
  versionBefore,
  WEIGHTS,
  withinLimit,
} from './conditions.ts';
import { contactsFollow, putContacts } from './contact-store.ts';
import { dropHandover, NO_HANDOVER } from './handovers.ts';
import { rosterFollows, rosterValues } from './roster.ts';
import {
  householdDirectInvites,
  householdEvents,
  householdInviteLookups,
  householdInvites,
  householdMembers,
  households,
} from './schema.ts';

export function inviteStore(
  d1: D1Database,
  access: HouseholdAccess,
  { weightPerDay }: HouseholdSettings,
): InviteStore {
  const db = drizzle(d1);

  /**
   * 探すための値で選んだ招待が、まだ使えるか。`invite` という名前の行について確かめる。
   * 招いたオーナーがもう認められないなら、切れたものと同じにする
   */
  const alive = (lookup: string, now: number) =>
    sql`invite.lookup = ${lookup} AND invite.expires_at > ${now} AND invite.key_version = ${access.keyVersionOf(sql`invite.vault_id`)} AND ${access.accountAttached(sql`(SELECT host.manager_id FROM households AS host WHERE host.vault_id = invite.vault_id)`)}`;

  return {
    async create(vault, { id, keyVersion, lookup, content, secret, role }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const same = sql`EXISTS (SELECT 1 FROM household_invites AS made WHERE made.vault_id = ${vaultId} AND made.id = ${id} AND made.lookup = ${lookup} AND made.content = ${content} AND made.secret = ${secret} AND made.role = ${role} AND made.expires_at > ${now})`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'invite')],
        ['done', sql`NOT ${same}`],
        ['household-changed', checked(vaultId)],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        [
          'id-taken',
          // 使った招待と取り消した招待の値でも作れない。前のリンクで、別の保管庫に誘わせないため
          sql`NOT EXISTS (SELECT 1 FROM household_invite_lookups AS used WHERE used.lookup = ${lookup}) AND NOT EXISTS (SELECT 1 FROM household_invites AS taken WHERE taken.lookup = ${lookup} OR (taken.vault_id = ${vaultId} AND taken.id = ${id}))`,
        ],
        ['household-full', sql`${takenSeats(access, vaultId, now)} < ${MAX_HOUSEHOLD_MEMBERS}`],
        [
          'too-many-invites',
          sql`(SELECT count(*) FROM household_invites AS live WHERE live.vault_id = ${vaultId} AND live.expires_at > ${now}) < ${MAX_HOUSEHOLD_INVITES}`,
        ],
        ['daily-limit', withinLimit(WEIGHTS.invite, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.invite, now, outcome);
      const [[decided]] = await db.batch([
        decide,
        count,
        db
          .insert(householdInvites)
          .select(
            sql`SELECT ${vaultId}, ${id}, ${keyVersion}, ${lookup}, ${content}, ${secret}, ${now + HOUSEHOLD_INVITE_LIFETIME}, NULL, NULL, NULL, NULL, NULL, ${role} WHERE ${counted}`,
          ),
        db.insert(householdInviteLookups).select(sql`SELECT ${lookup} WHERE ${counted}`),
      ]);
      return toOutcome(decided);
    },

    async cancel(session, vault, inviteId, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Refusal>([
        ...standing(access, session, now),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'invite')],
        [
          'not-found',
          sql`EXISTS (SELECT 1 FROM household_invites AS made WHERE made.vault_id = ${vaultId} AND made.id = ${inviteId})`,
        ],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .delete(householdInvites)
          .where(
            and(
              eq(householdInvites.vaultId, vaultId),
              eq(householdInvites.id, inviteId),
              sql`${outcome} IS NULL`,
            ),
          ),
      ]);
      return toOutcome(decided);
    },

    async open(session, lookup, now) {
      const { accountId } = session;
      const outcome = firstUnmet<Refusal>(standing(access, session, now));
      const vaultId = sql`invite.vault_id`;
      const [[decided], [invite]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        db
          .select({
            id: sql<string>`invite.id`,
            householdId: sql<string>`${vaultId}`,
            managerId: sql<string>`(SELECT host.manager_id FROM households AS host WHERE host.vault_id = ${vaultId})`,
            keyVersion: sql<number>`invite.key_version`,
            content: sql<string>`invite.content`,
            role: sql<MemberRole>`invite.role`,
            expiresAt: sql<number>`invite.expires_at`,
            requestedBy: sql<string | null>`invite.requested_by`,
            members: headsIn(vaultId),
            agentAccess: sql<boolean>`${access.agentSettingOf('access', vaultId)}`.mapWith(Boolean),
            notesVersion: versionBefore('notes_version', vaultId, sql`${accountId}`),
          })
          .from(sql`household_invites AS invite`)
          .where(sql`${alive(lookup, now)} AND ${outcome} IS NULL`),
      ]);
      if (!decided) throw new Error('invite was not read');
      if (decided.outcome) return { refusal: decided.outcome };
      if (!invite) return { refusal: 'not-found' };
      const { requestedBy, ...opened } = invite;
      if (requestedBy !== null && requestedBy !== accountId) return { refusal: 'invite-taken' };
      return { invite: { ...opened, requested: requestedBy !== null } };
    },

    async request({ inviteId, lookup, keyPair, content, notes }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const found = (condition: SQL) =>
        sql`EXISTS (SELECT 1 FROM household_invites AS invite WHERE invite.id = ${inviteId} AND ${alive(lookup, now)} AND ${condition})`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['too-many-households', sql`${joinedBy(accountId)} < ${MAX_JOINED_HOUSEHOLDS}`],
        ['not-found', found(sql`1`)],
        ['already-in-household', sql`NOT ${found(joinedTo(accountId, sql`invite.vault_id`))}`],
        [
          'done',
          sql`NOT ${found(sql`invite.requested_by = ${accountId} AND invite.request = ${content} AND invite.notes = ${notes.content}`)}`,
        ],
        ['invite-taken', found(sql`invite.requested_by IS NULL`)],
        ['key-pair-changed', access.keyPairUsable(accountId, keyPair.publicKey)],
        [
          'household-changed',
          found(
            sql`${versionBefore('notes_version', sql`invite.vault_id`, sql`${accountId}`)} + 1 = ${notes.version}`,
          ),
        ],
        ['daily-limit', withinLimit(WEIGHTS.request, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.request, now, outcome);
      const [[decided]] = await db.batch([
        decide,
        count,
        access.addKeyPair(d1, { ...keyPair, accountId, createdAt: now }, counted),
        db
          .update(householdInvites)
          .set({
            requestedBy: accountId,
            requestedAt: now,
            request: content,
            notes: notes.content,
            notesVersion: notes.version,
          })
          .where(and(eq(householdInvites.lookup, lookup), counted)),
      ]);
      return toOutcome(decided);
    },

    async approve(
      vault,
      { inviteId, keyVersion, request, keyWrap, memberName, notes, event, roster, contacts },
      proven,
    ) {
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const applicant = sql`(SELECT asked.requested_by FROM household_invites AS asked WHERE asked.vault_id = ${vaultId} AND asked.id = ${inviteId})`;
      // 認めた後は、招待の行がない。暗号文は毎回違うので、名札が同じなら、同じ要求で入った人
      const same = sql`EXISTS (SELECT 1 FROM household_members AS joined WHERE joined.vault_id = ${vaultId} AND joined.name = ${memberName.content} AND joined.ended_at IS NULL)`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'approve')],
        ['done', sql`NOT ${same}`],
        ['household-changed', checked(vaultId)],
        [
          'not-found',
          sql`EXISTS (SELECT 1 FROM household_invites AS asked WHERE asked.vault_id = ${vaultId} AND asked.id = ${inviteId} AND asked.expires_at > ${now} AND asked.key_version = ${access.keyVersionOf(sql`asked.vault_id`)} AND asked.request = ${request} AND asked.notes_version = ${versionBefore('notes_version', sql`asked.vault_id`, sql`asked.requested_by`)} + 1)`,
        ],
        // もう入っている・入れる数に達した・使えないアカウントになった、のどれなのかは、オーナーに伝えない
        [
          'not-found',
          sql`${access.accountAttached(applicant)} AND NOT ${joinedTo(applicant, vaultId)} AND ${joinedBy(applicant)} < ${MAX_JOINED_HOUSEHOLDS}`,
        ],
        [
          'household-full',
          sql`${takenSeats(access, vaultId, now, applicant)} < ${MAX_HOUSEHOLD_MEMBERS}`,
        ],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        [
          'household-changed',
          sql`${versionBefore('notes_version', vaultId, sql`${accountId}`)} + 1 = ${notes.version} AND ${versionBefore('name_version', vaultId, applicant)} + 1 = ${memberName.version} AND ${rosterFollows(vaultId, roster)} AND ${contactsFollow(accountId, contacts)}`,
        ],
        ['daily-limit', withinLimit(WEIGHTS.approve, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.approve, now, outcome);
      const invited = sql`FROM household_invites AS asked WHERE asked.vault_id = ${vaultId} AND asked.id = ${inviteId} AND ${counted}`;
      const { set, target } = REJOINED;
      const [[decided]] = await db.batch([
        decide,
        count,
        access.addMemberWrap(
          d1,
          { accountId: applicant, vaultId, keyVersion, keyWrap, createdAt: now },
          counted,
        ),
        db
          .insert(householdMembers)
          .select(
            sql`SELECT asked.vault_id, asked.requested_by, ${memberName.content}, ${keyVersion}, ${memberName.version}, asked.notes, asked.notes_version, (SELECT host.term FROM households AS host WHERE host.vault_id = asked.vault_id), ${now}, NULL, asked.role, NULL, 0 ${invited}`,
          )
          .onConflictDoUpdate({ target, set }),
        db
          .update(householdMembers)
          .set({ notes: notes.content, notesVersion: notes.version })
          .where(
            and(
              eq(householdMembers.vaultId, vaultId),
              eq(householdMembers.accountId, accountId),
              counted,
            ),
          ),
        db
          .insert(householdEvents)
          .select(
            sql`SELECT asked.vault_id, ${now}, ${event.id}, 'joined', asked.requested_by, ${keyVersion}, ${event.content} ${invited}`,
          ),
        roster
          ? db
              .update(households)
              .set({ ...rosterValues(roster, keyVersion), ...NO_HANDOVER })
              .where(and(eq(households.vaultId, vaultId), counted))
          : dropHandover(d1, vault, counted),
        ...putContacts(d1, accountId, contacts, counted),
        // 名前でも招いていたら、もう要らない
        db
          .delete(householdDirectInvites)
          .where(
            and(
              eq(householdDirectInvites.vaultId, vaultId),
              sql`${householdDirectInvites.accountId} = ${applicant}`,
              counted,
            ),
          ),
        // 申し込みを読む文より後に置く
        db
          .delete(householdInvites)
          .where(
            and(eq(householdInvites.vaultId, vaultId), eq(householdInvites.id, inviteId), counted),
          ),
      ]);
      return toOutcome(decided);
    },
  };
}
