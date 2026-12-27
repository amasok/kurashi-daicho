import {
  type AccountKey,
  deriveInviteLookup,
  generateInviteSecret,
  generateVaultKey,
  type HouseholdInvite,
  importVaultKey,
  inviteKeyFromSecret,
  type InviteSecret,
  memberKeyFor,
  notesKeyFromAccountKey,
  openInvite,
  openInviteSecret,
  openRequest,
  sealInvite,
  sealInviteSecret,
  sealNotes,
  sealRequest,
  wrappingKeyFromAccountKey,
  wrapSecret,
} from '@torisetsu/crypto';
import { shownHouseholdName } from '@torisetsu/domain/household';
import type { HouseholdKeys } from '../../vault/index.ts';
import { type OpenedKeys, ownKeyPair, wrapContext } from './keys.ts';
import { openName, sealJoined, sealName } from './names.ts';
import {
  type Approval,
  type FoundInvite,
  type HouseholdApi,
  HouseholdError,
  type NewHousehold,
  type NewInvite,
  type NewRequest,
  type StoredHousehold,
  type StoredInvite,
} from './ports.ts';

const FIRST = 1;

/** 家族を作る要求と、作れたら端末に置く鍵 */
export async function newHousehold(
  api: HouseholdApi,
  accountId: string,
  accountKey: AccountKey,
  { name, memberName }: { readonly name: string; readonly memberName: string },
): Promise<{ readonly request: NewHousehold; readonly keys: HouseholdKeys }> {
  const id = crypto.randomUUID();
  const { exchange, stored: keyPair } = await ownKeyPair(api, accountId, accountKey);
  const manager = { account: accountId, publicKey: exchange.publicKey, term: FIRST };
  const vaultKey = generateVaultKey();
  try {
    const vault = { id, keyVersion: FIRST, key: await importVaultKey(vaultKey) };
    const wrappingKey = await wrappingKeyFromAccountKey(accountKey);
    const notesContext = { vault: id, account: accountId, version: FIRST };
    const request = {
      id,
      keyWrap: await wrapSecret(wrappingKey, wrapContext(accountId, vault), vaultKey),
      keyPair,
      name: await sealName(vault, 'household', id, FIRST, name),
      memberName: await sealName(vault, 'household-member', accountId, FIRST, memberName),
      notes: await sealNotes(await notesKeyFromAccountKey(accountKey), notesContext, {
        managers: [manager],
        members: [],
      }),
    };
    return { request, keys: { id, vault, exchange, manager } };
  } finally {
    vaultKey.fill(0);
  }
}

/** 招く要求と、リンクに入れる秘密。秘密は、呼び出し側が消す */
export async function newInvite(
  accountId: string,
  found: StoredHousehold,
  { keys, notes, notesKey }: OpenedKeys,
): Promise<{ readonly request: NewInvite; readonly secret: InviteSecret }> {
  const { id: vault, keyVersion } = found;
  const own = found.members.find((member) => member.accountId === accountId);
  const manager = notes.managers.at(-1);
  const household = await openName(keys.vault, 'household', vault, found.name);
  const name = own && (await openName(keys.vault, 'household-member', accountId, own.name));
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
      publicKey: keys.exchange.publicKey,
      name,
      term: manager.term,
    },
  };
  const request = {
    id,
    keyVersion,
    lookup: await deriveInviteLookup(secret),
    content: await sealInvite(await inviteKeyFromSecret(secret), context, contents),
    secret: await sealInviteSecret(notesKey, context, secret),
  };
  return { request, secret };
}

/** 招待の中身を開く。サーバーが替えていれば失敗する */
export async function openFoundInvite(
  secret: InviteSecret,
  { id, householdId, keyVersion, content }: FoundInvite,
): Promise<HouseholdInvite> {
  const context = { vault: householdId, keyVersion, invite: id };
  return openInvite(await inviteKeyFromSecret(secret), context, content);
}

/** 申し込む要求と、申し込めたら端末に置く鍵。認められたら、聞かずに家族の鍵を受け取れる */
export async function newRequest(
  api: HouseholdApi,
  accountId: string,
  accountKey: AccountKey,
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
  const { exchange, stored: keyPair } = await ownKeyPair(api, accountId, accountKey);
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
        await notesKeyFromAccountKey(accountKey),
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
  ownId: string,
  found: StoredHousehold,
  invite: StoredInvite,
  request: NonNullable<StoredInvite['request']>,
  { keys, vaultKey, notes, notesKey }: OpenedKeys,
): Promise<{ readonly name: string; readonly approval: Approval } | null> {
  const { id: vault, keyVersion } = found;
  const context = { vault, keyVersion: invite.keyVersion, invite: invite.id };
  const asked = await openAsked(context, invite, request, notesKey);
  const name = asked && shownHouseholdName(asked.name);
  const { accountId } = request;
  if (!name || asked.account !== accountId) return null;
  const { publicKey } = asked;
  const { managers, members = [] } = notes;
  // 鍵の組は替えない。前に確かめた人と公開鍵が違えば、同じ人ではない
  const known = [...managers, ...members].find(({ account }) => account === accountId);
  if (known && !sameBytes(known.publicKey, publicKey)) return null;
  const others = members.filter(({ account }) => account !== accountId);
  const notesVersion = found.notes.version + 1;
  const nameVersion = request.nameVersion + 1;
  const eventId = crypto.randomUUID();
  // 形は合っていても、曲線の上にない公開鍵では作れない
  const memberKey = await memberKeyFor(keys.exchange, publicKey).catch(() => null);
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
      event: { id: eventId, content: await sealJoined(keys.vault, eventId, name) },
    },
  };
}

async function openAsked(
  context: { readonly vault: string; readonly keyVersion: number; readonly invite: string },
  invite: StoredInvite,
  { content }: NonNullable<StoredInvite['request']>,
  notesKey: OpenedKeys['notesKey'],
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
