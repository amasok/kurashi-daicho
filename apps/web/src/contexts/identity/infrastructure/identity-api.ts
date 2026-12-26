import {
  accountResponseSchema,
  type AddPasskeyRequest,
  challengeResponseSchema,
  deviceStatusResponseSchema,
  type EndOtherSessionsRequest,
  type LogInWithPasskeyRequest,
  type NewDevice as NewDeviceBody,
  passkeyKeyWrapsResponseSchema,
  passkeyLoginChallengeResponseSchema,
  passkeyRegistrationChallengeResponseSchema,
  passkeysResponseSchema,
  recoveryKeyWrapResponseSchema,
  type RegisterRequest,
  type RemoveDeviceRequest,
  type RemovePasskeyRequest,
  type ReplaceRecoveryKeyRequest,
  requestEmailCodeResponseSchema,
  securityResponseSchema,
  sessionResponseSchema,
} from '@torisetsu/contract/identity';
import type { VaultKeyWrap } from '../../vault/index.ts';
import {
  ApiError,
  type DeviceProof,
  type IdentityApi,
  type NewDevice,
  type Session,
} from '../application/ports.ts';
import { fromBase64Url, toBase64Url } from './base64-url.ts';
import type { Http } from './http.ts';

const ROOT = '/api/identity';
const PASSKEYS = `${ROOT}/passkeys`;

export function identityApi(
  http: Http,
  {
    vaultKeyWraps,
    deviceLabel,
  }: {
    vaultKeyWraps: () => Promise<VaultKeyWrap[]>;
    deviceLabel: NewDeviceBody['label'];
  },
): IdentityApi {
  const deviceBody = (device: NewDevice | null): NewDeviceBody | null =>
    device && { id: device.id, publicKey: toBase64Url(device.publicKey), label: deviceLabel };

  return {
    async session() {
      try {
        return toSession(await http.get(`${ROOT}/session`));
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unauthenticated') return null;
        throw error;
      }
    },
    async requestEmailCode(email) {
      const body = await http.post(`${ROOT}/email-codes`, { email });
      return requestEmailCodeResponseSchema.parse(body).requestId;
    },
    verifyEmailCode: async (requestId, code) =>
      toSession(await http.post(`${ROOT}/email-codes/verify`, { requestId, code })),
    async register({ registrationId, email, accountId, authKey, recoveryKeyWrap, vault, device }) {
      const request: RegisterRequest = {
        registrationId,
        email,
        accountId,
        authKey: toBase64Url(authKey),
        recoveryKeyWrap: toBase64Url(recoveryKeyWrap),
        vault: { id: vault.id, keyWrap: toBase64Url(vault.wrap) },
        device: deviceBody(device),
      };
      return toSession(await http.post('/api/registration', request));
    },
    async recoveryKeyWrap() {
      const body = await http.get(`${ROOT}/recovery-key`);
      const { version, wrap } = recoveryKeyWrapResponseSchema.parse(body);
      return { version, wrap: fromBase64Url(wrap) };
    },
    vaultKeyWraps,
    unlockChallenge: async () => toChallenge(await http.post(`${ROOT}/unlock/challenges`)),
    unlockWithDevice: async (proof) =>
      toSession(await http.post(`${ROOT}/unlock/device`, proofBody(proof))),
    unlockWithAuthKey: async (authKey, device) =>
      toSession(
        await http.post(`${ROOT}/unlock/auth-key`, {
          authKey: toBase64Url(authKey),
          device: deviceBody(device),
        }),
      ),
    passkeys: async () => passkeysResponseSchema.parse(await http.get(PASSKEYS)),
    async passkeyKeyWraps() {
      const body = passkeyKeyWrapsResponseSchema.parse(await http.get(`${PASSKEYS}/key-wraps`));
      const passkeys = body.passkeys.map(({ id, keyWrap }) => ({
        id,
        keyWrap: fromBase64Url(keyWrap),
      }));
      return { rpId: body.rpId, passkeys };
    },
    async passkeyRegistrationChallenge() {
      const body = await http.post(`${PASSKEYS}/challenges`);
      const { challenge, ...rest } = passkeyRegistrationChallengeResponseSchema.parse(body);
      return { ...rest, challenge: fromBase64Url(challenge) };
    },
    async addPasskey(authKey, challenge, { attestation, place, keyWrap }) {
      const { id, clientDataJSON, attestationObject } = attestation;
      const request: AddPasskeyRequest = {
        authKey: toBase64Url(authKey),
        challenge: toBase64Url(challenge),
        passkey: { id, clientDataJSON, attestationObject },
        label: place === 'external' ? place : deviceLabel,
        keyWrap: keyWrap && toBase64Url(keyWrap),
      };
      await http.post(PASSKEYS, request);
    },
    async removePasskey(authKey, id) {
      const request: RemovePasskeyRequest = { authKey: toBase64Url(authKey), passkeyId: id };
      await http.post(`${PASSKEYS}/remove`, request);
    },
    async replaceRecoveryKey(authKey, version, wrap) {
      const request: ReplaceRecoveryKeyRequest = {
        authKey: toBase64Url(authKey),
        version,
        wrap: toBase64Url(wrap),
      };
      await http.post(`${ROOT}/recovery-key`, request);
    },
    async removeDevice(authKey, id) {
      const request: RemoveDeviceRequest = { authKey: toBase64Url(authKey), deviceId: id };
      await http.post(`${ROOT}/devices/remove`, request);
    },
    async endOtherSessions(authKey) {
      const request: EndOtherSessionsRequest = { authKey: toBase64Url(authKey) };
      await http.post(`${ROOT}/sessions/end-others`, request);
    },
    security: async () => securityResponseSchema.parse(await http.get(`${ROOT}/security`)),
    async passkeyLoginChallenge() {
      const body = await http.post(`${PASSKEYS}/login/challenges`);
      const { challenge, rpId } = passkeyLoginChallengeResponseSchema.parse(body);
      return { rpId, challenge: fromBase64Url(challenge) };
    },
    async logInWithPasskey(challenge, assertion) {
      const { id, clientDataJSON, authenticatorData, signature, userHandle } = assertion;
      const request: LogInWithPasskeyRequest = {
        challenge: toBase64Url(challenge),
        passkey: { id, clientDataJSON, authenticatorData, signature, userHandle },
      };
      return toSession(await http.post(`${PASSKEYS}/login`, request));
    },
    deviceStatusChallenge: async () =>
      toChallenge(await http.post(`${ROOT}/device-status/challenges`)),
    async deviceStatus(accountId, proof) {
      const body = await http.post(`${ROOT}/device-status`, { accountId, ...proofBody(proof) });
      return deviceStatusResponseSchema.parse(body).status;
    },
    async logOut() {
      await http.post(`${ROOT}/logout`);
    },
    email: async () => accountResponseSchema.parse(await http.get(`${ROOT}/account`)).email,
  };
}

function proofBody({ deviceId, challenge, signature }: DeviceProof) {
  return {
    deviceId,
    challenge: toBase64Url(challenge),
    signature: toBase64Url(signature),
  };
}

function toChallenge(body: unknown) {
  return fromBase64Url(challengeResponseSchema.parse(body).challenge);
}

function toSession(body: unknown): Session {
  return sessionResponseSchema.parse(body);
}
