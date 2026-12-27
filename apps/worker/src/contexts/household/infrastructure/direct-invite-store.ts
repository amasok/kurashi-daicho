import {
  HOUSEHOLD_INVITE_LIFETIME,
  MAX_HOUSEHOLD_MEMBERS,
  MAX_JOINED_HOUSEHOLDS,
} from '@torisetsu/domain/household';
import { and, asc, eq, type SQL, sql } from 'drizzle-orm';
import { type DrizzleD1Database, drizzle } from 'drizzle-orm/d1';
import type { DirectInviteStore, Outcome, Refusal } from '../application/ports.ts';
import {
  checked,
  countOperation,
  firstUnmet,
  headsIn,
  type HouseholdAccess,
  type HouseholdSettings,
  isCurrentInvite,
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
import { dropHandover } from './handovers.ts';
import { rosterFollows, rosterValues } from './roster.ts';
import { householdDirectInvites, householdEvents, householdMembers, households } from './schema.ts';

/** `invite` という名前の行の招待を、まだ受けられるか。招いたオーナーと鍵が、招いたときのまま */
const alive = (access: HouseholdAccess, now: number): SQL =>
  sql`${isCurrentInvite(access, sql`invite`, now)} AND EXISTS (SELECT 1 FROM households AS host WHERE host.vault_id = invite.vault_id AND host.check_due = 0 AND ${access.accountAttached(sql`host.manager_id`)})`;

/** 名前で招く (docs/stage-5.md の「名前で招く」)。中身も、だれからのものかも、宛先の端末が確かめる */
export function directInviteStore(
  d1: D1Database,
  access: HouseholdAccess,
  { weightPerDay }: HouseholdSettings,
): DirectInviteStore {
  const db = drizzle(d1);
  return {
    async create(vault, invite, proven) {
      const { id, accountId: guest, keyVersion, role, content, keyWrap, notes, roster } = invite;
      const { session, now } = proven;
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['not-found', memberOf(accountId, vaultId)],
        ['not-allowed', permitted(accountId, vaultId, 'invite')],
        // 暗号文は毎回違うので、控えが同じなら、同じ要求で招いた。もう受けられていても、2 度は招かない
        [
          'done',
          sql`NOT EXISTS (SELECT 1 FROM household_members AS mine WHERE mine.vault_id = ${vaultId} AND mine.account_id = ${accountId} AND mine.notes = ${notes.content})`,
        ],
        ['household-changed', checked(vaultId)],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        ['already-in-household', sql`NOT ${joinedTo(guest, vaultId)}`],
        [
          'household-changed',
          sql`NOT EXISTS (SELECT 1 FROM household_direct_invites AS live WHERE live.vault_id = ${vaultId} AND ((live.account_id = ${guest} AND ${isCurrentInvite(access, sql`live`, now)}) OR live.id = ${id}))`,
        ],
        [
          'household-full',
          sql`${takenSeats(access, vaultId, now, guest)} < ${MAX_HOUSEHOLD_MEMBERS}`,
        ],
        [
          'household-changed',
          sql`${versionBefore('notes_version', vaultId, sql`${accountId}`)} + 1 = ${notes.version} AND ${rosterFollows(vaultId, roster)}`,
        ],
        ['daily-limit', withinLimit(WEIGHTS.inviteDirectly, weightPerDay, now)],
      ]);
      const { decide, count, counted } = countOperation(d1, WEIGHTS.inviteDirectly, now, outcome);
      const [[decided]] = await db.batch([
        decide,
        count,
        db
          .insert(householdDirectInvites)
          .select(
            sql`SELECT host.vault_id, ${guest}, ${id}, ${role}, host.term, ${keyVersion}, ${content}, ${keyWrap}, ${now + HOUSEHOLD_INVITE_LIFETIME} FROM households AS host WHERE host.vault_id = ${vaultId} AND ${counted}`,
          )
          // 切れたものが、まだ片付いていないことがある
          .onConflictDoUpdate({
            target: [householdDirectInvites.vaultId, householdDirectInvites.accountId],
            set: {
              id: sql`excluded.id`,
              role: sql`excluded.role`,
              term: sql`excluded.term`,
              keyVersion: sql`excluded.key_version`,
              content: sql`excluded.content`,
              keyWrap: sql`excluded.key_wrap`,
              expiresAt: sql`excluded.expires_at`,
            },
          }),
        db
          .update(householdMembers)
          .set({ notes: notes.content, notesVersion: notes.version })
          .where(
            and(
              eq(householdMembers.vaultId, vault),
              eq(householdMembers.accountId, accountId),
              counted,
            ),
          ),
        db
          .update(households)
          .set(rosterValues(roster, keyVersion))
          .where(and(eq(households.vaultId, vault), counted)),
      ]);
      return toOutcome(decided);
    },

    async cancel(session, vault, inviteId, { replaceKey }, now) {
      const { accountId } = session;
      const vaultId = sql`${vault}`;
      const isOwner = sql`coalesce(${permitted(accountId, vaultId, 'invite')}, 0)`;
      const outcome = firstUnmet<Refusal>([
        ...standing(access, session, now),
        [
          'not-found',
          sql`EXISTS (SELECT 1 FROM household_direct_invites AS made WHERE made.vault_id = ${vaultId} AND made.id = ${inviteId} AND (made.account_id = ${accountId} OR ${isOwner}))`,
        ],
        ['not-allowed', replaceKey ? isOwner : sql`1`],
      ]);
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        ...(replaceKey
          ? [
              db
                .update(households)
                .set({ rotationDue: true })
                .where(and(eq(households.vaultId, vault), sql`${outcome} IS NULL`)),
            ]
          : []),
        // 判定の元なので、最後に消す
        db
          .delete(householdDirectInvites)
          .where(
            and(
              eq(householdDirectInvites.vaultId, vault),
              eq(householdDirectInvites.id, inviteId),
              sql`${outcome} IS NULL`,
            ),
          ),
      ]);
      return toOutcome(decided);
    },

    async accept(vault, { inviteId, keyVersion, keyWrap, memberName, notes, event }, proven) {
      const { session, now } = proven;
      const { accountId } = session;
      const [vaultId, me] = [sql`${vault}`, sql`${accountId}`];
      const invited = (condition: SQL) =>
        sql`FROM household_direct_invites AS invite WHERE invite.vault_id = ${vaultId} AND invite.account_id = ${accountId} AND invite.id = ${inviteId} AND ${condition}`;
      // 暗号文は毎回違うので、名札が同じなら、同じ要求で入った
      const joined = sql`EXISTS (SELECT 1 FROM household_members AS entered WHERE entered.vault_id = ${vaultId} AND entered.account_id = ${accountId} AND entered.name = ${memberName.content} AND entered.ended_at IS NULL)`;
      const outcome = firstUnmet<Outcome>([
        ...proof(access, proven),
        ['done', sql`NOT ${joined}`],
        ['already-in-household', sql`NOT ${joinedTo(accountId, vaultId)}`],
        ['not-found', sql`EXISTS (SELECT 1 ${invited(alive(access, now))})`],
        ['too-many-households', sql`${joinedBy(accountId)} < ${MAX_JOINED_HOUSEHOLDS}`],
        ['vault-key-changed', sql`${access.keyVersionOf(vaultId)} = ${keyVersion}`],
        ['household-full', sql`${headsIn(vaultId)} < ${MAX_HOUSEHOLD_MEMBERS}`],
        [
          'household-changed',
          sql`${versionBefore('notes_version', vaultId, me)} + 1 = ${notes.version} AND ${versionBefore('name_version', vaultId, me)} + 1 = ${memberName.version}`,
        ],
      ]);
      // メンバーの行を書くまで、`outcome` は変わらない。重さは、招くときに数えてある
      const allowed = sql`${outcome} IS NULL`;
      const { set, target } = REJOINED;
      const [[decided]] = await db.batch([
        db.select({ outcome }).from(ONE_ROW),
        access.putSharedWrap(
          d1,
          { accountId, vaultId, keyVersion, keyWrap, createdAt: now },
          allowed,
        ),
        // 替えるときの伝言は、全員の分が要る。人が増えたら、もう一度頼んでもらう
        dropHandover(d1, vault, allowed),
        db
          .insert(householdEvents)
          .select(
            sql`SELECT ${vaultId}, ${now}, ${event.id}, 'joined', ${accountId}, ${keyVersion}, ${event.content} WHERE ${allowed}`,
          ),
        db
          .insert(householdMembers)
          .select(
            sql`SELECT invite.vault_id, invite.account_id, ${memberName.content}, ${keyVersion}, ${memberName.version}, ${notes.content}, ${notes.version}, invite.term, ${now}, NULL, invite.role, NULL, 0 ${invited(allowed)}`,
          )
          .onConflictDoUpdate({ target, set }),
        db
          .delete(householdDirectInvites)
          .where(
            and(
              eq(householdDirectInvites.vaultId, vault),
              eq(householdDirectInvites.accountId, accountId),
              eq(householdDirectInvites.id, inviteId),
              joined,
            ),
          ),
      ]);
      return toOutcome(decided);
    },
  };
}

