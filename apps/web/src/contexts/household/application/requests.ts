import {
  type Contact,
  deriveInviteLookup,
  generateInviteSecret,
  generateVaultKey,
  type HouseholdInvite,
  importVaultKey,
  inviteKeyFromSecret,
  type InviteSecret,
  memberKeyFor,
  type NotedMember,
  openInvite,
  openInviteSecret,
  openRequest,
  sealInvite,
  sealInviteSecret,
  recordKeyFromVaultKey,
  sealNotes,
  sealPreviousKey,
  sealRequest,
  wrapSecret,
} from '@torisetsu/crypto';
import { type MemberRole, shownHouseholdName } from '@torisetsu/domain/household';
import { type HouseholdKeys, newerSeen } from '../../vault/index.ts';
import { nextVersion, type OpenedKeys, type OwnKeys, vaultOf, wrapContext } from './keys.ts';
import { type ContactBook, remember } from './contacts.ts';
import { openName, sealName, unkeyedEvent } from './names.ts';
import {
  type Approval,
  type FoundInvite,
  HouseholdError,
  type NewHousehold,
  type NewInvite,
  type NewRequest,
  type Removal,
  type StoredHousehold,
  type StoredInvite,
  UnverifiedMembers,
} from './ports.ts';
import { newRoster } from './roster.ts';

const FIRST = 1;

/** 保管庫を作る要求と、作れたら端末に置く鍵 */
export async function newHousehold(
  own: OwnKeys,
  { name, memberName }: { readonly name: string; readonly memberName: string },
): Promise<{ readonly request: NewHousehold; readonly keys: HouseholdKeys }> {
  const { accountId, exchange, stored: keyPair, notesKey, wrappingKey } = own;
  const id = crypto.randomUUID();
  const manager = { account: accountId, publicKey: exchange.publicKey, term: FIRST };
  const vaultKey = generateVaultKey();
  try {
    const vault = { id, keyVersion: FIRST, key: await importVaultKey(vaultKey) };
    const notesContext = { vault: id, account: accountId, version: FIRST };
    const request = {
      id,
      keyWrap: await wrapSecret(wrappingKey, wrapContext(accountId, vault), vaultKey),
      keyPair,
      name: await sealName(vault, 'household', id, FIRST, name),
      memberName: await sealName(vault, 'household-member', accountId, FIRST, memberName),
      notes: await sealNotes(notesKey, notesContext, {
        managers: [manager],
        members: [],
      }),
      roster: await newRoster(own, vault, { term: FIRST, version: FIRST }, []),
    };
    return { request, keys: { id, vault, exchange, manager, members: [] } };
  } finally {
    vaultKey.fill(0);
  }
}

/** 招く要求と、リンクに入れる秘密。秘密は、呼び出し側が消す */
export async function newInvite(
  { accountId, exchange, notesKey }: OwnKeys,
  found: StoredHousehold,
  { keys, notes }: OpenedKeys,
  role: MemberRole,
): Promise<{ readonly request: NewInvite; readonly secret: InviteSecret }> {
  const { id: vault, keyVersion } = found;
  const self = found.members.find((member) => member.accountId === accountId);
  const manager = notes.managers.at(-1);
  const household = await openName(keys.vault, 'household', vault, found.name);
  const name = self && (await openName(keys.vault, 'household-member', accountId, self.name));
  if (household === null || !name || manager?.account !== accountId) {
    throw new HouseholdError('unverified');
  }
  const id = crypto.randomUUID();
  const secret = generateInviteSecret();
  const context = { vault, keyVersion, invite: id };
  const contents = {
    household,
    // サーバーが返した公開鍵ではなく、いま開いた自分の鍵の組のものを伝える
    manager: {
      account: accountId,
      publicKey: exchange.publicKey,
      name,
      term: manager.term,
    },
    role,
  };
  const request = {
    id,
    keyVersion,
    lookup: await deriveInviteLookup(secret),
    content: await sealInvite(await inviteKeyFromSecret(secret), context, contents),
    secret: await sealInviteSecret(notesKey, context, secret),
    role,
  };
  return { request, secret };
}

