// 共有の保管庫の API のテストの道具。端末の代わりに、本物の鍵で暗号化して送る。名前は架空のもの
import {
  type AcceptDirectInviteRequest,
  type ApproveRequest,
  type CreateDirectInviteRequest,
  type CreateHouseholdRequest,
  type CreateSharedInviteRequest,
  keyPairResponseSchema,
  type OpenSharedInviteResponse,
  openSharedInviteResponseSchema,
  type RemoveMembersRequest,
  type RenameRequest,
  type RequestToJoinRequest,
  type RewrapSharedRequest,
  sharedEventsResponseSchema,
  type SharedResponse,
  sharedResponseSchema,
} from '@torisetsu/contract/household';
import {
  type Contact,
  createExchangeKeyPair,
  deriveInviteLookup,
  directInviteKeyFor,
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
  openPreviousKey,
  openRequest,
  recordKeyFromVaultKey,
  sealContacts,
  sealDirectInvite,
  sealInvite,
  sealInviteSecret,
  sealNotes,
  sealPreviousKey,
  sealRequest,
  sealRoster,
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
export const directInvitesOf = (vault: string) => `${SHARED}/${vault}/direct-invites`;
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

  patch(path: string, body: unknown) {
    return this.#send('PATCH', path, body);
  }

  delete(path: string, body: object = {}) {
    return this.#send('DELETE', path, body);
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

  async ownWrap(vault: string, vaultKey: VaultKey, version = 1): Promise<string> {
    const key = await sharedWrappingKeyFromAccountKey(this.account.accountKey);
    const context = { account: this.id, target: vault, version };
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
  async vaultKey(vault = this.vault): Promise<VaultKey> {
    const { id, keyVersion, keyWrap } = await this.shared(vault);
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
    const manager = (await this.notes(vault)).managers.at(-1);
    if (!manager) throw new Error('no manager');
    const { own } = await this.keyPair();
    return unwrapSecret(await memberKeyFrom(manager.publicKey, own), context, wrap);
  }

  async notes(vault = this.vault): Promise<HouseholdNotes> {
    const { id, notes } = await this.shared(vault);
    const key = await notesKeyFromAccountKey(this.account.accountKey);
    const context = { vault: id, account: this.id, version: notes.version };
    return openNotes(key, context, bytesOf(notes.content));
  }

  /** 招く要求 */
  async newInvite(role: MemberRole = 'edit'): Promise<MadeInvite> {
    const { id: vault, keyVersion, term } = await this.shared();
    const [id, secret] = [crypto.randomUUID(), generateInviteSecret()];
    const { own } = await this.keyPair();
    const manager = { account: this.id, publicKey: own.publicKey, name: this.name, term };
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
        content: await seal(
          vaultKey,
          vault,
          'household-member',
          accountId,
          request.name,
          version,
          keyVersion,
        ),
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
        content: await seal(vaultKey, vault, 'household-event', eventId, joined, 1, keyVersion),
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

  /** 控えに書く、その人の公開鍵 */
  async contact(): Promise<Contact> {
    return { account: this.id, publicKey: (await this.keyPair()).own.publicKey };
  }

  /** 相手の控えを書き直す */
  async newContacts(...people: readonly Person[]) {
    const { contacts } = await this.list();
    const vault = this.account.request.vault.id;
    const version = (contacts?.version ?? 0) + 1;
    const key = await notesKeyFromAccountKey(this.account.accountKey);
    const list = await Promise.all(
      people.map(async (person) => ({
        ...(await person.contact()),
        name: person.name,
        confirmedAt: 1,
      })),
    );
    return {
      version,
      content: base64Url(await sealContacts(key, { vault, account: this.id, version }, list)),
    };
  }

  /** いまの鍵で、控えにいる人と `added` の名簿を作る */
  async newRoster(...added: readonly Contact[]) {
    const { id: vault, keyVersion, term, roster, versionFloor } = await this.shared();
    const { own } = await this.keyPair();
    const { members = [] } = await this.notes();
    const recordKey = await recordKeyFromVaultKey(await importVaultKey(await this.vaultKey()));
    const version = Math.max(roster?.version ?? 0, versionFloor) + 1;
    const others = members.filter(({ account }) => !added.some((one) => one.account === account));
    const sealed = await sealRoster(
      recordKey,
      { account: this.id, keyPair: own },
      { vault, keyVersion, term, version },
      [await this.contact(), ...others, ...added],
    );
    return {
      version,
      content: base64Url(sealed.roster),
      seals: sealed.seals.map(({ account, seal: mark }) => ({
        accountId: account,
        seal: base64Url(mark),
      })),
    };
  }

  /** 名前で招く要求 */
  async newDirectInvite(
    guest: Person,
    role: MemberRole = 'edit',
  ): Promise<CreateDirectInviteRequest> {
    const { id: vault, keyVersion, term, notes: stored, versionFloor } = await this.shared();
    const { own } = await this.keyPair();
    const contact = await guest.contact();
    const invite = crypto.randomUUID();
    const { managers, members = [] } = await this.notes();
    const version = Math.max(stored.version, versionFloor) + 1;
    return {
      authKey: this.authKey,
      id: invite,
      accountId: guest.id,
      keyVersion,
      role,
      content: base64Url(
        await sealDirectInvite(
          await directInviteKeyFor(own, contact.publicKey),
          { vault, keyVersion, invite, manager: this.id, recipient: guest.id },
          {
            household: HOME,
            manager: { name: this.name, term },
            role,
            expiresAt: Date.now() + 1e9,
          },
        ),
      ),
      keyWrap: base64Url(
        await wrapSecret(
          await memberKeyFor(own, contact.publicKey),
          { account: guest.id, target: vault, version: keyVersion },
          await this.vaultKey(),
        ),
      ),
      notes: {
        version,
        content: await this.sealNotes(vault, version, {
          managers,
          members: [
            ...members.filter(({ account }) => account !== guest.id),
            { ...contact, isInvited: true },
          ],
        }),
      },
      roster: await this.newRoster(contact),
    };
  }

  sendDirectInvite(body: unknown, vault = this.vault) {
    return this.browser.post(directInvitesOf(vault), body);
  }

  async inviteDirectly(guest: Person, role: MemberRole = 'edit') {
    const body = await this.newDirectInvite(guest, role);
    expect((await this.sendDirectInvite(body)).status).toBe(204);
    return body;
  }

  /** 届いた招待を受ける要求。公開鍵は、控えにあるはずのものを、招いた人から受け取る */
  async newAcceptance(owner: Person): Promise<AcceptDirectInviteRequest> {
    const [invite] = (await this.list()).received;
    if (!invite) throw new Error('no invite');
    const { householdId: vault, keyVersion, term, notesVersion, nameVersion } = invite;
    const manager = await owner.contact();
    const vaultKey = await unwrapSecret(
      await memberKeyFrom(manager.publicKey, (await this.keyPair()).own),
      { account: this.id, target: vault, version: keyVersion },
      bytesOf(invite.keyWrap),
    );
    const [version, eventId] = [nameVersion + 1, crypto.randomUUID()];
    const joined = JSON.stringify({ format: 1, name: this.name });
    const type = 'household-member';
    return {
      authKey: this.authKey,
      keyVersion,
      keyWrap: await this.ownWrap(vault, vaultKey, keyVersion),
      memberName: {
        version,
        content: await seal(vaultKey, vault, type, this.id, this.name, version, keyVersion),
      },
      notes: {
        version: notesVersion + 1,
        content: await this.sealNotes(vault, notesVersion + 1, {
          managers: [{ ...manager, term }],
        }),
      },
      event: {
        id: eventId,
        content: await seal(vaultKey, vault, 'household-event', eventId, joined, 1, keyVersion),
      },
    };
  }

  sendAcceptance(vault: string, invite: string, body: unknown) {
    return this.browser.post(`${directInvitesOf(vault)}/${invite}/accept`, body);
  }

  /** 名前の招待を取り消すか、断る */
  endDirectInvite(vault: string, invite: string, body: object = {}) {
    return this.delete(`${directInvitesOf(vault)}/${invite}`, body);
  }

  /** 包み直す要求。控えも書き直す */
  async newRewrap(): Promise<RewrapSharedRequest> {
    const { id, keyVersion, notes, term, versionFloor } = await this.shared();
    const version = Math.max(notes.version, versionFloor) + 1;
    return {
      authKey: this.authKey,
      keyVersion,
      keyWrap: await this.ownWrap(id, await this.vaultKey(), keyVersion),
      notes: { version, term, content: await this.sealNotes(id, version, await this.notes()) },
    };
  }

  /** 前の版の鍵を、いまの版から順にたどって開く */
  async oldKey(version: number): Promise<VaultKey> {
    const { id, keyVersion, previousKeys } = await this.shared();
    let [key, at] = [await this.vaultKey(), keyVersion];
    while (at > version) {
      const link = previousKeys.find((one) => one.keyVersion === at);
      if (!link) throw new Error('chain is broken');
      const recordKey = await recordKeyFromVaultKey(await importVaultKey(key));
      const { previousVersion } = link;
      const context = { vault: id, keyVersion: at, previousVersion };
      key = await openPreviousKey(recordKey, context, bytesOf(link.key));
      at = previousVersion;
    }
    return key;
  }

  /** 人を外して鍵を入れ替える要求 */
  async newRemoval(...removed: readonly Person[]): Promise<RemoveMembersRequest> {
    const vault = await this.shared();
    const { id, keyVersion, versionFloor, members, notes: stored } = vault;
    const next = (version: number) => Math.max(version, versionFloor) + 1;
    const nextKeyVersion = next(keyVersion);
    const [current, vaultKey] = [await this.vaultKey(), generateVaultKey()];
    const recordKey = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
    const { own } = await this.keyPair();
    const { managers, members: noted = [] } = await this.notes();
    const gone = removed.map((person) => person.id);
    const sealed = async (type: string, target: string, text: string, version: number) => ({
      version,
      content: await seal(vaultKey, id, type, target, text, version, nextKeyVersion),
    });
    const tag = (accountId: string, name: string) => {
      const member = members.find((one) => one.accountId === accountId);
      return sealed('household-member', accountId, name, next(member?.name.version ?? 0));
    };
    const staying = members.filter(
      ({ accountId }) => accountId !== this.id && !gone.includes(accountId),
    );
    const notesVersion = next(stored.version);
    return {
      authKey: this.authKey,
      keyVersion,
      nextKeyVersion,
      keyWrap: await this.ownWrap(id, vaultKey, nextKeyVersion),
      previousKey: base64Url(
        await sealPreviousKey(
          recordKey,
          { vault: id, keyVersion: nextKeyVersion, previousVersion: keyVersion },
          current,
        ),
      ),
      name: await sealed('household', id, HOME, next(vault.name.version)),
      memberName: await tag(this.id, this.name),
      notes: {
        version: notesVersion,
        content: await this.sealNotes(id, notesVersion, {
          managers,
          members: noted.filter(({ account }) => !gone.includes(account)),
        }),
      },
      members: await Promise.all(
        staying.map(async ({ accountId }) => {
          const contact = noted.find(({ account }) => account === accountId);
          if (!contact) throw new Error('not in the notes');
          return {
            accountId,
            keyWrap: base64Url(
              await wrapSecret(
                await memberKeyFor(own, contact.publicKey),
                { account: accountId, target: id, version: nextKeyVersion },
                vaultKey,
              ),
            ),
            memberName: await tag(accountId, `残った ${accountId.slice(0, 4)}`),
          };
        }),
      ),
      removed: await Promise.all(
        removed.map(async (person) => {
          const event = crypto.randomUUID();
          const text = JSON.stringify({ format: 1, name: person.name });
          const { content } = await sealed('household-event', event, text, 1);
          return { accountId: person.id, event: { id: event, content } };
        }),
      ),
    };
  }

  sendRemoval(body: unknown, vault = this.vault) {
    return this.browser.post(`${SHARED}/${vault}/remove`, body);
  }

  async remove(...removed: readonly Person[]): Promise<RemoveMembersRequest> {
    const body = await this.newRemoval(...removed);
    expect((await this.sendRemoval(body)).status).toBe(204);
    return body;
  }

  async #event(vault: string, detail: object) {
    const { keyVersion } = await this.shared(vault);
    const id = crypto.randomUUID();
    const text = JSON.stringify({ format: 1, ...detail });
    const content = await seal(
      await this.vaultKey(vault),
      vault,
      'household-event',
      id,
      text,
      1,
      keyVersion,
    );
    return { id, keyVersion, content };
  }

  async newLeave(vault = this.vault) {
    return { event: await this.#event(vault, { name: this.name }) };
  }

  leave(body: object, vault = this.vault) {
    return this.browser.post(`${SHARED}/${vault}/leave`, body);
  }

  async newRole(member: Person, role: MemberRole) {
    const event = await this.#event(this.vault, { name: member.name, role });
    return { role, event, ...(role === 'edit' && { authKey: this.authKey }) };
  }

  sendRole(member: Person, body: unknown, vault = this.vault) {
    return this.patch(`${SHARED}/${vault}/members/${member.id}`, body);
  }

  async setRole(member: Person, role: MemberRole) {
    expect((await this.sendRole(member, await this.newRole(member, role))).status).toBe(204);
  }

  /** 保管庫の名前か、自分の名札を変える要求 */
  async newRename(of: 'household' | 'household-member', name: string): Promise<RenameRequest> {
    const { id, keyVersion, versionFloor, members, ...vault } = await this.shared();
    const mine = members.find(({ accountId }) => accountId === this.id);
    const before = of === 'household' ? vault.name.version : (mine?.name.version ?? 0);
    const version = Math.max(before, versionFloor) + 1;
    const target = of === 'household' ? id : this.id;
    const content = await seal(await this.vaultKey(), id, of, target, name, version, keyVersion);
    return { keyVersion, name: { version, content } };
  }

  sendRename(of: 'household' | 'household-member', body: unknown, vault = this.vault) {
    return this.patch(`${SHARED}/${vault}${of === 'household' ? '' : '/members/me'}`, body);
  }

  disband(vault = this.vault) {
    return this.delete(`${SHARED}/${vault}`, { authKey: this.authKey });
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
export async function seal(
  vaultKey: VaultKey,
  vault: string,
  type: string,
  id: string,
  text: string,
  version = 1,
  keyVersion = 1,
): Promise<string> {
  const key = await recordKeyFromVaultKey(await importVaultKey(vaultKey));
  const context = { vault, keyVersion, type, id, version };
  return base64Url(await encryptRecord(key, context, new TextEncoder().encode(text)));
}
