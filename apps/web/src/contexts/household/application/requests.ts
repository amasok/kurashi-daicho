import {
  deriveInviteLookup,
  generateInviteSecret,
  generateVaultKey,
  type HouseholdInvite,
  importVaultKey,
  inviteKeyFromSecret,
  type InviteSecret,
  memberKeyFor,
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
import { type HouseholdKeys, newerSeen, type OpenedVault } from '../../vault/index.ts';
import { nextVersion, type OpenedKeys, type OwnKeys, vaultOf, wrapContext } from './keys.ts';
import { newEvent, openName, sealName } from './names.ts';
import {
  type Approval,
  type FoundInvite,
  HouseholdError,
  type NewEvent,
  type NewHousehold,
  type NewInvite,
  type NewRequest,
  type Removal,
  type StoredHousehold,
  type StoredInvite,
  UnverifiedMembers,
} from './ports.ts';

const FIRST = 1;

/** 保管庫を作る要求と、作れたら端末に置く鍵 */
export async function newHousehold(
  { accountId, exchange, stored: keyPair, notesKey, wrappingKey }: OwnKeys,
  { name, memberName }: { readonly name: string; readonly memberName: string },
): Promise<{ readonly request: NewHousehold; readonly keys: HouseholdKeys }> {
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
 * @returns 申し込みが、この招待のリンクを持つ人のものと確かめられなければ null
 */
export async function newApproval(
  { accountId: ownId, exchange, notesKey }: OwnKeys,
  found: StoredHousehold,
  invite: StoredInvite,
  request: NonNullable<StoredInvite['request']>,
  { keys, vaultKey, notes }: OpenedKeys,
): Promise<{
  readonly name: string;
  readonly approval: Approval;
  /** 認めた後の、控えにあるメンバー */
  readonly members: readonly string[];
} | null> {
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
  if (known && !sameBytes(known.publicKey, publicKey)) return null;
  const others = members.filter(({ account }) => account !== accountId);
  const notesVersion = nextVersion(found, found.notes.version);
  const nameVersion = request.nameVersion + 1;
  // 形は合っていても、曲線の上にない公開鍵では作れない
  const memberKey = await memberKeyFor(exchange, publicKey).catch(() => null);
  if (!memberKey) return null;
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
          { managers, members: [...others, { account: accountId, publicKey }] },
        ),
      },
      event: await unkeyed(keys.vault, name),
    },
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
  { accountId: ownId, exchange, notesKey, wrappingKey }: OwnKeys,
  found: StoredHousehold,
  { keys, vaultKey: before, notes }: OpenedKeys,
  { keep, remove }: { readonly keep: readonly string[]; readonly remove: readonly string[] },
): Promise<{ readonly request: Removal; readonly keys: HouseholdKeys }> {
  const { id, keyVersion } = found;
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
      contact: notes.members?.find(({ account, isInvited }) => account === accountId && !isInvited),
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
            event: await unkeyed(vault, person.name ?? ''),
          })),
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

/** 鍵の版を、要求のほかのところで伝える知らせ */
async function unkeyed(vault: OpenedVault, name: string): Promise<NewEvent> {
  const { id, content } = await newEvent(vault, { name });
  return { id, content };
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

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);