/**
 * 招待の中身を開き、サーバーの言うオーナーと権限が、中身と同じかを確かめる。違うか、権限がなければ失敗する。
 * ほかの人の ID を名乗る招待で参加すると、本人を後から確かめられなくなるため
 */
export async function openFoundInvite(
  secret: InviteSecret,
  { id, householdId, managerId, role, keyVersion, content }: FoundInvite,
): Promise<HouseholdInvite> {
  const context = { vault: householdId, keyVersion, invite: id };
  const contents = await openInvite(await inviteKeyFromSecret(secret), context, content);
  if (contents.role !== role || contents.manager.account !== managerId) {
    throw new HouseholdError('unverified');
  }
  return contents;
}

/** 申し込む要求と、申し込めたら端末に置く鍵。認められたら、聞かずに保管庫の鍵を受け取れる */
export async function newRequest(
  { accountId, exchange, stored: keyPair, notesKey }: OwnKeys,
  {
    secret,
    invite,
    contents,
    memberName,
  }: {
    readonly secret: InviteSecret;
    readonly invite: FoundInvite;
    readonly contents: HouseholdInvite;
    readonly memberName: string;
  },
): Promise<{ readonly request: NewRequest; readonly keys: HouseholdKeys }> {
  const { id, householdId: vault, keyVersion, expiresAt } = invite;
  const { account, publicKey, term } = contents.manager;
  const manager = { account, publicKey, term };
  const version = invite.notesVersion + 1;
  const request = {
    lookup: await deriveInviteLookup(secret),
    keyPair,
    content: await sealRequest(
      await inviteKeyFromSecret(secret),
      { vault, keyVersion, invite: id },
      { account: accountId, publicKey: exchange.publicKey, name: memberName },
    ),
    notes: {
      version,
      content: await sealNotes(
        notesKey,
        { vault, account: accountId, version },
        { managers: [manager] },
      ),
    },
  };
  return {
    request,
    keys: { id: vault, vault: null, exchange, manager, waitingUntil: expiresAt },
  };
}

/**
 * 申し込みを開いて、認める要求を作る。まだ送らない。名前を見て、本人かを確かめてもらってから送る
 * @param book 相手の控え。開けなければ null で、書き足さない
 * @returns 申し込みが、この招待のリンクを持つ人のものと確かめられなければ null
 */
export async function newApproval(
  own: OwnKeys,
  found: StoredHousehold,
  invite: StoredInvite,
  request: NonNullable<StoredInvite['request']>,
  { keys, vaultKey, notes }: OpenedKeys,
  { book: before, now }: { readonly book: ContactBook | null; readonly now: number },
): Promise<{
  readonly name: string;
  readonly approval: Approval;
  /** 書き足した、相手の控え */
  readonly book: ContactBook | null;
  /** 認めた後の、控えにあるメンバー */
  readonly members: readonly string[];
} | null> {
  const { accountId: ownId, exchange, notesKey } = own;
  const { id: vault, keyVersion } = found;
  const context = { vault, keyVersion: invite.keyVersion, invite: invite.id };
  const asked = await openAsked(context, invite, request, notesKey);
  const name = asked && shownHouseholdName(asked.name);
  const { accountId } = request;
  if (!name || asked.account !== accountId || accountId === ownId) return null;
  const { publicKey } = asked;
  const { managers, members = [] } = notes;
  // 鍵の組は替えない。前に確かめた人と公開鍵が違えば、同じ人ではない
  const known = [...managers, ...members].find(({ account }) => account === accountId);
  if (known && !isSameKey(known, asked)) return null;
  const added = { account: accountId, publicKey };
  const remembered = before && (await remember(own, before, { ...added, name, confirmedAt: now }));
  if (before && !remembered) return null;
  const others = settledMembers(found, members).filter(({ account }) => account !== accountId);
  const notesVersion = nextVersion(found, found.notes.version);
  const nameVersion = request.nameVersion + 1;
  // 形は合っていても、曲線の上にない公開鍵では作れない
  const memberKey = await memberKeyFor(exchange, publicKey).catch(() => null);
  if (!memberKey) return null;
  const term = managers.at(-1)?.term ?? found.term;
  const roster = { term, version: nextVersion(found, found.roster?.version ?? 0) };
  return {
    name,
    approval: {
      keyVersion,
      request: request.content,
      keyWrap: await wrapSecret(memberKey, wrapContext(accountId, found), vaultKey),
      memberName: {
        version: nameVersion,
        content: await sealName(keys.vault, 'household-member', accountId, nameVersion, name),
      },
      notes: {
        version: notesVersion,
        content: await sealNotes(
          notesKey,
          { vault, account: ownId, version: notesVersion },
          { managers, members: [...others, added] },
        ),
      },
      event: await unkeyedEvent(keys.vault, name),
      roster: await newRoster(own, keys.vault, roster, [...presentMembers(found, others), added]),
      ...(remembered && { contacts: remembered.sealed }),
    },
    book: remembered?.book ?? null,
    members: [...others.map(({ account }) => account), accountId],
  };
}