/** オーナーに見せる、まだ受けていない人 */
export const selectInvited = (
  db: DrizzleD1Database,
  access: HouseholdAccess,
  accountId: string,
  now: number,
  allowed: SQL,
) => {
  const vaultId = sql`${householdDirectInvites.vaultId}`;
  return db
    .select({
      vaultId: householdDirectInvites.vaultId,
      id: householdDirectInvites.id,
      accountId: householdDirectInvites.accountId,
      role: householdDirectInvites.role,
      expiresAt: householdDirectInvites.expiresAt,
    })
    .from(householdDirectInvites)
    .where(
      and(
        sql`${vaultId} IN (SELECT mine.vault_id FROM household_members AS mine WHERE mine.account_id = ${accountId} AND mine.ended_at IS NULL)`,
        isCurrentInvite(access, sql`${householdDirectInvites}`, now),
        permitted(accountId, vaultId, 'invite'),
        allowed,
      ),
    )
    .orderBy(asc(householdDirectInvites.expiresAt), asc(householdDirectInvites.accountId));
};

/** 自分に届いた招待。入っている保管庫のものは除く */
export const selectReceived = (
  db: DrizzleD1Database,
  access: HouseholdAccess,
  accountId: string,
  now: number,
  allowed: SQL,
) => {
  const vaultId = sql`invite.vault_id`;
  const me = sql`${accountId}`;
  return db
    .select({
      id: sql<string>`invite.id`,
      householdId: sql<string>`${vaultId}`,
      managerId: sql<string>`(SELECT host.manager_id FROM households AS host WHERE host.vault_id = ${vaultId})`,
      term: sql<number>`invite.term`,
      role: sql<'view' | 'edit'>`invite.role`,
      keyVersion: sql<number>`invite.key_version`,
      content: sql<string>`invite.content`,
      keyWrap: sql<string>`invite.key_wrap`,
      expiresAt: sql<number>`invite.expires_at`,
      members: headsIn(vaultId),
      agentAccess: sql<boolean>`${access.agentSettingOf('access', vaultId)}`.mapWith(Boolean),
      notesVersion: versionBefore('notes_version', vaultId, me),
      nameVersion: versionBefore('name_version', vaultId, me),
    })
    .from(sql`household_direct_invites AS invite`)
    .where(
      sql`invite.account_id = ${accountId} AND ${alive(access, now)} AND NOT ${joinedTo(accountId, vaultId)} AND ${allowed}`,
    )
    .orderBy(sql`invite.expires_at, invite.vault_id`);
};
