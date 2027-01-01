import {
  type AcceptDirectInviteRequest,
  type AcceptHandoverRequest,
  type ApproveRequest,
  type CancelDirectInviteRequest,
  type CancelHandoverRequest,
  type ChangeRoleRequest,
  type ChooseSuccessorRequest,
  type CompleteHandoverRequest,
  type CompleteTakeoverRequest,
  type CreateDirectInviteRequest,
  type CreateHouseholdRequest,
  type CreateSharedInviteRequest,
  keyPairResponseSchema,
  type LeaveRequest,
  openSharedInviteResponseSchema,
  type RemoveMembersRequest,
  type RenameRequest,
  type RequestHandoverRequest,
  type RequestTakeoverRequest,
  type RequestToJoinRequest,
  type RewrapSharedRequest,
  sharedEventsResponseSchema,
  type SharedResponse,
  sharedResponseSchema,
  type SetMemberAgentsRequest,
  type SetVaultAgentsRequest,
} from '@torisetsu/contract/household';
import { IDENTITY_ROUTES, SHARED_ROUTES, type Url, urlOf } from '@torisetsu/contract/routes';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Bytes } from '@torisetsu/crypto';
import {
  type HouseholdApi,
  HouseholdError,
  type HouseholdErrorCode,
  type KeyedEvent,
  type NewEvent,
  type Handover,
  type NewRoster,
  type StoredHousehold,
  type StoredKeyPair,
  type StoredName,
  type Versioned,
} from '../application/ports.ts';

const CODES: Partial<
  Record<ErrorResponse['error'] | 'unreachable' | 'unexpected_response', HouseholdErrorCode>
> = {
  unreachable: 'unreachable',
  too_many_requests: 'too-many-requests',
  daily_limit_reached: 'daily-limit',
  unauthenticated: 'unauthenticated',
  forbidden: 'not-allowed',
  not_found: 'not-found',
  already_in_household: 'already-in-household',
  household_limit_reached: 'too-many-joined',
  owned_household_limit_reached: 'too-many-owned',
  key_pair_changed: 'key-pair-changed',
  invite_taken: 'invite-taken',
  invite_limit_reached: 'too-many-invites',
  household_full: 'household-full',
  household_changed: 'household-changed',
  vault_key_changed: 'vault-key-changed',
  proof_rejected: 'rejected',
  household_has_members: 'has-members',
  household_not_empty: 'not-empty',
  invalid_request: 'rejected',
};

/** 失敗の理由を、HouseholdError にする */
export const householdError = (failure: keyof typeof CODES): HouseholdError =>
  new HouseholdError(CODES[failure] ?? 'trouble');

interface Http {
  readonly get: (path: Url<'GET'>) => Promise<unknown>;
  readonly post: (path: Url<'POST'>, body: object) => Promise<unknown>;
  readonly put: (path: Url<'PUT'>, body: object) => Promise<unknown>;
  readonly patch: (path: Url<'PATCH'>, body: object) => Promise<unknown>;
  readonly delete: (path: Url<'DELETE'>, body?: object) => Promise<unknown>;
}

interface Encoding {
  readonly encode: (bytes: Bytes) => string;
  readonly decode: (text: string) => Bytes;
}

