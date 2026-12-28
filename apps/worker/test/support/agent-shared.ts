// エージェントが共有の保管庫を使うテストの道具。名前は架空のもの
import {
  type AgentToken,
  decryptRecord,
  importVaultKey,
  recordKeyFromVaultKey,
  type VaultKey,
  wrappingKeyFromAgentToken,
  wrapSecret,
} from '@torisetsu/crypto';
import type { AgentVaultSetting } from '@torisetsu/domain/agent';
import type { MemberRole } from '@torisetsu/domain/household';
import type { SignalSchedule } from '@torisetsu/domain/reminder';
import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import { newToken, TOKENS } from './agent.ts';
import { base64Url, bytesOf } from './client.ts';
import { admit, type Person, seal, SHARED, setUp } from './household.ts';
import { Library } from './library.ts';
import { Agent, newProduct } from './mcp.ts';

/** 端末と同じに、共有の VK をトークンで包む */
export async function wrapFor(token: AgentToken, person: Person, vaultId = person.vault) {
  const { keyVersion } = await person.shared(vaultId);
  const context = { account: person.id, target: vaultId, version: keyVersion };
  const key = await wrappingKeyFromAgentToken(token);
  const wrap = await wrapSecret(key, context, await person.vaultKey(vaultId));
  return { vaultId, keyVersion, keyWrap: base64Url(wrap) };
}

type Overrides = Parameters<typeof newToken>[1];

/** 共有の保管庫も使うトークンを作る要求 */
export async function newSharedToken(
  person: Person,
  overrides: Overrides = {},
  vaults: readonly string[] = [person.vault],
) {
  const made = await newToken(person.account, overrides);
  const shared = await Promise.all(vaults.map((id) => wrapFor(made.token, person, id)));
  return { ...made, body: { ...made.body, shared } };
}

export async function connectShared(
  person: Person,
  overrides?: Overrides,
  vaults?: readonly string[],
): Promise<Agent> {
  const { body, text } = await newSharedToken(person, overrides, vaults);
  expect((await person.browser.post(TOKENS, body)).status).toBe(204);
  return new Agent(person.browser.server, text);
}

async function eventOf(person: Person, detail: object) {
  const { id: vault, keyVersion } = await person.shared();
  const id = crypto.randomUUID();
  const text = JSON.stringify({ format: 1, ...detail });
  const key = await person.vaultKey();
  const content = await seal(key, vault, 'household-event', id, text, 1, keyVersion);
  return { id, keyVersion, content };
}

const proofOf = (person: Person, allowed: boolean) => (allowed ? { authKey: person.authKey } : {});

/** 保管庫の設定を変える要求 */
export const newSetting = async (person: Person, setting: AgentVaultSetting, allowed: boolean) => ({
  ...{ setting, allowed, event: await eventOf(person, { setting, allowed }) },
  ...proofOf(person, allowed),
});

export const sendSetting = (person: Person, body: unknown, vault = person.vault) =>
  person.put(`${SHARED}/${vault}/agents`, body);

export async function allowVault(
  owner: Person,
  allowed = true,
  setting: AgentVaultSetting = 'access',
) {
  const body = await newSetting(owner, setting, allowed);
  expect((await sendSetting(owner, body)).status).toBe(204);
}

/** 人ごとの設定を変える要求 */
export const newAllowance = async (owner: Person, member: Person, allowed: boolean) => ({
  ...{ allowed, event: await eventOf(owner, { name: member.name, allowed }) },
  ...proofOf(owner, allowed),
});

export const sendAllowance = (
  person: Person,
  member: Person,
  body: unknown,
  vault = person.vault,
) => person.put(`${SHARED}/${vault}/members/${member.id}/agents`, body);

export async function allowMember(owner: Person, member: Person, allowed = true) {
  const body = await newAllowance(owner, member, allowed);
  expect((await sendAllowance(owner, member, body)).status).toBe(204);
}

/** 2 人の保管庫で、両方のエージェントを許し、許された人がつないだところ */
export async function setUpShared(
  {
    role = 'edit',
    ...tokens
  }: { readonly role?: MemberRole; readonly canAdd?: boolean; readonly canDelete?: boolean } = {},
  overrides?: Parameters<typeof setUp>[1],
  people = 2,
) {
  const found = await setUp(people, overrides);
  const { owner, guest } = found;
  await owner.create();
  await admit(owner, guest, role);
  await allowVault(owner);
  await allowMember(owner, guest);
  const agent = await connectShared(guest, { canAdd: true, canDelete: true, ...tokens });
  return { ...found, vault: owner.vault, agent };
}

/** 端末と同じに、共有の保管庫に記録を足す */
export async function addShared(
  person: Person,
  fields: object = {},
  signal?: SignalSchedule,
): Promise<string> {
  const { id: vault, keyVersion } = await person.shared();
  const id = crypto.randomUUID();
  const json = JSON.stringify(newProduct(fields));
  const record = await seal(await person.vaultKey(), vault, 'product', id, json, 1, keyVersion);
  await new Library(person.browser, vault).write(id, 0, { keyVersion, record, signal });
  return id;
}

async function open(key: VaultKey, context: Parameters<typeof decryptRecord>[1], sealed: string) {
  const recordKey = await recordKeyFromVaultKey(await importVaultKey(key));
  const plaintext = await decryptRecord(recordKey, context, bytesOf(sealed));
  return JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, unknown>;
}

/** 端末と同じに、共有の記録を開く */
export async function openShared(person: Person, id: string) {
  const row = await env.DB.prepare(
    'SELECT version, key_version AS keyVersion, record FROM products WHERE id = ?',
  )
    .bind(id)
    .first<{ version: number; keyVersion: number; record: string }>();
  if (!row) throw new Error('not found');
  const { version, keyVersion, record } = row;
  const context = { vault: person.vault, keyVersion, type: 'product', id, version };
  return open(await person.oldKey(keyVersion), context, record);
}

/** 知らせの種類・人・中身。古い順 */
export async function noticesOf(person: Person, prefix = 'agent') {
  const found = (await person.events())
    .filter(({ kind }) => kind.startsWith(prefix))
    .sort((a, b) => a.createdAt - b.createdAt);
  return Promise.all(
    found.map(async ({ id, kind, accountId, keyVersion, content }) => {
      const context = {
        ...{ vault: person.vault, keyVersion },
        ...{ type: 'household-event', id, version: 1 },
      };
      return {
        kind,
        accountId,
        ...(await open(await person.oldKey(keyVersion), context, content)),
      };
    }),
  );
}
