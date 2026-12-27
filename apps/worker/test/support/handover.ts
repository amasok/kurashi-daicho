// オーナーを譲る人の端末。どの人も、サーバーから受け取ったものだけを使う。名前は架空のもの
import type { CompleteHandoverRequest } from '@torisetsu/contract/household';
import {
  handoverKeyFor,
  handoverKeyFrom,
  type HouseholdNotes,
  importVaultKey,
  encryptRecord,
  openHandover,
  recordKeyFromVaultKey,
  sealHandover,
} from '@torisetsu/crypto';
import { expect } from 'vitest';
import { base64Url, bytesOf } from './client.ts';
import { type Person, SHARED } from './household.ts';

export const handoverOf = (vault: string) => `${SHARED}/${vault}/handover`;

export const ask = (owner: Person, to: Person, id: string = crypto.randomUUID()) =>
  owner.browser.post(handoverOf(owner.vault), { id, accountId: to.id });

export const cancel = (person: Person, id: string, vault = person.vault) =>
  person.delete(handoverOf(vault), { id });

export const accept = (person: Person, id: string, authKey = person.authKey) =>
  person.browser.post(`${handoverOf(person.vault)}/accept`, { authKey, id });

export const sendCompletion = (owner: Person, body: unknown, vault = owner.vault) =>
  owner.browser.post(`${handoverOf(vault)}/complete`, body);

/** 頼んで、引き受けるところまで */
export async function agree(owner: Person, to: Person): Promise<string> {
  const id = crypto.randomUUID();
  expect((await ask(owner, to, id)).status).toBe(204);
  expect((await accept(to, id)).status).toBe(204);
  return id;
}

/** 替える要求。伝言は、全員の公開鍵を知っているものとして作る */
export async function newCompletion(
  owner: Person,
  to: Person,
  id: string,
  everyone: readonly Person[],
): Promise<CompleteHandoverRequest> {
  const { id: vault, keyVersion, term: before, versionFloor } = await owner.shared();
  const term = Math.max(before, versionFloor) + 1;
  const { own } = await owner.keyPair();
  const contacts = await Promise.all(everyone.map((person) => person.contact()));
  const manager = await to.contact();
  const event = crypto.randomUUID();
  const key = await recordKeyFromVaultKey(await importVaultKey(await owner.vaultKey()));
  const text = new TextEncoder().encode(JSON.stringify({ format: 1, name: to.name }));
  const context = { vault, keyVersion, type: 'household-event', id: event, version: 1 };
  return {
    authKey: owner.authKey,
    id,
    accountId: to.id,
    keyVersion,
    term,
    messages: await Promise.all(
      contacts.map(async ({ account, publicKey }) => ({
        accountId: account,
        content: base64Url(
          await sealHandover(
            await handoverKeyFor(own, publicKey),
            { vault, recipient: account, term, keyVersion },
            manager,
            contacts,
          ),
        ),
      })),
    ),
    event: { id: event, content: base64Url(await encryptRecord(key, context, text)) },
  };
}

export async function handOver(owner: Person, to: Person, everyone: readonly Person[]) {
  const body = await newCompletion(owner, to, await agree(owner, to), everyone);
  expect((await sendCompletion(owner, body)).status).toBe(204);
  return body;
}

/** 控えに、届いた伝言をたどった先のオーナーを書き足す */
export async function follow(person: Person): Promise<HouseholdNotes> {
  const { id: vault, handoverMessages } = await person.shared();
  const { own } = await person.keyPair();
  let { managers, members } = await person.notes();
  for (const { term, keyVersion, content } of handoverMessages) {
    const last = managers.at(-1);
    if (!last || term <= last.term) continue;
    const told = await openHandover(
      await handoverKeyFrom(last.publicKey, own),
      { vault, recipient: person.id, term, keyVersion },
      bytesOf(content),
    );
    managers = [
      ...managers.slice(0, -1),
      { ...last, lastKeyVersion: keyVersion },
      { ...told.manager, term },
    ];
    members = told.members?.filter(({ account }) => account !== person.id);
  }
  return { managers, ...(members && { members }) };
}

/** 書き足した控えと、包み直した鍵を送る。新しいオーナーは、名簿も作る */
export async function noteOwner(person: Person) {
  const { id, keyVersion, term, notes: stored, versionFloor, managerId } = await person.shared();
  const notes = await follow(person);
  const version = Math.max(stored.version, versionFloor) + 1;
  const vaultKey = await person.vaultKey();
  const body = {
    authKey: person.authKey,
    keyVersion,
    keyWrap: await person.ownWrap(id, vaultKey, keyVersion),
    notes: { version, term, content: await person.sealNotes(id, version, notes) },
    ...(managerId === person.id && { roster: await person.newRoster(...(notes.members ?? [])) }),
  };
  return body;
}
