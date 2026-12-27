import {
  type ApproveRequest,
  type CreateHouseholdRequest,
  type CreateInviteRequest,
  type HouseholdResponse,
  householdResponseSchema,
  keyPairResponseSchema,
  openInviteResponseSchema,
  type RequestToJoinRequest,
  type RewrapRequest,
} from '@torisetsu/contract/household';
import type { ErrorResponse } from '@torisetsu/contract/system';
import type { Bytes } from '@torisetsu/crypto';
import {
  type HouseholdApi,
  HouseholdError,
  type HouseholdErrorCode,
  type StoredHousehold,
  type StoredKeyPair,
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
  key_pair_changed: 'key-pair-changed',
  invite_taken: 'invite-taken',
  invite_limit_reached: 'too-many-invites',
  household_full: 'household-full',
  household_changed: 'household-changed',
  vault_key_changed: 'vault-key-changed',
  proof_rejected: 'rejected',
  invalid_request: 'rejected',
};

/** 失敗の理由を、HouseholdError にする */
export const householdError = (failure: keyof typeof CODES): HouseholdError =>
  new HouseholdError(CODES[failure] ?? 'trouble');

interface Http {
  readonly get: (path: string) => Promise<unknown>;
  readonly post: (path: string, body: object) => Promise<unknown>;
  readonly put: (path: string, body: object) => Promise<unknown>;
  readonly delete: (path: string) => Promise<unknown>;
}

interface Encoding {
  readonly encode: (bytes: Bytes) => string;
  readonly decode: (text: string) => Bytes;
}

const HOUSEHOLD = '/api/household';
const INVITES = `${HOUSEHOLD}/invites`;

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
  const opened = <T extends { readonly content: string }>(sealed: T) => ({
    ...sealed,
    content: decode(sealed.content),
  });
  const toHousehold = (found: NonNullable<HouseholdResponse['household']>): StoredHousehold => ({
    ...found,
    name: opened(found.name),
    notes: opened(found.notes),
    keyWrap: { ...found.keyWrap, wrap: decode(found.keyWrap.wrap) },
    members: found.members.map((member) => ({ ...member, name: opened(member.name) })),
    invites: found.invites.map((invite) => ({
      ...invite,
      secret: decode(invite.secret),
      request: invite.request && opened(invite.request),
    })),
    events: found.events.map(opened),
  });

  return {
    async get(since) {
      const query = since === 0 ? '' : `?since=${String(since)}`;
      const { data } = householdResponseSchema.safeParse(await http.get(`${HOUSEHOLD}${query}`));
      if (!data) throw householdError('unexpected_response');
      return { enabled: data.enabled, household: data.household && toHousehold(data.household) };
    },
    async keyPair() {
      const { data } = keyPairResponseSchema.safeParse(await http.get('/api/identity/key-pair'));
      if (!data) throw householdError('unexpected_response');
      const { keyPair } = data;
      return keyPair && { publicKey: decode(keyPair.publicKey), wrap: decode(keyPair.wrap) };
    },
    async create({ id, keyWrap, keyPair, name, memberName, notes }, authKey) {
      await http.post(HOUSEHOLD, {
        authKey: encode(authKey),
        id,
        keyWrap: encode(keyWrap),
        keyPair: encodePair(keyPair),
        name: encode(name),
        memberName: encode(memberName),
        notes: encode(notes),
      } satisfies CreateHouseholdRequest);
    },
    async rewrap(keyVersion, keyWrap, authKey) {
      await http.put(`${HOUSEHOLD}/wrap`, {
        authKey: encode(authKey),
        keyVersion,
        keyWrap: encode(keyWrap),
      } satisfies RewrapRequest);
    },
    async invite({ id, keyVersion, lookup, content, secret }, authKey) {
      await http.post(INVITES, {
        authKey: encode(authKey),
        id,
        keyVersion,
        lookup: encode(lookup),
        content: encode(content),
        secret: encode(secret),
      } satisfies CreateInviteRequest);
    },
    async cancelInvite(id) {
      await http.delete(`${INVITES}/${id}`);
    },
    async openInvite(lookup) {
      const body = await http.post(`${INVITES}/open`, { lookup: encode(lookup) });
      const { data } = openInviteResponseSchema.safeParse(body);
      if (!data) throw householdError('unexpected_response');
      return opened(data);
    },
    async request(inviteId, { lookup, keyPair, content, notes }, authKey) {
      await http.post(`${INVITES}/${inviteId}/request`, {
        authKey: encode(authKey),
        lookup: encode(lookup),
        keyPair: encodePair(keyPair),
        content: encode(content),
        notes: encodeVersioned(notes),
      } satisfies RequestToJoinRequest);
    },
    async approve(inviteId, { keyVersion, request, keyWrap, memberName, notes, event }, authKey) {
      await http.post(`${INVITES}/${inviteId}/approve`, {
        authKey: encode(authKey),
        keyVersion,
        request: encode(request),
        keyWrap: encode(keyWrap),
        memberName: encodeVersioned(memberName),
        notes: encodeVersioned(notes),
        event: { id: event.id, content: encode(event.content) },
      } satisfies ApproveRequest);
    },
  };
}
