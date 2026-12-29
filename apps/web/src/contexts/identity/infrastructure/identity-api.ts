import {
  accountResponseSchema,
  accountStandingSchema,
  type AddPasskeyRequest,
  type ChangeEmailRequest,
  challengeResponseSchema,
  type ConfirmResetRequest,
  type DeviceStatusRequest,
  deviceStatusResponseSchema,
  type EndOtherSessionsRequest,
  type LogInWithPasskeyRequest,
  type NewDevice as NewDeviceBody,
  openableAccountsResponseSchema,
  passkeyKeyWrapsResponseSchema,
  passkeyLoginChallengeResponseSchema,
  passkeyRegistrationChallengeResponseSchema,
  passkeysResponseSchema,
  peopleResponseSchema,
  recoveryKeyWrapResponseSchema,
  type RegisterRequest,
  type RemoveDeviceRequest,
  type RemovePasskeyRequest,
  type ReplaceRecoveryKeyRequest,
  requestEmailCodeResponseSchema,
  resetResponseSchema,
  type RestoreAccountRequest,
  restoreStatusResponseSchema,
  securityResponseSchema,
  type SelectAccountRequest,
  sessionResponseSchema,
  type UnlockWithAuthKeyRequest,
  waitingCountResponseSchema,
  waitlistResponseSchema,
  type WithdrawRequest,
} from '@torisetsu/contract/identity';
import type { VaultKeyWrap } from '../../vault/index.ts';
import {
  ApiError,
  type DeviceProof,
  type IdentityApi,
  type NewAccountRequest,
  type NewDevice,
  type Session,
} from '../application/ports.ts';
import { fromBase64Url, toBase64Url } from './base64-url.ts';
import type { Http } from './http.ts';

const ROOT = '/api/identity';
const PASSKEYS = `${ROOT}/passkeys`;
const PEOPLE = `${ROOT}/people`;
const WAITLIST = `${ROOT}/waitlist`;
const WAITING = `${PEOPLE}/waitlist`;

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
  const newAccountBody = (account: NewAccountRequest): ConfirmResetRequest => ({
    registrationId: account.registrationId,
    accountId: account.accountId,
    authKey: toBase64Url(account.authKey),
    recoveryKeyWrap: toBase64Url(account.recoveryKeyWrap),
    vault: { id: account.vault.id, keyWrap: toBase64Url(account.vault.wrap) },
    device: deviceBody(account.device),
  });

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
    async register({ email, ...account }) {
      const request: RegisterRequest = { ...newAccountBody(account), email };
      return toSession(await http.post('/api/registration', request));
    },
    confirmReset: async (account) =>
      toSession(await http.post('/api/registration/reset', newAccountBody(account))),
    resetStatus: async () => resetResponseSchema.parse(await http.get(`${ROOT}/reset`)),
    async requestReset() {
      await http.post(`${ROOT}/reset`);
    },
    openableAccounts: async () =>
      openableAccountsResponseSchema.parse(await http.get(`${ROOT}/accounts`)).accounts,
    async selectAccount(accountId) {
      const request: SelectAccountRequest = { accountId };
      return toSession(await http.post(`${ROOT}/accounts/select`, request));
    },
    standing: async () => accountStandingSchema.parse(await http.get(`${ROOT}/standing`)),
    async recoveryKeyWrap() {
      const body = await http.get(`${ROOT}/recovery-key`);
      const { version, wrap } = recoveryKeyWrapResponseSchema.parse(body);
      return { version, wrap: fromBase64Url(wrap) };
    },
    vaultKeyWraps,
    unlockChallenge: async () => toChallenge(await http.post(`${ROOT}/unlock/challenges`)),
    unlockWithDevice: async (proof) =>
      toSession(await http.post(`${ROOT}/unlock/device`, proofBody(proof))),
    async unlockWithAuthKey(authKey, device, cancelWithdrawal) {
      const request: UnlockWithAuthKeyRequest = {
        authKey: toBase64Url(authKey),
        device: deviceBody(device),
        // 1 つ前のサーバーは、知らない項目を断る。要るときだけ付ける
        ...(cancelWithdrawal && { cancelWithdrawal }),
      };
      return toSession(await http.post(`${ROOT}/unlock/auth-key`, request));
    },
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
    async requestEmailChangeCode(email) {
      const body = await http.post(`${ROOT}/email-change/codes`, { email });
      return requestEmailCodeResponseSchema.parse(body).requestId;
    },
    async checkEmailChangeCode(requestId, code) {
      await http.post(`${ROOT}/email-change/codes/verify`, { requestId, code });
    },
    async changeEmail(authKey, { requestId, code, email }) {
      const request: ChangeEmailRequest = {
        authKey: toBase64Url(authKey),
        requestId,
        code,
        email,
      };
      await http.post(`${ROOT}/email-change`, request);
    },
    async withdraw(authKey) {
      const request: WithdrawRequest = { authKey: toBase64Url(authKey) };
      await http.post(`${ROOT}/withdraw`, request);
    },
    restoreNeedsEmailCode: async () =>
      restoreStatusResponseSchema.parse(await http.get(`${ROOT}/restore`)).emailCodeRequired,
    async restoreAccount(authKey) {
      const request: RestoreAccountRequest = { authKey: toBase64Url(authKey) };
      await http.post(`${ROOT}/restore`, request);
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
      const request: DeviceStatusRequest = { accountId, ...proofBody(proof), withStanding: true };
      const body = await http.post(`${ROOT}/device-status`, request);
      const { status, standing = null } = deviceStatusResponseSchema.parse(body);
      return { status, standing };
    },
    async logOut() {
      await http.post(`${ROOT}/logout`);
    },
    email: async () => accountResponseSchema.parse(await http.get(`${ROOT}/account`)).email,
    async account() {
      const body = await http.get(`${ROOT}/account?with=operator`);
      // 1 つ前のサーバーは、運営者かどうかを答えない
      const { email, operator = false } = accountResponseSchema.parse(body);
      return { email, isOperator: operator };
    },
    async waitlistOpen() {
      try {
        await http.get(WAITLIST);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'closed') return false;
        throw error;
      }
    },
    async joinWaitlist(email) {
      await http.post(WAITLIST, { email });
    },
    people: () => asOperator(async () => peopleResponseSchema.parse(await http.get(PEOPLE))),
    addPerson: (authKey, email) =>
      asOperator(async () => {
        await http.post(PEOPLE, { authKey: toBase64Url(authKey), email });
      }),
    removePerson: (id) =>
      asOperator(async () => {
        await http.post(`${PEOPLE}/remove`, { id });
      }),
    waitingPeople: () =>
      asOperator(async () => waitlistResponseSchema.parse(await http.get(WAITING))),
    waitingCount: () =>
      asOperator(
        async () => waitingCountResponseSchema.parse(await http.get(`${WAITING}/count`)).count,
      ),
    approveWaiting: (authKey, id) =>
      asOperator(async () => {
        await http.post(`${WAITING}/approve`, { authKey: toBase64Url(authKey), id });
      }),
    dismissWaiting: (id) =>
      asOperator(async () => {
        await http.post(`${WAITING}/dismiss`, { id });
      }),
  };
}

/** 運営者でなくなると 404 になる。ログインの機能が切になったとは受け取らない */
async function asOperator<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    throw error instanceof ApiError && error.code === 'closed' ? new ApiError('forbidden') : error;
  }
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