/**
 * 人を外し、鍵を入れ替える要求と、できたら端末に置く鍵。新しい鍵を渡すのは、控えに公開鍵があり、
 * いまの鍵で名札が開ける人だけ。サーバーが、前に外した人を混ぜられないようにするため
 * @param keep 画面で見せて、残すと決めた人。自分は入れない
 * @throws {UnverifiedMembers} `keep` に、新しい鍵を渡せない人がいる
 */
export async function newRemoval(
  own: OwnKeys,
  found: StoredHousehold,
  { keys, vaultKey: before, notes }: OpenedKeys,
  { keep, remove }: { readonly keep: readonly string[]; readonly remove: readonly string[] },
): Promise<{ readonly request: Removal; readonly keys: HouseholdKeys }> {
  const { accountId: ownId, exchange, notesKey, wrappingKey } = own;
  const { id, keyVersion } = found;
  const noted = settledMembers(found, notes.members ?? []);
  const others = found.members.filter(({ accountId }) => accountId !== ownId);
  const self = found.members.find(({ accountId }) => accountId === ownId);
  const shown = [...keep, ...remove].sort();
  // 見せた後に、入ったか抜けた人がいる
  if (
    !self ||
    others
      .map(({ accountId }) => accountId)
      .sort()
      .join() !== shown.join()
  ) {
    throw new HouseholdError('household-changed');
  }
  const people = await Promise.all(
    others.map(async ({ accountId, name }) => ({
      ...{ accountId, version: name.version },
      contact: noted.find(({ account }) => account === accountId),
      name:
        name.keyVersion === keyVersion
          ? await openName(keys.vault, 'household-member', accountId, name)
          : null,
    })),
  );
  const staying = people.filter(({ accountId }) => keep.includes(accountId));
  const members = staying.flatMap(({ accountId, version, contact, name }) =>
    contact && name !== null ? [{ accountId, version, contact, name }] : [],
  );
  if (members.length < staying.length) {
    throw new UnverifiedMembers(
      staying
        .filter(({ contact, name }) => !contact || name === null)
        .map(({ accountId }) => accountId),
    );
  }
  const nextKeyVersion = nextVersion(found, keyVersion);
  const vaultKey = generateVaultKey();
  try {
    const key = await importVaultKey(vaultKey);
    const vault = { id, keyVersion: nextKeyVersion, key };
    const context = (account: string) => wrapContext(account, vault);
    const homeName = await openName(keys.vault, 'household', id, found.name);
    const ownName = await openName(keys.vault, 'household-member', ownId, self.name);
    const named = async (
      type: Parameters<typeof sealName>[1],
      of: string,
      was: number,
      name: string,
    ) => {
      const version = nextVersion(found, was);
      return { version, content: await sealName(vault, type, of, version, name) };
    };
    // 開けない名前は、もう戻せない。入れ替えを止めずに、後で付け直してもらう
    const name = await named('household', id, found.name.version, homeName ?? '共有');
    const memberName = await named(
      'household-member',
      ownId,
      self.name.version,
      ownName ?? 'オーナー',
    );
    const notesVersion = nextVersion(found, found.notes.version);
    const request: Removal = {
      ...{ keyVersion, nextKeyVersion, name, memberName },
      keyWrap: await wrapSecret(wrappingKey, context(ownId), vaultKey),
      previousKey: await sealPreviousKey(
        await recordKeyFromVaultKey(key),
        { vault: id, keyVersion: nextKeyVersion, previousVersion: keyVersion },
        before,
      ),
      notes: {
        version: notesVersion,
        content: await sealNotes(
          notesKey,
          { vault: id, account: ownId, version: notesVersion },
          { managers: notes.managers, members: members.map(({ contact }) => contact) },
        ),
      },
      members: await Promise.all(
        members.map(async ({ accountId, version, contact, name: tag }) => ({
          accountId,
          keyWrap: await wrapSecret(
            await memberKeyFor(exchange, contact.publicKey),
            context(accountId),
            vaultKey,
          ),
          memberName: await named('household-member', accountId, version, tag),
        })),
      ),
      removed: await Promise.all(
        people
          .filter(({ accountId }) => remove.includes(accountId))
          .map(async (person) => ({
            accountId: person.accountId,
            event: await unkeyedEvent(vault, person.name ?? ''),
          })),
      ),
      roster: await newRoster(
        own,
        vault,
        {
          term: notes.managers.at(-1)?.term ?? found.term,
          version: nextVersion(found, found.roster?.version ?? 0),
        },
        members.map(({ contact }) => contact),
      ),
    };
    const seen = newerSeen(keys.seen, { name: name.version, notes: notesVersion });
    const held = [...(keys.vault.previous ?? []), keys.vault, vault];
    return {
      request,
      keys: {
        ...keys,
        vault: vaultOf(id, new Map(held.map((each) => [each.keyVersion, each.key])), vault),
        ...(seen && { seen }),
        members: [...keep],
      },
    };
  } finally {
    vaultKey.fill(0);
  }
}

