// `/api/shared` のテストの道具。1 人が、いくつもの共有の保管庫に入る
import {
  type ApproveRequest,
  type CreateHouseholdRequest,
  type CreateSharedInviteRequest,
  openSharedInviteResponseSchema,
  type RequestToJoinRequest,
  type RewrapSharedRequest,
  sharedEventsResponseSchema,
  type SharedResponse,
  sharedResponseSchema,
} from '@torisetsu/contract/household';
import type { MemberRole } from '@torisetsu/domain/household';
import { expect } from 'vitest';
import { captureMail, register } from './client.ts';
import { emailOf, type HouseholdState, type MadeInvite, newServer, Person } from './household.ts';

export const SHARED = '/api/shared';
export const OPEN_SHARED = `${SHARED}/invites/open`;
export const invitesOf = (vault: string) => `${SHARED}/${vault}/invites`;

export interface SharedInvite extends MadeInvite {
  readonly vault: string;
  readonly body: CreateSharedInviteRequest;
}

export class SharedPerson extends Person {
  /** いま使っている保管庫。作るか参加すると替わる */
  vault = '';

  static override async register(...[server, sent, number]: Parameters<typeof Person.register>) {
    const { browser, account } = await register(server, sent, emailOf(number));
    return new SharedPerson(browser, account, `架空の人${String(number)}`);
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

  protected override state(): Promise<HouseholdState> {
    return this.shared();
  }

  async events(since = 0, vault = this.vault) {
    const response = await this.browser.get(`${SHARED}/${vault}/events?since=${String(since)}`);
    expect(response.status).toBe(200);
    return sharedEventsResponseSchema.parse(await response.json()).events;
  }

  override async create(): Promise<CreateHouseholdRequest> {
    const body = await this.newHousehold();
    expect((await this.browser.post(SHARED, body)).status).toBe(204);
    this.vault = body.id;
    return body;
  }

  async newSharedInvite(role: MemberRole = 'edit'): Promise<SharedInvite> {
    const made = await this.newInvite();
    return { ...made, vault: this.vault, body: { ...made.body, role } };
  }

  sendInvite({ vault, body }: SharedInvite) {
    return this.browser.post(invitesOf(vault), body);
  }

  async inviteAs(role: MemberRole = 'edit'): Promise<SharedInvite> {
    const made = await this.newSharedInvite(role);
    expect((await this.sendInvite(made)).status).toBe(204);
    return made;
  }

  cancel({ vault, id }: SharedInvite) {
    return this.delete(`${invitesOf(vault)}/${id}`);
  }

  override openInvite(lookup: string) {
    return this.browser.post(OPEN_SHARED, { lookup });
  }

  override async opened(lookup: string) {
    const response = await this.openInvite(lookup);
    expect(response.status).toBe(200);
    return openSharedInviteResponseSchema.parse(await response.json());
  }

  override request(made: MadeInvite, body: RequestToJoinRequest) {
    return this.browser.post(`${SHARED}/invites/${made.id}/request`, body);
  }

  override sendApproval(inviteId: string, body: ApproveRequest) {
    return this.browser.post(`${invitesOf(this.vault)}/${inviteId}/approve`, body);
  }

  async newSharedRewrap(): Promise<RewrapSharedRequest> {
    const { id, keyVersion, notes, term } = await this.shared();
    const version = notes.version + 1;
    return {
      authKey: this.authKey,
      keyVersion,
      keyWrap: await this.ownWrap(id, await this.vaultKey()),
      notes: { version, term, content: await this.sealNotes(id, version, await this.notes()) },
    };
  }

  override rewrap(body: unknown) {
    return this.put(`${SHARED}/${this.vault}/wrap`, body);
  }
}

/** 何人かが登録したところ */
export async function setUpShared(people = 2, overrides: Partial<Record<keyof Env, unknown>> = {}) {
  const sent = captureMail();
  const server = newServer(overrides);
  const everyone: SharedPerson[] = [];
  for (let number = 0; number < people; number += 1) {
    everyone.push(await SharedPerson.register(server, sent, number));
  }
  const [owner, guest, ...others] = everyone;
  if (!owner || !guest) throw new Error('unexpected');
  return { sent, server, owner, guest, others };
}

/** 招いて、申し込んで、認めるところまで済ませる。`guest` は、その保管庫を使うようになる */
export async function admit(owner: SharedPerson, guest: SharedPerson, role: MemberRole = 'edit') {
  const invite = await owner.inviteAs(role);
  const request = await guest.join(invite);
  const approval = await owner.approve(invite.id);
  guest.vault = owner.vault;
  return { invite, request, approval };
}
