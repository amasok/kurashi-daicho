// 共有の保管庫の API のテストの道具。端末の代わりに、本物の鍵で暗号化して送る。名前は架空のもの
import {
  type ApproveRequest,
  type CreateHouseholdRequest,
  type CreateSharedInviteRequest,
  keyPairResponseSchema,
  type OpenSharedInviteResponse,
  openSharedInviteResponseSchema,
  type RequestToJoinRequest,
  type RewrapSharedRequest,
  sharedEventsResponseSchema,
  type SharedResponse,
  sharedResponseSchema,
} from '@torisetsu/contract/household';
import {
  createExchangeKeyPair,
  deriveInviteLookup,
  encryptRecord,
  type ExchangeKeyPair,
  exchangeWrappingKeyFromAccountKey,
  generateInviteSecret,
  generateVaultKey,
  type HouseholdNotes,
  importVaultKey,
  inviteKeyFromSecret,
  type InviteSecret,
  memberKeyFor,
  memberKeyFrom,
  notesKeyFromAccountKey,
  openExchangeKeyPair,
  openInvite,
  openInviteSecret,
  openNotes,
  openRequest,
  recordKeyFromVaultKey,
  sealInvite,
  sealInviteSecret,
  sealNotes,
  sealRequest,
  toExchangePublicKey,
  unwrapSecret,
  type VaultKey,
  sharedWrappingKeyFromAccountKey,
  wrapSecret,
} from '@torisetsu/crypto';
import type { MemberRole } from '@torisetsu/domain/household';
import { expect } from 'vitest';
import {
  type Account,
  base64Url,
  Browser,
  bytesOf,
  captureMail,
  ORIGIN,
  register,
  Server,
} from './client.ts';

export const SHARED = '/api/shared';
export const OPEN = `${SHARED}/invites/open`;
export const invitesOf = (vault: string) => `${SHARED}/${vault}/invites`;
export const HOME = '架空の一家';

export const emailOf = (number: number) => `person${String(number)}@example.com`;

/** 何人でも登録できるサーバー */
export function newServer(overrides: Partial<Record<keyof Env, unknown>> = {}): Server {
  return new Server({
    EMAIL_RECIPIENT_ALLOWLIST: Array.from({ length: 12 }, (_, index) => emailOf(index)).join(),
    ...overrides,
  });
}

export interface MadeInvite {
  readonly id: string;
  readonly secret: InviteSecret;
  readonly lookup: string;
  readonly vault: string;
  readonly body: CreateSharedInviteRequest;
}

/** 1 人の端末 */
export class Person {
  readonly browser: Browser;
  readonly account: Account;
  name: string;
  readonly id: string;
  /** いま使っている保管庫。作るか、認められると替わる */
  vault = '';

  constructor(browser: Browser, account: Account, name: string) {
    this.browser = browser;
    this.account = account;
    this.name = name;
    this.id = account.request.accountId;
  }

  static async register(server: Server, sent: ReturnType<typeof captureMail>, number: number) {
    const { browser, account } = await register(server, sent, emailOf(number));
    return new Person(browser, account, `架空の人${String(number)}`);
  }

  get authKey() {
    return this.account.request.authKey;
  }

  put(path: string, body: unknown) {
    return this.#send('PUT', path, body);
  }

  delete(path: string) {
    return this.#send('DELETE', path, {});
  }

