import {
  CryptoError,
  type DirectInvite,
  directInviteKeyFor,
  directInviteKeyFrom,
  importVaultKey,
  memberKeyFor,
  memberKeyFrom,
  type NotedManager,
  openDirectInvite,
  sealDirectInvite,
  sealNotes,
  unwrapSecret,
  wrapSecret,
} from '@torisetsu/crypto';
import { HOUSEHOLD_INVITE_LIFETIME, type MemberRole } from '@torisetsu/domain/household';
import type { HouseholdKeys, OpenedVault } from '../../vault/index.ts';
import type { ContactBook } from './contacts.ts';
import { nextVersion, type OpenedKeys, type OwnKeys, wrapContext } from './keys.ts';
import { openName, sealName, unkeyedEvent } from './names.ts';
import {
  isSameKey,
  type NotedOnDevice,
  presentMembers,
  settledMembers,
  toDevice,
  withConfirmedNames,
} from './noted.ts';
import {
  type Acceptance,
  HouseholdError,
  type NewDirectInvite,
  type ReceivedInvite,
  type StoredHousehold,
} from './ports.ts';
import { keptSuccessor, newRoster, nextRosterVersion } from './roster.ts';

// 名前で招く。前にリンクで確かめた公開鍵で作る「2 人だけの鍵」を使うので、サーバーは読めず、作れない

/** 名前で招く要求と、招いた後の控えにいる人。公開鍵は、開いた相手の控えからだけ取る */
export async function newDirectInvite(
  own: OwnKeys,
  found: StoredHousehold,
  { keys, vaultKey, notes }: OpenedKeys,
  book: ContactBook,
  {
    member,
    role,
    now,
  }: { readonly member: string; readonly role: MemberRole; readonly now: number },
): Promise<{
  readonly request: NewDirectInvite;
  readonly name: string;
  readonly noted: NotedOnDevice;
}> {
  const { accountId, exchange, notesKey } = own;
  const { id: vault, keyVersion } = found;
  const contact = book.list.find(({ account }) => account === member);
  if (!contact) throw new HouseholdError('contact-missing');
  if (found.members.some((joined) => joined.accountId === member)) {
    throw new HouseholdError('already-in-household');
  }
  const { managers, members: noted = [] } = notes;
  const known = [...managers, ...noted].find(({ account }) => account === member);
  const manager = managers.at(-1);
  if (manager?.account !== accountId || (known && !isSameKey(known, contact))) {
    throw new HouseholdError('unverified');
  }
  const self = found.members.find((joined) => joined.accountId === accountId);
  const household = await openName(keys.vault, 'household', vault, found.name);
  const name = self && (await openName(keys.vault, 'household-member', accountId, self.name));
  if (household === null || !name) throw new HouseholdError('unverified');
  const id = crypto.randomUUID();
  const { publicKey } = contact;
  const added = { account: member, publicKey, name: contact.name };
  const others = settledMembers(found, noted).filter(({ account }) => account !== member);
  const members = [...others, { ...added, isInvited: true } as const];
  const listed = withConfirmedNames([...presentMembers(found, others), added], notes, book);
  const version = nextVersion(found, found.notes.version);
  const request = {
    ...{ id, accountId: member, keyVersion, role },
    content: await sealDirectInvite(
      await directInviteKeyFor(exchange, publicKey),
      { vault, keyVersion, invite: id, manager: accountId, recipient: member },
      {
        household,
        manager: { name, term: manager.term },
        role,
        expiresAt: now + HOUSEHOLD_INVITE_LIFETIME,
      },
    ),
    keyWrap: await wrapSecret(
      await memberKeyFor(exchange, publicKey),
      wrapContext(member, found),
      vaultKey,
    ),
    notes: {
      version,
      content: await sealNotes(
        notesKey,
        { vault, account: accountId, version },
        { managers, members },
      ),
    },
    roster: await newRoster(
      own,
      keys.vault,
      { term: manager.term, version: nextRosterVersion(found, keys, manager.term) },
      listed,
      await keptSuccessor(accountId, found, keys, listed),
    ),
  };
  return { request, name: contact.name, noted: toDevice(members) };
}

/** 開いた招待。受けるかどうかを決めてもらう間、メモリに置く。取り出せる VK は残さない */
export interface OpenedInvite {
  readonly invite: ReceivedInvite;
  readonly contents: DirectInvite;
  readonly manager: NotedManager;
  readonly vault: OpenedVault;
  readonly acceptance: Pick<Acceptance, 'keyVersion' | 'keyWrap' | 'notes'>;
  readonly keys: HouseholdKeys;
}

/**
 * 届いた招待を、相手の控えにある、招いた人の公開鍵で開く。サーバーの言うオーナー・代・権限と、
 * 中身が違えば使わない
 * @param check 開けた招待のオーナーで、参加してよいかを確かめる。だめなら投げる
 */
export async function openReceivedInvite(
  { accountId, exchange, notesKey, wrappingKey }: OwnKeys,
  invite: ReceivedInvite,
  { list }: ContactBook,
  now: number,
  check: (manager: NotedManager) => void,
): Promise<OpenedInvite> {
  const { id, householdId, managerId, term, role, keyVersion } = invite;
  const contact = list.find(({ account }) => account === managerId);
  if (!contact) throw new HouseholdError('sender-unknown');
  const { publicKey } = contact;
  const manager = { account: managerId, publicKey, term };
  try {
    const contents = await openDirectInvite(
      await directInviteKeyFrom(publicKey, exchange),
      { vault: householdId, keyVersion, invite: id, manager: managerId, recipient: accountId },
      invite.content,
      now,
    );
    if (contents.role !== role || contents.manager.term !== term) {
      throw new HouseholdError('unverified');
    }
    check(manager);
    const target = { id: householdId, keyVersion };
    const vaultKey = await unwrapSecret(
      await memberKeyFrom(publicKey, exchange),
      wrapContext(accountId, target),
      invite.keyWrap,
    );
    try {
      const vault = { ...target, key: await importVaultKey(vaultKey) };
      const version = invite.notesVersion + 1;
      const context = { vault: householdId, account: accountId, version };
      return {
        ...{ invite, contents, manager, vault },
        acceptance: {
          keyVersion,
          keyWrap: await wrapSecret(wrappingKey, wrapContext(accountId, target), vaultKey),
          notes: { version, content: await sealNotes(notesKey, context, { managers: [manager] }) },
        },
        keys: { id: householdId, vault, exchange, manager, seen: { notes: version } },
      };
    } finally {
      vaultKey.fill(0);
    }
  } catch (error) {
    if (!(error instanceof CryptoError)) throw error;
    // 切れたものは、サーバーがまだ見せていても使わない
    throw new HouseholdError(error.code === 'expired' ? 'not-found' : 'unverified');
  }
}

/** 受ける要求。見せる名前は、開いた後に決めてもらう */
export async function newAcceptance(
  accountId: string,
  { invite, vault, acceptance }: OpenedInvite,
  memberName: string,
): Promise<Acceptance> {
  const version = invite.nameVersion + 1;
  return {
    ...acceptance,
    memberName: {
      version,
      content: await sealName(vault, 'household-member', accountId, version, memberName),
    },
    event: await unkeyedEvent(vault, memberName),
  };
}