/** @param http 自分の API を呼ぶ。失敗は `householdError` で作った例外になる */
export function householdApi(http: Http, { encode, decode }: Encoding): HouseholdApi {
  const encodePair = ({ publicKey, wrap }: StoredKeyPair) => ({
    publicKey: encode(publicKey),
    wrap: encode(wrap),
  });
  const encodeVersioned = ({ version, content }: Versioned) => ({
    version,
    content: encode(content),
  });
  const encodeRoster = ({ version, content, seals, successor }: NewRoster) => ({
    ...encodeVersioned({ version, content }),
    seals: seals.map(({ accountId, seal }) => ({ accountId, seal: encode(seal) })),
    ...(successor !== undefined && { successor }),
  });
  const encodeEvent = ({ id, content }: NewEvent) => ({ id, content: encode(content) });
  const encodeMessages = (messages: Handover['messages']) =>
    messages.map(({ accountId, content }) => ({ accountId, content: encode(content) }));
  const encodeKeyed = (event: KeyedEvent) => ({
    ...encodeEvent(event),
    keyVersion: event.keyVersion,
  });
  const rename = (path: Url<'PATCH'>, { keyVersion, version, content }: StoredName) =>
    http.patch(path, {
      keyVersion,
      name: encodeVersioned({ version, content }),
    } satisfies RenameRequest);
  const opened = <T extends { readonly content: string }>(sealed: T) => ({
    ...sealed,
    content: decode(sealed.content),
  });
  const toKeyWrap = (keyWrap: SharedResponse['households'][number]['keyWrap']) =>
    keyWrap && { ...keyWrap, wrap: decode(keyWrap.wrap) };
  const toHousehold = (found: SharedResponse['households'][number]): StoredHousehold => ({
    ...found,
    name: opened(found.name),
    notes: opened(found.notes),
    keyWrap: toKeyWrap(found.keyWrap),
    previousKeys: found.previousKeys.map((held) => ({ ...held, key: decode(held.key) })),
    left: found.left.map((member) => ({ ...member, name: opened(member.name) })),
    members: found.members.map((member) => ({ ...member, name: opened(member.name) })),
    invites: found.invites.map((invite) => ({
      ...invite,
      secret: decode(invite.secret),
      request: invite.request && opened(invite.request),
    })),
    roster: found.roster && {
      ...opened(found.roster),
      seal: found.roster.seal === null ? null : decode(found.roster.seal),
    },
    handoverMessages: found.handoverMessages.map(({ takeover, ...message }) => ({
      ...opened(message),
      takeover: takeover && {
        roster: { ...opened(takeover.roster), seal: decode(takeover.roster.seal) },
        keyWrap: toKeyWrap(takeover.keyWrap),
      },
    })),
  });

  return {
    async list() {
      const { data } = sharedResponseSchema.safeParse(await http.get(urlOf(SHARED_ROUTES.list)));
      if (!data) throw householdError('unexpected_response');
      const { enabled, households, received, contacts, ended } = data;
      return {
        enabled,
        households: households.map(toHousehold),
        received: received.map((invite) => ({
          ...opened(invite),
          keyWrap: decode(invite.keyWrap),
        })),
        contacts: contacts && opened(contacts),
        ended,
      };
    },
    async events(vaultId, since) {
      const body = await http.get(
        urlOf(SHARED_ROUTES.events, { vault: vaultId }, since === 0 ? {} : { since }),
      );
      const { data } = sharedEventsResponseSchema.safeParse(body);
      if (!data) throw householdError('unexpected_response');
      return data.events.map(opened);
    },
    async keyPair() {
      const { data } = keyPairResponseSchema.safeParse(
        await http.get(urlOf(IDENTITY_ROUTES.keyPair)),
      );
      if (!data) throw householdError('unexpected_response');
      const { keyPair } = data;
      return keyPair && { publicKey: decode(keyPair.publicKey), wrap: decode(keyPair.wrap) };
    },
    async create({ id, keyWrap, keyPair, name, memberName, notes, roster }, authKey) {
      await http.post(urlOf(SHARED_ROUTES.create), {
        authKey: encode(authKey),
        id,
        keyWrap: encode(keyWrap),
        keyPair: encodePair(keyPair),
        name: encode(name),
        memberName: encode(memberName),
        notes: encode(notes),
        roster: encodeRoster(roster),
      } satisfies CreateHouseholdRequest);
    },
    async rewrap(vaultId, { keyVersion, keyWrap, notes, contacts, roster }, authKey) {
      await http.put(urlOf(SHARED_ROUTES.rewrap, { vault: vaultId }), {
        authKey: encode(authKey),
        keyVersion,
        keyWrap: encode(keyWrap),
        notes: { ...encodeVersioned(notes), term: notes.term },
        ...(contacts && { contacts: encodeVersioned(contacts) }),
        ...(roster && { roster: encodeRoster(roster) }),
      } satisfies RewrapSharedRequest);
    },
    async invite(vaultId, { id, keyVersion, lookup, content, secret, role }, authKey) {
      await http.post(urlOf(SHARED_ROUTES.invite, { vault: vaultId }), {
        authKey: encode(authKey),
        id,
        keyVersion,
        lookup: encode(lookup),
        content: encode(content),
        secret: encode(secret),
        role,
      } satisfies CreateSharedInviteRequest);
    },
    async cancelInvite(vaultId, id) {
      await http.delete(urlOf(SHARED_ROUTES.cancelInvite, { vault: vaultId, invite: id }));
    },
    async openInvite(lookup) {
      const body = await http.post(urlOf(SHARED_ROUTES.openInvite), { lookup: encode(lookup) });
      const { data } = openSharedInviteResponseSchema.safeParse(body);
      if (!data) throw householdError('unexpected_response');
      return opened(data);
    },
    async request(inviteId, { lookup, keyPair, content, notes }, authKey) {
      await http.post(urlOf(SHARED_ROUTES.requestToJoin, { invite: inviteId }), {
        authKey: encode(authKey),
        lookup: encode(lookup),
        keyPair: encodePair(keyPair),
        content: encode(content),
        notes: encodeVersioned(notes),
      } satisfies RequestToJoinRequest);
    },
    async approve(
      vaultId,
      inviteId,
      { keyVersion, request, keyWrap, memberName, notes, event, roster, contacts },
      authKey,
    ) {
      await http.post(urlOf(SHARED_ROUTES.approve, { vault: vaultId, invite: inviteId }), {
        authKey: encode(authKey),
        keyVersion,
        request: encode(request),
        keyWrap: encode(keyWrap),
        memberName: encodeVersioned(memberName),
        notes: encodeVersioned(notes),
        event: encodeEvent(event),
        roster: encodeRoster(roster),
        ...(contacts && { contacts: encodeVersioned(contacts) }),
      } satisfies ApproveRequest);
    },
    async inviteDirectly(vaultId, invite, authKey) {
      const { id, accountId, keyVersion, role, content, keyWrap, notes, roster } = invite;
      await http.post(urlOf(SHARED_ROUTES.inviteDirectly, { vault: vaultId }), {
        authKey: encode(authKey),
        ...{ id, accountId, keyVersion, role },
        content: encode(content),
        keyWrap: encode(keyWrap),
        notes: encodeVersioned(notes),
        roster: encodeRoster(roster),
      } satisfies CreateDirectInviteRequest);
    },
    async endDirectInvite(vaultId, id, replaceKey) {
      await http.delete(urlOf(SHARED_ROUTES.endDirectInvite, { vault: vaultId, invite: id }), {
        ...(replaceKey && { replaceKey }),
      } satisfies CancelDirectInviteRequest);
    },
    async acceptInvite(vaultId, id, { keyVersion, keyWrap, memberName, notes, event }, authKey) {
      await http.post(urlOf(SHARED_ROUTES.acceptDirectInvite, { vault: vaultId, invite: id }), {
        authKey: encode(authKey),
        keyVersion,
        keyWrap: encode(keyWrap),
        memberName: encodeVersioned(memberName),
        notes: encodeVersioned(notes),
        event: encodeEvent(event),
      } satisfies AcceptDirectInviteRequest);
    },
    async remove(vaultId, removal, authKey) {
      await http.post(urlOf(SHARED_ROUTES.removeMembers, { vault: vaultId }), {
        authKey: encode(authKey),
        keyVersion: removal.keyVersion,
        nextKeyVersion: removal.nextKeyVersion,
        keyWrap: encode(removal.keyWrap),
        previousKey: encode(removal.previousKey),
        name: encodeVersioned(removal.name),
        memberName: encodeVersioned(removal.memberName),
        notes: encodeVersioned(removal.notes),
        members: removal.members.map(({ accountId, keyWrap, memberName }) => ({
          accountId,
          keyWrap: encode(keyWrap),
          memberName: encodeVersioned(memberName),
        })),
        removed: removal.removed.map(({ accountId, event }) => ({
          accountId,
          event: encodeEvent(event),
        })),
        roster: encodeRoster(removal.roster),
      } satisfies RemoveMembersRequest);
    },
    async leave(vaultId, event) {
      await http.post(urlOf(SHARED_ROUTES.leave, { vault: vaultId }), {
        event: event && encodeKeyed(event),
      } satisfies LeaveRequest);
    },
    async changeRole(vaultId, member, event, authKey) {
      const body = authKey
        ? { role: 'edit' as const, event: encodeKeyed(event), authKey: encode(authKey) }
        : { role: 'view' as const, event: encodeKeyed(event) };
      await http.patch(
        urlOf(SHARED_ROUTES.changeRole, { vault: vaultId, member }),
        body satisfies ChangeRoleRequest,
      );
    },
    async setAgents(vaultId, target, event, authKey) {
      const change = authKey
        ? { allowed: true as const, event: encodeKeyed(event), authKey: encode(authKey) }
        : { allowed: false as const, event: encodeKeyed(event) };
      if ('setting' in target) {
        await http.put(urlOf(SHARED_ROUTES.setVaultAgents, { vault: vaultId }), {
          setting: target.setting,
          ...change,
        } satisfies SetVaultAgentsRequest);
      } else {
        await http.put(
          urlOf(SHARED_ROUTES.setMemberAgents, { vault: vaultId, member: target.member }),
          change satisfies SetMemberAgentsRequest,
        );
      }
    },
    async rename(vaultId, name) {
      await rename(urlOf(SHARED_ROUTES.rename, { vault: vaultId }), name);
    },
    async renameSelf(vaultId, name) {
      await rename(urlOf(SHARED_ROUTES.renameSelf, { vault: vaultId }), name);
    },
    async disband(vaultId, authKey) {
      await http.delete(urlOf(SHARED_ROUTES.disband, { vault: vaultId }), {
        authKey: encode(authKey),
      });
    },
    async askHandover(vaultId, id, accountId) {
      await http.post(urlOf(SHARED_ROUTES.askHandover, { vault: vaultId }), {
        id,
        accountId,
      } satisfies RequestHandoverRequest);
    },
    async cancelHandover(vaultId, id) {
      await http.delete(urlOf(SHARED_ROUTES.cancelHandover, { vault: vaultId }), {
        id,
      } satisfies CancelHandoverRequest);
    },
    async acceptHandover(vaultId, id, authKey) {
      await http.post(urlOf(SHARED_ROUTES.acceptHandover, { vault: vaultId }), {
        ...{ id, authKey: encode(authKey) },
      } satisfies AcceptHandoverRequest);
    },
    async completeHandover(vaultId, handover, authKey) {
      const { id, accountId, keyVersion, term, messages, event } = handover;
      await http.post(urlOf(SHARED_ROUTES.completeHandover, { vault: vaultId }), {
        ...{ id, accountId, keyVersion, term, authKey: encode(authKey) },
        messages: encodeMessages(messages),
        event: encodeEvent(event),
      } satisfies CompleteHandoverRequest);
    },
    async chooseSuccessor(vaultId, { keyVersion, accountId, roster }, authKey) {
      await http.put(urlOf(SHARED_ROUTES.chooseSuccessor, { vault: vaultId }), {
        ...{ keyVersion, accountId, authKey: encode(authKey) },
        roster: encodeRoster(roster),
      } satisfies ChooseSuccessorRequest);
    },
    async requestTakeover(vaultId, id, event, authKey) {
      await http.post(urlOf(SHARED_ROUTES.requestTakeover, { vault: vaultId }), {
        ...{ id, authKey: encode(authKey) },
        event: encodeKeyed(event),
      } satisfies RequestTakeoverRequest);
    },
    async completeTakeover(vaultId, { id, keyVersion, term, messages, event }, authKey) {
      await http.post(urlOf(SHARED_ROUTES.completeTakeover, { vault: vaultId }), {
        ...{ id, keyVersion, term, authKey: encode(authKey) },
        messages: encodeMessages(messages),
        event: encodeEvent(event),
      } satisfies CompleteTakeoverRequest);
    },
  };
}