async function openAsked(
  context: { readonly vault: string; readonly keyVersion: number; readonly invite: string },
  invite: StoredInvite,
  { content }: NonNullable<StoredInvite['request']>,
  notesKey: OwnKeys['notesKey'],
) {
  let secret: InviteSecret | undefined;
  try {
    secret = await openInviteSecret(notesKey, context, invite.secret);
    return await openRequest(await inviteKeyFromSecret(secret), context, content);
  } catch {
    return null;
  } finally {
    secret?.fill(0);
  }
}

/** 控えの「招待中」を、いまの様子に合わせる。受けた人は外し、取り消した・断られた・切れた人は除く */
export const settledMembers = (
  { members, directInvites }: Pick<StoredHousehold, 'members' | 'directInvites'>,
  noted: readonly NotedMember[],
): readonly NotedMember[] =>
  noted.flatMap((member) => {
    const { account, publicKey, isInvited } = member;
    if (!isInvited) return [member];
    if (members.some(({ accountId }) => accountId === account)) return [{ account, publicKey }];
    return directInvites.some(({ accountId }) => accountId === account) ? [member] : [];
  });

/** 名簿に載せる人。控えには、抜けた人も、鍵を入れ替えるまで残っている */
export const presentMembers = (
  { members, directInvites }: Pick<StoredHousehold, 'members' | 'directInvites'>,
  noted: readonly NotedMember[],
): readonly Contact[] =>
  noted.filter(({ account }) =>
    [...members, ...directInvites].some(({ accountId }) => accountId === account),
  );

/** 公開鍵が同じか */
export const isSameKey = (
  { publicKey: a }: Pick<Contact, 'publicKey'>,
  { publicKey: b }: Pick<Contact, 'publicKey'>,
): boolean => a.length === b.length && a.every((byte, index) => byte === b[index]);
