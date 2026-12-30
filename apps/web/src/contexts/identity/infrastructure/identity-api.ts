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
import { IDENTITY_ROUTES, REGISTRATION_ROUTES, urlOf } from '@torisetsu/contract/routes';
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
        return toSession(await http.get(urlOf(IDENTITY_ROUTES.session)));
      } catch (error) {
        if (error instanceof ApiError && error.code === 'unauthenticated') return null;
        throw error;
      }
    },
    async requestEmailCode(email) {
      const body = await http.post(urlOf(IDENTITY_ROUTES.requestEmailCode), { email });
      return readBody(requestEmailCodeResponseSchema, body).requestId;
    },
    verifyEmailCode: async (requestId, code) =>
      toSession(await http.post(urlOf(IDENTITY_ROUTES.verifyEmailCode), { requestId, code })),
    async register({ email, ...account }) {
      const request: RegisterRequest = { ...newAccountBody(account), email };
      return toSession(await http.post(urlOf(REGISTRATION_ROUTES.register), request));
    },
    confirmReset: async (account) =>
      toSession(await http.post(urlOf(REGISTRATION_ROUTES.confirmReset), newAccountBody(account))),
    resetStatus: async () =>
      readBody(resetResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.resetStatus))),
    async requestReset() {
      await http.post(urlOf(IDENTITY_ROUTES.requestReset));
    },
    openableAccounts: async () =>
      readBody(openableAccountsResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.accounts)))
        .accounts,
    async selectAccount(accountId) {
      const request: SelectAccountRequest = { accountId };
      return toSession(await http.post(urlOf(IDENTITY_ROUTES.selectAccount), request));
    },
    standing: async () =>
      readBody(accountStandingSchema, await http.get(urlOf(IDENTITY_ROUTES.standing))),
    async recoveryKeyWrap() {
      const body = await http.get(urlOf(IDENTITY_ROUTES.recoveryKey));
      const { version, wrap } = readBody(recoveryKeyWrapResponseSchema, body);
      return { version, wrap: fromBase64Url(wrap) };
    },
    vaultKeyWraps,
    unlockChallenge: async () =>
      toChallenge(await http.post(urlOf(IDENTITY_ROUTES.unlockChallenge))),
    unlockWithDevice: async (proof) =>
      toSession(await http.post(urlOf(IDENTITY_ROUTES.unlockWithDevice), proofBody(proof))),
    async unlockWithAuthKey(authKey, device, cancelWithdrawal) {
      const request: UnlockWithAuthKeyRequest = {
        authKey: toBase64Url(authKey),
        device: deviceBody(device),
        // 1 つ前のサーバーは、知らない項目を断る。要るときだけ付ける
        ...(cancelWithdrawal && { cancelWithdrawal }),
      };
      return toSession(await http.post(urlOf(IDENTITY_ROUTES.unlockWithAuthKey), request));
    },
    passkeys: async () =>
      readBody(passkeysResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.passkeys))),
    async passkeyKeyWraps() {
      const body = readBody(
        passkeyKeyWrapsResponseSchema,
        await http.get(urlOf(IDENTITY_ROUTES.passkeyKeyWraps)),
      );
      const passkeys = body.passkeys.map(({ id, keyWrap }) => ({
        id,
        keyWrap: fromBase64Url(keyWrap),
      }));
      return { rpId: body.rpId, passkeys };
    },
    async passkeyRegistrationChallenge() {
      const body = await http.post(urlOf(IDENTITY_ROUTES.passkeyChallenge));
      const { challenge, ...rest } = readBody(passkeyRegistrationChallengeResponseSchema, body);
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
      await http.post(urlOf(IDENTITY_ROUTES.addPasskey), request);
    },
    async removePasskey(authKey, id) {
      const request: RemovePasskeyRequest = { authKey: toBase64Url(authKey), passkeyId: id };
      await http.post(urlOf(IDENTITY_ROUTES.removePasskey), request);
    },
    async replaceRecoveryKey(authKey, version, wrap) {
      const request: ReplaceRecoveryKeyRequest = {
        authKey: toBase64Url(authKey),
        version,
        wrap: toBase64Url(wrap),
      };
      await http.post(urlOf(IDENTITY_ROUTES.replaceRecoveryKey), request);
    },
    async removeDevice(authKey, id) {
      const request: RemoveDeviceRequest = { authKey: toBase64Url(authKey), deviceId: id };
      await http.post(urlOf(IDENTITY_ROUTES.removeDevice), request);
    },
    async endOtherSessions(authKey) {
      const request: EndOtherSessionsRequest = { authKey: toBase64Url(authKey) };
      await http.post(urlOf(IDENTITY_ROUTES.endOtherSessions), request);
    },
    async requestEmailChangeCode(email) {
      const body = await http.post(urlOf(IDENTITY_ROUTES.requestEmailChangeCode), { email });
      return readBody(requestEmailCodeResponseSchema, body).requestId;
    },
    async checkEmailChangeCode(requestId, code) {
      await http.post(urlOf(IDENTITY_ROUTES.verifyEmailChangeCode), { requestId, code });
    },
    async changeEmail(authKey, { requestId, code, email }) {
      const request: ChangeEmailRequest = {
        authKey: toBase64Url(authKey),
        requestId,
        code,
        email,
      };
      await http.post(urlOf(IDENTITY_ROUTES.changeEmail), request);
    },
    async withdraw(authKey) {
      const request: WithdrawRequest = { authKey: toBase64Url(authKey) };
      await http.post(urlOf(IDENTITY_ROUTES.withdraw), request);
    },
    restoreNeedsEmailCode: async () =>
      readBody(restoreStatusResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.restoreStatus)))
        .emailCodeRequired,
    async restoreAccount(authKey) {
      const request: RestoreAccountRequest = { authKey: toBase64Url(authKey) };
      await http.post(urlOf(IDENTITY_ROUTES.restoreAccount), request);
    },
    security: async () =>
      readBody(securityResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.security))),
    async passkeyLoginChallenge() {
      const body = await http.post(urlOf(IDENTITY_ROUTES.passkeyLoginChallenge));
      const { challenge, rpId } = readBody(passkeyLoginChallengeResponseSchema, body);
      return { rpId, challenge: fromBase64Url(challenge) };
    },
    async logInWithPasskey(challenge, assertion) {
      const { id, clientDataJSON, authenticatorData, signature, userHandle } = assertion;
      const request: LogInWithPasskeyRequest = {
        challenge: toBase64Url(challenge),
        passkey: { id, clientDataJSON, authenticatorData, signature, userHandle },
      };
      return toSession(await http.post(urlOf(IDENTITY_ROUTES.logInWithPasskey), request));
    },
    deviceStatusChallenge: async () =>
      toChallenge(await http.post(urlOf(IDENTITY_ROUTES.deviceStatusChallenge))),
    async deviceStatus(accountId, proof) {
      const request: DeviceStatusRequest = { accountId, ...proofBody(proof), withStanding: true };
      const body = await http.post(urlOf(IDENTITY_ROUTES.deviceStatus), request);
      const { status, standing = null } = readBody(deviceStatusResponseSchema, body);
      return { status, standing };
    },
    async logOut() {
      await http.post(urlOf(IDENTITY_ROUTES.logOut));
    },
    email: async () =>
      readBody(accountResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.account))).email,
    async account() {
      const body = await http.get(urlOf(IDENTITY_ROUTES.account, {}, { with: 'operator' }));
      // 1 つ前のサーバーは、運営者かどうかを答えない
      const { email, operator = false } = readBody(accountResponseSchema, body);
      return { email, isOperator: operator };
    },
    async waitlistOpen() {
      try {
        await http.get(urlOf(IDENTITY_ROUTES.waitlistOpen));
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'closed') return false;
        throw error;
      }
    },
    async joinWaitlist(email) {
      await http.post(urlOf(IDENTITY_ROUTES.joinWaitlist), { email });
    },
    people: () =>
      asOperator(async () =>
        readBody(peopleResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.people))),
      ),
    addPerson: (authKey, email) =>
      asOperator(async () => {
        await http.post(urlOf(IDENTITY_ROUTES.addPerson), { authKey: toBase64Url(authKey), email });
      }),
    removePerson: (id) =>
      asOperator(async () => {
        await http.post(urlOf(IDENTITY_ROUTES.removePerson), { id });
      }),
    waitingPeople: () =>
      asOperator(async () =>
        readBody(waitlistResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.waitingPeople))),
      ),
    waitingCount: () =>
      asOperator(
        async () =>
          readBody(waitingCountResponseSchema, await http.get(urlOf(IDENTITY_ROUTES.waitingCount)))
            .count,
      ),
    approveWaiting: (authKey, id) =>
      asOperator(async () => {
        await http.post(urlOf(IDENTITY_ROUTES.approveWaiting), {
          authKey: toBase64Url(authKey),
          id,
        });
      }),
    dismissWaiting: (id) =>
      asOperator(async () => {
        await http.post(urlOf(IDENTITY_ROUTES.dismissWaiting), { id });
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

/** 形の違う応答も、決まった失敗にする。中身は例外に入れない */
function readBody<T extends object>(
  schema: { readonly safeParse: (body: unknown) => { readonly data?: T } },
  body: unknown,
): T {
  const { data } = schema.safeParse(body);
  if (!data) throw new ApiError('trouble');
  return data;
}

function proofBody({ deviceId, challenge, signature }: DeviceProof) {
  return {
    deviceId,
    challenge: toBase64Url(challenge),
    signature: toBase64Url(signature),
  };
}

function toChallenge(body: unknown) {
  return fromBase64Url(readBody(challengeResponseSchema, body).challenge);
}

function toSession(body: unknown): Session {
  return readBody(sessionResponseSchema, body);
}
