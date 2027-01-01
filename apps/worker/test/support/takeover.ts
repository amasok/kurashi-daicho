// オーナーの引き継ぎをする人の端末 (docs/takeover.md)。どの人も、サーバーから受け取ったものだけを使う。名前は架空のもの
import type {
  ChooseSuccessorRequest,
  CompleteTakeoverRequest,
  RemoveMembersRequest,
  RequestTakeoverRequest,
  RewrapSharedRequest,
} from '@torisetsu/contract/household';
import {
  handoverKeyFor,
  importVaultKey,
  memberKeyFrom,
  openRoster,
  openTakeover,
  recordKeyFromVaultKey,
  type Roster,
  rosterSealKeyFrom,
  sealRoster,
  sealTakeover,
  sharedWrappingKeyFromAccountKey,
  type Successor,
  unwrapSecret,
  type VaultKey,
} from '@torisetsu/crypto';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { base64Url, bytesOf } from './client.ts';
import { admit, type Person, seal, setUp, SHARED } from './household.ts';

export const takeoverOf = (vault: string) => `${SHARED}/${vault}/takeover`;

const recordKeyOf = async (vaultKey: VaultKey) =>
  recordKeyFromVaultKey(await importVaultKey(vaultKey));

/** 確かめたときの名前のある控え */
const namedOf = (people: readonly Person[]): Promise<Successor[]> =>
  Promise.all(people.map(async (person) => ({ ...(await person.contact()), name: person.name })));

/** あとを頼む人を書いた名簿。`everyone` はオーナーも入れた全員で、`successor` は、その中の 1 人 */
export async function newNamedRoster(
  owner: Person,
  everyone: readonly Person[],
  successor: Person | undefined,
  using?: { readonly vaultKey: VaultKey; readonly keyVersion: number },
) {
  const { id: vault, keyVersion, term, roster, versionFloor } = await owner.shared();
  const { own } = await owner.keyPair();
  const version = Math.max(roster?.version ?? 0, versionFloor) + 1;
  const members = await namedOf(everyone);
  const sealed = await sealRoster(
    await recordKeyOf(using?.vaultKey ?? (await owner.vaultKey())),
    { account: owner.id, keyPair: own },
    { vault, keyVersion: using?.keyVersion ?? keyVersion, term, version },
    members,
    members.find(({ account }) => account === successor?.id),
  );
  return {
    version,
    content: base64Url(sealed.roster),
    seals: sealed.seals.map(({ account, seal: mark }) => ({
      accountId: account,
      seal: base64Url(mark),
    })),
    ...(successor && { successor: successor.id }),
  };
}

export async function newChoice(
  owner: Person,
  everyone: readonly Person[],
  successor?: Person,
): Promise<ChooseSuccessorRequest> {
  return {
    authKey: owner.authKey,
    keyVersion: (await owner.shared()).keyVersion,
    accountId: successor?.id ?? null,
    roster: await newNamedRoster(owner, everyone, successor),
  };
}

export const sendChoice = (owner: Person, body: unknown, vault = owner.vault) =>
  owner.put(`${SHARED}/${vault}/successor`, body);

export async function choose(owner: Person, everyone: readonly Person[], successor?: Person) {
  const body = await newChoice(owner, everyone, successor);
  expect((await sendChoice(owner, body)).status).toBe(204);
  return body;
}

/** 人を外し、選んだ人を書き写した名簿も作り直す要求 */
export async function newNamedRemoval(
  owner: Person,
  staying: readonly Person[],
  removed: readonly Person[],
  successor?: Person,
): Promise<RemoveMembersRequest> {
  const body = await owner.newRemoval(...removed);
  const keyVersion = body.nextKeyVersion;
  const vaultKey = await unwrapSecret(
    await sharedWrappingKeyFromAccountKey(owner.account.accountKey),
    { account: owner.id, target: owner.vault, version: keyVersion },
    bytesOf(body.keyWrap),
  );
  return {
    ...body,
    roster: await newNamedRoster(owner, staying, successor, { vaultKey, keyVersion }),
  };
}

async function newEvent(person: Person) {
  const { id: vault, keyVersion } = await person.shared();
  const id = crypto.randomUUID();
  const text = JSON.stringify({ format: 1, name: person.name });
  const type = 'household-event';
  return {
    id,
    keyVersion,
    content: await seal(await person.vaultKey(), vault, type, id, text, 1, keyVersion),
  };
}

export const newOffer = async (heir: Person): Promise<RequestTakeoverRequest> => ({
  authKey: heir.authKey,
  id: crypto.randomUUID(),
  event: await newEvent(heir),
});

export const sendOffer = (person: Person, body: unknown, vault = person.vault) =>
  person.browser.post(takeoverOf(vault), body);

/** 申し出る。返すのは申し出の ID */
export async function offer(heir: Person): Promise<string> {
  const body = await newOffer(heir);
  expect((await sendOffer(heir, body)).status).toBe(204);
  return body.id;
}