  #send(method: string, path: string, body: unknown) {
    return this.browser.send(path, {
      method,
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async list(): Promise<SharedResponse> {
    const response = await this.browser.get(SHARED);
    expect(response.status).toBe(200);
    return sharedResponseSchema.parse(await response.json());
  }

  async shared(vault = this.vault) {
    const found = (await this.list()).households.find(({ id }) => id === vault);
    if (!found) throw new Error('not in the vault');
    return found;
  }

  async events(since = 0, vault = this.vault) {
    const response = await this.browser.get(`${SHARED}/${vault}/events?since=${String(since)}`);
    expect(response.status).toBe(200);
    return sharedEventsResponseSchema.parse(await response.json()).events;
  }

  /** 鍵の組。まだなければ作る。送るのは、作った後の要求 */
  async keyPair(): Promise<{ own: ExchangeKeyPair; body: CreateHouseholdRequest['keyPair'] }> {
    const wrappingKey = await exchangeWrappingKeyFromAccountKey(this.account.accountKey);
    const response = await this.browser.get('/api/identity/key-pair');
    const { keyPair } = keyPairResponseSchema.parse(await response.json());
    if (keyPair) {
      const publicKey = toExchangePublicKey(bytesOf(keyPair.publicKey));
      const wrap = bytesOf(keyPair.wrap);
      const own = await openExchangeKeyPair(wrappingKey, this.id, publicKey, wrap);
      return { own, body: keyPair };
    }
    const made = await createExchangeKeyPair(wrappingKey, this.id);
    const { publicKey } = made.keyPair;
    return {
      own: made.keyPair,
      body: { publicKey: base64Url(publicKey), wrap: base64Url(made.wrapped) },
    };
  }

  async sealNotes(vault: string, version: number, notes: HouseholdNotes): Promise<string> {
    const key = await notesKeyFromAccountKey(this.account.accountKey);
    return base64Url(await sealNotes(key, { vault, account: this.id, version }, notes));
  }

  async ownWrap(vault: string, vaultKey: VaultKey): Promise<string> {
    const key = await sharedWrappingKeyFromAccountKey(this.account.accountKey);
    const context = { account: this.id, target: vault, version: 1 };
    return base64Url(await wrapSecret(key, context, vaultKey));
  }

  /** 共有の保管庫を作る要求 */
  async newHousehold(): Promise<CreateHouseholdRequest> {
    const [id, vaultKey] = [crypto.randomUUID(), generateVaultKey()];
    const { own, body: keyPair } = await this.keyPair();
    const manager = { account: this.id, publicKey: own.publicKey, term: 1 };
    return {
      authKey: this.authKey,
      id,
      keyWrap: await this.ownWrap(id, vaultKey),
      keyPair,
      name: await seal(vaultKey, id, 'household', id, HOME),
      memberName: await seal(vaultKey, id, 'household-member', this.id, this.name),
      notes: await this.sealNotes(id, 1, { managers: [manager], members: [] }),
    };
  }

  async create(): Promise<CreateHouseholdRequest> {
    const body = await this.newHousehold();
    expect((await this.browser.post(SHARED, body)).status).toBe(204);
    this.vault = body.id;
    return body;
  }

  /** いま持っている包みから、共有の VK を開く。オーナーからの包みは、控えの公開鍵で確かめる */
  async vaultKey(): Promise<VaultKey> {
    const { id, keyVersion, keyWrap } = await this.shared();
    const context = { account: this.id, target: id, version: keyVersion };
    if (!keyWrap) throw new Error('no wrap');
    const wrap = bytesOf(keyWrap.wrap);
    if (keyWrap.kind !== 'member') {
      return unwrapSecret(
        await sharedWrappingKeyFromAccountKey(this.account.accountKey),
        context,
        wrap,
      );
    }
    const manager = (await this.notes()).managers.at(-1);
    if (!manager) throw new Error('no manager');
    const { own } = await this.keyPair();
    return unwrapSecret(await memberKeyFrom(manager.publicKey, own), context, wrap);
  }

  async notes(): Promise<HouseholdNotes> {
    const { id, notes } = await this.shared();
    const key = await notesKeyFromAccountKey(this.account.accountKey);
    const context = { vault: id, account: this.id, version: notes.version };
    return openNotes(key, context, bytesOf(notes.content));
  }

  /** 招く要求 */
  async newInvite(role: MemberRole = 'edit'): Promise<MadeInvite> {
    const { id: vault, keyVersion } = await this.shared();
    const [id, secret] = [crypto.randomUUID(), generateInviteSecret()];
    const { own } = await this.keyPair();
    const manager = { account: this.id, publicKey: own.publicKey, name: this.name, term: 1 };
    const context = { vault, keyVersion, invite: id };
    const lookup = base64Url(await deriveInviteLookup(secret));
    const notesKey = await notesKeyFromAccountKey(this.account.accountKey);
    return {
      id,
      secret,
      lookup,
      vault,
      body: {
        authKey: this.authKey,
        id,
        keyVersion,
        lookup,
        content: base64Url(
          await sealInvite(await inviteKeyFromSecret(secret), context, {
            household: HOME,
            manager,
            role,
          }),
        ),
        secret: base64Url(await sealInviteSecret(notesKey, { vault, invite: id }, secret)),
        role,
      },
    };
  }

  sendInvite({ vault, body }: MadeInvite) {
    return this.browser.post(invitesOf(vault), body);
  }

  async invite(role: MemberRole = 'edit'): Promise<MadeInvite> {
    const made = await this.newInvite(role);
    expect((await this.sendInvite(made)).status).toBe(204);
    return made;
  }

  cancel({ vault, id }: Pick<MadeInvite, 'vault' | 'id'>) {
    return this.delete(`${invitesOf(vault)}/${id}`);
  }

  openInvite(lookup: string) {
    return this.browser.post(OPEN, { lookup });
  }

  async opened(lookup: string): Promise<OpenSharedInviteResponse> {
    const response = await this.openInvite(lookup);
    expect(response.status).toBe(200);
    return openSharedInviteResponseSchema.parse(await response.json());
  }

  /** 招待を開いて、申し込む要求を作る */
  async newRequest({ secret, lookup }: MadeInvite): Promise<{
    invite: OpenSharedInviteResponse;
    body: RequestToJoinRequest;
  }> {
    const invite = await this.opened(lookup);
    const { id, householdId: vault, keyVersion, content, notesVersion } = invite;
    const context = { vault, keyVersion, invite: id };
    const inviteKey = await inviteKeyFromSecret(secret);
    const { manager } = await openInvite(inviteKey, context, bytesOf(content));
    const { own, body: keyPair } = await this.keyPair();
    const request = { account: this.id, publicKey: own.publicKey, name: this.name };
    const version = notesVersion + 1;
    return {
      invite,
      body: {
        authKey: this.authKey,
        lookup,
        keyPair,
        content: base64Url(await sealRequest(inviteKey, context, request)),
        notes: { version, content: await this.sealNotes(vault, version, { managers: [manager] }) },
      },
    };
  }

  request(made: MadeInvite, body: RequestToJoinRequest) {
    return this.browser.post(`${SHARED}/invites/${made.id}/request`, body);
  }

  async join(made: MadeInvite): Promise<RequestToJoinRequest> {
    const { body } = await this.newRequest(made);
    expect((await this.request(made, body)).status).toBe(204);
    return body;
  }

  /** サーバーにある申し込みを開いて、認める要求を作る。招待の秘密も、サーバーから取り戻す */
  async newApproval(inviteId: string): Promise<ApproveRequest> {
    const { id: vault, keyVersion, invites, notes: stored } = await this.shared();
    const invite = invites.find(({ id }) => id === inviteId);
    if (!invite?.request) throw new Error('no request');
    const { accountId, content, nameVersion } = invite.request;
    const notesKey = await notesKeyFromAccountKey(this.account.accountKey);
    const context = { vault, keyVersion: invite.keyVersion, invite: inviteId };
    const secret = await openInviteSecret(notesKey, context, bytesOf(invite.secret));
    const request = await openRequest(await inviteKeyFromSecret(secret), context, bytesOf(content));
    expect(request.account).toBe(accountId);
    const { own } = await this.keyPair();
    const vaultKey = await this.vaultKey();
    const { managers, members = [] } = await this.notes();
    const others = members.filter(({ account }) => account !== accountId);
    const added = { account: accountId, publicKey: request.publicKey };
    const [version, notesVersion] = [nameVersion + 1, stored.version + 1];
    const eventId = crypto.randomUUID();
    const joined = JSON.stringify({ format: 1, name: request.name });
    return {
      authKey: this.authKey,
      keyVersion,
      request: content,
      keyWrap: base64Url(
        await wrapSecret(
          await memberKeyFor(own, request.publicKey),
          { account: accountId, target: vault, version: keyVersion },
          vaultKey,
        ),
      ),
      memberName: {
        version,
        content: await seal(vaultKey, vault, 'household-member', accountId, request.name, version),
      },
      notes: {
        version: notesVersion,
        content: await this.sealNotes(vault, notesVersion, {
          managers,
          members: [...others, added],
        }),
      },
      event: {
        id: eventId,
        content: await seal(vaultKey, vault, 'household-event', eventId, joined),
      },
    };
  }

  sendApproval(inviteId: string, body: ApproveRequest) {
    return this.browser.post(`${invitesOf(this.vault)}/${inviteId}/approve`, body);
  }

  async approve(inviteId: string): Promise<ApproveRequest> {
    const body = await this.newApproval(inviteId);
    expect((await this.sendApproval(inviteId, body)).status).toBe(204);
    return body;
  }

  /** 包み直す要求。控えも書き直す */
  async newRewrap(): Promise<RewrapSharedRequest> {
    const { id, keyVersion, notes, term } = await this.shared();
    const version = notes.version + 1;
    return {
      authKey: this.authKey,
      keyVersion,
      keyWrap: await this.ownWrap(id, await this.vaultKey()),
      notes: { version, term, content: await this.sealNotes(id, version, await this.notes()) },
    };
  }

  rewrap(body: unknown) {
    return this.put(`${SHARED}/${this.vault}/wrap`, body);
  }
}

/** 何人かが登録したところ */
export async function setUp(people = 2, overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = newServer(overrides);
  const everyone: Person[] = [];
  for (let number = 0; number < people; number += 1) {
    everyone.push(await Person.register(server, sent, number));
  }
  const [owner, guest, ...others] = everyone;
  if (!owner || !guest) throw new Error('unexpected');
  return { sent, server, owner, guest, others };
}

/** 招いて、申し込んで、認めるところまで済ませる。`guest` は、その保管庫を使うようになる */
export async function admit(owner: Person, guest: Person, role: MemberRole = 'edit') {
  const invite = await owner.invite(role);
  const request = await guest.join(invite);
  const approval = await owner.approve(invite.id);
  guest.vault = owner.vault;
  return { invite, request, approval };
}

/** 共有の VK で、名前か知らせを暗号化する */
async function seal(
  vaultKey: VaultKey,
  vault: string,
  type: string,
  id: string,
  text: string,
  version = 1,
): Promise<string> {
  const key = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  const context = { vault, keyVersion: 1, type, id, version };
  return base64Url(await encryptRecord(key, context, new TextEncoder().encode(text)));
}