/** 自分への印で、いまの名簿を開く */
export async function rosterOf(person: Person): Promise<Roster> {
  const { id: vault, roster } = await person.shared();
  const manager = (await person.notes()).managers.at(-1);
  if (!roster?.seal || !manager) throw new Error('no roster');
  return openRoster(
    await recordKeyOf(await person.vaultKey()),
    await rosterSealKeyFrom(manager.publicKey, (await person.keyPair()).own),
    { vault, recipient: person.id, ...roster },
    { roster: bytesOf(roster.content), seal: bytesOf(roster.seal) },
  );
}

/** 替える要求。公開鍵は、前のオーナーの名簿から取る */
export async function newTakeover(heir: Person, id: string): Promise<CompleteTakeoverRequest> {
  const { id: vault, keyVersion, term: before, versionFloor, members } = await heir.shared();
  const term = Math.max(before, versionFloor) + 1;
  const listed = (await rosterOf(heir)).members.filter(({ account }) =>
    members.some(({ accountId }) => accountId === account),
  );
  const { own } = await heir.keyPair();
  const { id: eventId, content } = await newEvent(heir);
  return {
    authKey: heir.authKey,
    id,
    keyVersion,
    term,
    messages: await Promise.all(
      listed.map(async ({ account, publicKey }) => ({
        accountId: account,
        content: base64Url(
          await sealTakeover(
            await handoverKeyFor(own, publicKey),
            { vault, recipient: account, term, keyVersion },
            { account: heir.id, publicKey: own.publicKey },
            listed,
          ),
        ),
      })),
    ),
    event: { id: eventId, content },
  };
}

export const sendTakeover = (person: Person, body: unknown, vault = person.vault) =>
  person.browser.post(`${takeoverOf(vault)}/complete`, body);

/** いちばん新しい引き継ぎの伝言を、控えにある前のオーナーの公開鍵で確かめる */
export async function witness(person: Person) {
  const { id: vault, handoverMessages } = await person.shared();
  const message = handoverMessages.at(-1);
  const former = (await person.notes()).managers.at(-1);
  if (!message?.takeover || !former) throw new Error('no takeover');
  const { term, keyVersion } = message;
  const { roster, keyWrap } = message.takeover;
  if (!keyWrap) throw new Error('no wrap');
  const { own } = await person.keyPair();
  const vaultKey = await unwrapSecret(
    keyWrap.kind === 'member'
      ? await memberKeyFrom(former.publicKey, own)
      : await sharedWrappingKeyFromAccountKey(person.account.accountKey),
    { account: person.id, target: vault, version: keyVersion },
    bytesOf(keyWrap.wrap),
  );
  return openTakeover(
    await recordKeyOf(vaultKey),
    former,
    own,
    { vault, recipient: person.id, term, keyVersion, roster },
    {
      message: bytesOf(message.content),
      roster: bytesOf(roster.content),
      seal: bytesOf(roster.seal),
    },
  );
}

/** 引き継いだオーナーを控えに書き足し、鍵を包み直す要求。新しいオーナーは、名簿も作る */
export async function noteSuccessor(
  person: Person,
  everyone: readonly Person[],
): Promise<RewrapSharedRequest> {
  const {
    id: vault,
    keyVersion,
    term,
    notes: stored,
    versionFloor,
    managerId,
  } = await person.shared();
  const { manager, members } = await witness(person);
  const { managers } = await person.notes();
  const version = Math.max(stored.version, versionFloor) + 1;
  const notes = {
    managers: [
      ...managers.slice(0, -1),
      ...managers.slice(-1).map((last) => ({ ...last, lastKeyVersion: keyVersion })),
      { ...manager, term },
    ],
    ...(members && { members: members.filter(({ account }) => account !== person.id) }),
  };
  return {
    ...{ authKey: person.authKey, keyVersion },
    keyWrap: await person.ownWrap(vault, await person.vaultKey(), keyVersion),
    notes: { version, term, content: await person.sealNotes(vault, version, notes) },
    ...(managerId === person.id && { roster: await newNamedRoster(person, everyone, undefined) }),
  };
}

/** 何人かの保管庫で、2 人目をあとを頼む人に選んだところ */
export async function setUpFamily(people = 3, overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const { sent, server, owner, guest: heir, others } = await setUp(people, overrides);
  await owner.create();
  for (const person of [heir, ...others]) await admit(owner, person);
  const everyone = [owner, heir, ...others];
  await choose(owner, everyone, heir);
  return { sent, server, owner, heir, others, everyone };
}

/** 待つ日数を飛ばし、いま替えられるようにする */
export const makeReady = (vault: string, at: number) =>
  env.DB.prepare(
    'UPDATE households SET takeover_ready_at = ?2 WHERE vault_id = ?1 AND takeover_id IS NOT NULL',
  )
    .bind(vault, at)
    .run();

export interface HostRow {
  readonly manager_id: string | null;
  readonly term: number;
  readonly successor_id: string | null;
  readonly takeover_id: string | null;
  readonly takeover_at: number | null;
  readonly takeover_ready_at: number | null;
}

/** サーバーにある、いまの行 */
export async function hostRow(vault: string): Promise<HostRow> {
  const row = await env.DB.prepare(
    'SELECT manager_id, term, successor_id, takeover_id, takeover_at, takeover_ready_at FROM households WHERE vault_id = ?',
  )
    .bind(vault)
    .first<HostRow>();
  if (!row) throw new Error('no household');
  return row;
}
