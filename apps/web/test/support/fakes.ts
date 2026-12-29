// 画面の application のテストの道具。サーバー・端末の保存場所・ほかのタブの代わり。
import {
  type AuthKey,
  type Bytes,
  hashAuthKey,
  type PrfOutput,
  toPrfOutput,
  verifyDeviceProof,
} from '@torisetsu/crypto';
import {
  type AccountStanding,
  ApiError,
  type ApiErrorCode,
  type Authenticator,
  type Detached,
  type DeviceProof,
  type DeviceStore,
  type IdentityApi,
  type IdentityPorts,
  type NewAccountRequest,
  type NewDevice,
  type NewPasskey,
  type OpenableAccount,
  type OpenSession,
  PasskeyError,
  type PasskeyErrorCode,
  type RegistrationRequest,
  type LeftKeys,
  type RememberedDevice,
  type ResetStatus,
  type Session,
  StorageError,
  type StorageErrorCode,
  type TabMessage,
} from '../../src/contexts/identity/application/ports.ts';
import { createIdentity } from '../../src/contexts/identity/application/identity.ts';
import {
  type HouseholdKeys,
  mergeKeys,
  openableVaults,
  withoutEnded,
  type VaultKeyWrap,
} from '../../src/contexts/vault/index.ts';

export const CODE = '123456';
export const RP_ID = 'torisetsu.example';

interface Account {
  registrationId: string;
  authKeyHash: string;
  recoveryKeyWrap: Bytes;
  recoveryKeyVersion: number;
  vault: VaultKeyWrap;
}

type Method = keyof IdentityApi;

const toAccount = (request: NewAccountRequest, authKeyHash: string) => ({
  id: request.accountId,
  registrationId: request.registrationId,
  authKeyHash,
  recoveryKeyWrap: request.recoveryKeyWrap,
  recoveryKeyVersion: 1,
  vault: request.vault,
});

/** 本物と同じ決まりで答えるサーバー。1 つの Cookie を持つブラウザから使う */
export class FakeServer {
  readonly accounts = new Map<string, Account & { id: string }>();
  /** 切り離したアカウント。鍵は accounts と同じ形で持つ */
  readonly detached = new Map<
    string,
    Account & { id: string; email: string; detached: Detached; detachedAt: number }
  >();
  /** いまのアカウントの、作り直しの申し込みの様子。鍵を開くと取り消す */
  reset: ResetStatus = { phase: 'available' };
  readonly devices = new Map<string, NewDevice & { accountId: string; removed: boolean }>();
  readonly passkeys = new Map<string, NewPasskey & { accountId: string }>();
  readonly calls: Method[] = [];
  readonly registrations: RegistrationRequest[] = [];
  readonly resets: NewAccountRequest[] = [];
  readonly authKeys: Bytes[] = [];
  session: Session | null = null;
  /** アドレスの変更の、コードを申し込んだ相手 */
  readonly emailChanges = new Map<string, string>();
  /** いまのセッションを始めたパスキー */
  startedBy: string | null = null;
  /** いまのセッションにメールのコードで入った順番。パスキーで入ったら null */
  emailVerifiedAt: number | null = null;
  #clock = 0;
  offline = false;
  /** 「使える人」を足せる */
  isOperator = false;
  /** 画面から足した人の、ID とアドレス */
  readonly added = new Map<string, string>();
  /** 待っている人の、ID とアドレス */
  readonly waiting = new Map<string, string>();
  waitlistOpen = true;
  /** 許可から外れているが、アカウントは残っている人のアドレス */
  readonly unlisted = new Set<string>();
  /** おかしなサーバー。保管庫の鍵の包みを、1 つも返さない */
  withoutVaults = false;
  #verified = '';
  #emails = new Map<string, string>();
  #challenges: Bytes[] = [];
  #passkeyChallenges: { purpose: 'registration' | 'login'; value: Bytes }[] = [];
  readonly #faults: { method: Method; when: 'before' | 'after'; code: ApiErrorCode }[] = [];
  readonly #gates = new Map<Method, Promise<void>>();

  /** 次の 1 回を、届く前に失敗させる */
  fail(method: Method, code: ApiErrorCode = 'unreachable') {
    this.#faults.push({ method, when: 'before', code });
  }

  /** 次の 1 回は、サーバーでは済み、応答だけが届かない */
  lose(method: Method, code: ApiErrorCode = 'unreachable') {
    this.#faults.push({ method, when: 'after', code });
  }

  /** 次の 1 回を、返した関数を呼ぶまで待たせる */
  hold(method: Method): () => void {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    this.#gates.set(method, promise);
    return () => {
      resolve(undefined);
    };
  }

  get api(): IdentityApi {
    const handlers: IdentityApi = {
      session: () => Promise.resolve(this.session),
      requestEmailCode: (email) => {
        const id = crypto.randomUUID();
        this.#emails.set(id, email);
        return Promise.resolve(id);
      },
      verifyEmailCode: (id, code) => {
        const email = this.#emails.get(id);
        if (email === undefined || code !== CODE) throw new ApiError('code-rejected');
        this.#emails.delete(id);
        this.startedBy = null;
        this.emailVerifiedAt = ++this.#clock;
        this.#verified = email;
        const account =
          this.accounts.get(email) ??
          [...this.detached.values()].find((left) => left.email === email);
        return this.#start(
          account
            ? { state: 'key-pending', sessionId: crypto.randomUUID(), accountId: account.id }
            : { state: 'registration' },
        );
      },
      register: async (request) => {
        this.registrations.push(structuredClone(request));
        this.authKeys.push(request.authKey);
        if (this.session?.state !== 'registration') throw new ApiError('unauthenticated');
        if (request.email !== this.#verified) throw new ApiError('forbidden');
        const authKeyHash = String(await hashAuthKey(request.authKey));
        const found = this.accounts.get(request.email);
        const same =
          found?.id === request.accountId &&
          found.registrationId === request.registrationId &&
          found.authKeyHash === authKeyHash;
        if (found && !same) throw new ApiError('already-registered');
        this.accounts.set(request.email, toAccount(request, authKeyHash));
        return this.#open(request.accountId, request.device);
      },
      confirmReset: async (request) => {
        this.resets.push(structuredClone(request));
        this.authKeys.push(request.authKey);
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('unauthenticated');
        const authKeyHash = String(await hashAuthKey(request.authKey));
        const email = this.#emailOf(session.accountId);
        const found = this.accounts.get(email);
        if (found?.registrationId === request.registrationId) {
          return this.#open(request.accountId, request.device);
        }
        if (found?.id !== session.accountId) throw new ApiError('already-registered');
        if (this.reset.phase !== 'confirmable') throw new ApiError('reset-refused');
        this.detached.set(found.id, {
          ...found,
          email,
          detached: { reason: 'reset', deletedAt: 1 },
          detachedAt: ++this.#clock,
        });
        this.accounts.set(email, toAccount(request, authKeyHash));
        this.reset = { phase: 'available' };
        return this.#open(request.accountId, request.device);
      },
      resetStatus: () => {
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('forbidden');
        if (this.detached.has(session.accountId)) {
          return Promise.resolve({ phase: 'not-applicable' });
        }
        return Promise.resolve(this.startedBy ? { phase: 'email-code-required' } : this.reset);
      },
      requestReset: () => {
        if (this.session?.state !== 'key-pending') throw new ApiError('forbidden');
        if (this.reset.phase !== 'available') throw new ApiError('reset-refused');
        this.reset = { phase: 'waiting', confirmableAt: 7, expiresAt: 14 };
        return Promise.resolve();
      },
      openableAccounts: () => {
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('forbidden');
        return Promise.resolve(this.#openable(session.accountId));
      },
      selectAccount: (accountId) => {
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('forbidden');
        if (!this.#openable(session.accountId).some((account) => account.accountId === accountId)) {
          throw new ApiError('forbidden');
        }
        return this.#start({ ...session, accountId });
      },
      standing: () => Promise.resolve(this.#standing(this.#account().id)),
      restoreNeedsEmailCode: () => Promise.resolve(this.#restoreNeedsEmailCode()),
      restoreAccount: async (authKey) => {
        const { accountId } = await this.#proven(authKey);
        if (this.#restoreNeedsEmailCode()) throw new ApiError('proof-rejected');
        const found = this.detached.get(accountId);
        if (found?.detached.reason !== 'reset') throw new ApiError('proof-rejected');
        const { email } = found;
        const current = this.accounts.get(email);
        if (current) {
          const detached = { reason: 'restore' as const, deletedAt: 1 };
          this.detached.set(current.id, { ...current, email, detached, detachedAt: ++this.#clock });
        }
        this.detached.delete(accountId);
        this.accounts.set(email, found);
      },
      recoveryKeyWrap: () => {
        const { recoveryKeyVersion: version, recoveryKeyWrap: wrap } = this.#account();
        return Promise.resolve({ version, wrap });
      },
      vaultKeyWraps: () => Promise.resolve(this.withoutVaults ? [] : [this.#account().vault]),
      unlockChallenge: () => this.#challenge(),
      unlockWithDevice: async (proof) => {
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('unauthenticated');
        const device = await this.#proved(session.accountId, proof, session.sessionId);
        if (!device || device.removed) throw new ApiError('proof-rejected');
        return this.#open(session.accountId, device);
      },
      unlockWithAuthKey: async (authKey, device, cancelWithdrawal) => {
        this.authKeys.push(authKey);
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('unauthenticated');
        if (String(await hashAuthKey(authKey)) !== this.#account().authKeyHash) {
          throw new ApiError('proof-rejected');
        }
        const left = this.detached.get(session.accountId);
        if (left?.detached.reason === 'withdrawal') {
          if (!cancelWithdrawal) throw new ApiError('proof-rejected');
          this.detached.delete(session.accountId);
          this.accounts.set(left.email, left);
        }
        return this.#open(session.accountId, device);
      },
      passkeys: () =>
        Promise.resolve({
          rpId: RP_ID,
          passkeys: this.#ownPasskeys().map(([id, { place, keyWrap }]) => ({
            id,
            label: place === 'external' ? place : 'mac',
            createdAt: 0,
            opensKeys: keyWrap !== null,
          })),
        }),
      passkeyKeyWraps: () =>
        Promise.resolve({
          rpId: RP_ID,
          passkeys: this.#ownPasskeys().flatMap(([id, { keyWrap }]) =>
            keyWrap ? [{ id, keyWrap }] : [],
          ),
        }),
      passkeyRegistrationChallenge: () =>
        Promise.resolve({
          challenge: this.#passkeyChallenge('registration'),
          rpId: RP_ID,
          registeredIds: this.#ownPasskeys().map(([id]) => id),
        }),
      addPasskey: async (authKey, challenge, passkey) => {
        this.authKeys.push(authKey);
        const { session } = this;
        if (session?.state !== 'open') throw new ApiError('unauthenticated');
        const rejected =
          !this.#takePasskeyChallenge('registration', challenge) ||
          this.passkeys.has(passkey.attestation.id) ||
          String(await hashAuthKey(authKey)) !== this.#account().authKeyHash;
        if (rejected) throw new ApiError('passkey-rejected');
        this.passkeys.set(passkey.attestation.id, { ...passkey, accountId: session.accountId });
      },
      removePasskey: async (authKey, id) => {
        const { accountId } = await this.#proven(authKey);
        if (this.passkeys.get(id)?.accountId !== accountId) throw new ApiError('proof-rejected');
        this.passkeys.delete(id);
        if (this.startedBy === id) this.session = null;
      },
      replaceRecoveryKey: async (authKey, version, wrap) => {
        await this.#proven(authKey);
        const account = this.#account();
        if (account.recoveryKeyVersion !== version) throw new ApiError('proof-rejected');
        account.recoveryKeyWrap = wrap;
        account.recoveryKeyVersion += 1;
      },
      removeDevice: async (authKey, id) => {
        const { accountId } = await this.#proven(authKey);
        const device = this.devices.get(id);
        if (device?.accountId !== accountId || device.removed) throw new ApiError('proof-rejected');
        device.removed = true;
      },
      endOtherSessions: async (authKey) => {
        await this.#proven(authKey);
      },
      requestEmailChangeCode: (email) => {
        if (this.session?.state !== 'open') throw new ApiError('unauthenticated');
        const id = crypto.randomUUID();
        this.emailChanges.set(id, email);
        return Promise.resolve(id);
      },
      checkEmailChangeCode: (id, code) => {
        this.#checkEmailChange(id, code);
        return Promise.resolve();
      },
      changeEmail: async (authKey, { requestId, code, email }) => {
        const { accountId } = await this.#proven(authKey);
        if (this.#checkEmailChange(requestId, code) !== email) throw new ApiError('code-rejected');
        const from = this.#emailOf(accountId);
        const account = this.accounts.get(from);
        if (!account) throw new ApiError('proof-rejected');
        this.accounts.delete(from);
        this.accounts.set(email, account);
        this.emailChanges.delete(requestId);
        this.#verified = email;
      },
      withdraw: async (authKey) => {
        const { accountId } = await this.#proven(authKey);
        const email = this.#emailOf(accountId);
        const account = this.accounts.get(email);
        if (!account) throw new ApiError('proof-rejected');
        const detached = { reason: 'withdrawal' as const, deletedAt: 1 };
        this.accounts.delete(email);
        this.detached.set(accountId, { ...account, email, detached, detachedAt: ++this.#clock });
        for (const device of this.devices.values()) {
          if (device.accountId === accountId) device.removed = true;
        }
        this.session = null;
      },
      security: () => {
        const { id: accountId } = this.#account();
        return Promise.resolve({
          recoveryKey: { createdAt: 0 },
          devices: [...this.devices.values()]
            .filter((device) => device.accountId === accountId && !device.removed)
            .map(({ id }) => ({ id, label: 'mac', lastUsedAt: 0, signedIn: true })),
        });
      },
      passkeyLoginChallenge: () =>
        Promise.resolve({ challenge: this.#passkeyChallenge('login'), rpId: RP_ID }),
      logInWithPasskey: (challenge, assertion) => {
        const passkey = this.passkeys.get(assertion.id);
        if (!this.#takePasskeyChallenge('login', challenge) || !passkey) {
          throw new ApiError('passkey-rejected');
        }
        const { accountId } = passkey;
        this.startedBy = assertion.id;
        this.emailVerifiedAt = null;
        return this.#start({ state: 'key-pending', sessionId: crypto.randomUUID(), accountId });
      },
      deviceStatusChallenge: () => this.#challenge(),
      deviceStatus: async (accountId, proof) => {
        const device = await this.#proved(accountId, proof);
        if (!device) throw new ApiError('proof-rejected');
        return device.removed
          ? { status: 'removed', standing: null }
          : { status: 'active', standing: this.#standing(accountId) };
      },
      logOut: () => {
        this.session = null;
        return Promise.resolve();
      },
      email: () => Promise.resolve(this.#verified),
      account: () => Promise.resolve({ email: this.#verified, isOperator: this.isOperator }),
      waitlistOpen: () => Promise.resolve(this.waitlistOpen),
      joinWaitlist: (email) => {
        if (!this.waitlistOpen) throw new ApiError('closed');
        this.waiting.set(crypto.randomUUID(), email);
        return Promise.resolve();
      },
      waitingPeople: () => {
        if (!this.isOperator) throw new ApiError('forbidden');
        const people = [...this.waiting].map(([id, email]) => ({ id, email, requestedAt: 0 }));
        return Promise.resolve({ count: people.length, people, unsent: [], full: false });
      },
      waitingCount: () => Promise.resolve(this.waiting.size),
      approveWaiting: async (authKey, id) => {
        await this.#proven(authKey);
        const email = this.waiting.get(id);
        if (email === undefined) throw new ApiError('not-waiting');
        if (this.added.size >= 3) throw new ApiError('people-full');
        this.waiting.delete(id);
        this.added.set(crypto.randomUUID(), email);
      },
      dismissWaiting: (id) => {
        this.waiting.delete(id);
        return Promise.resolve();
      },
      people: () => {
        if (!this.isOperator) throw new ApiError('forbidden');
        const people = [...this.added].map(([id, email]) => ({
          ...{ email, removableId: id },
          ...{ addedBy: 'screen' as const, state: 'waiting' as const },
        }));
        const outside = [...this.unlisted].map((email) => ({
          ...{ email, removableId: null, addedBy: 'none' as const, state: 'using' as const },
        }));
        return Promise.resolve({ people: [...people, ...outside], limit: 3 });
      },
      addPerson: async (authKey, email) => {
        await this.#proven(authKey);
        if (!this.isOperator) throw new ApiError('forbidden');
        if ([...this.added.values()].includes(email)) throw new ApiError('already-listed');
        if (this.added.size >= 3) throw new ApiError('people-full');
        this.added.set(crypto.randomUUID(), email);
      },
      removePerson: (id) => {
        this.added.delete(id);
        return Promise.resolve();
      },
    };
    return Object.fromEntries(
      Object.entries(handlers).map(([name, handler]) => [
        name,
        (...args: unknown[]) =>
          this.#call(name as Method, () =>
            (handler as (...args: unknown[]) => Promise<unknown>)(...args),
          ),
      ]),
    ) as unknown as IdentityApi;
  }

  removeDevices() {
    for (const device of this.devices.values()) device.removed = true;
    this.session = null;
  }

  async #call(method: Method, handler: () => Promise<unknown>): Promise<unknown> {
    this.calls.push(method);
    const gate = this.#gates.get(method);
    this.#gates.delete(method);
    await gate;
    if (this.offline) throw new ApiError('unreachable');
    const index = this.#faults.findIndex((fault) => fault.method === method);
    const [fault] = index === -1 ? [] : this.#faults.splice(index, 1);
    if (fault?.when === 'before') throw new ApiError(fault.code);
    const before = this.session;
    const result = await handler();
    if (!fault) return result;
    // Cookie も届かないので、ブラウザは前のセッションのまま。登録用だけは、期限まで続く
    if (this.session !== before) {
      this.session = before?.state === 'registration' ? before : null;
    }
    throw new ApiError(fault.code);
  }

  #start<S extends Session>(session: S): Promise<S> {
    this.session = session;
    return Promise.resolve(session);
  }

  #checkEmailChange(id: string, code: string): string {
    const email = this.emailChanges.get(id);
    if (email === undefined || code !== CODE) throw new ApiError('code-rejected');
    if (this.accounts.has(email)) throw new ApiError('already-registered');
    return email;
  }

  #emailOf(accountId: string): string {
    const [email] = [...this.accounts].find(([, { id }]) => id === accountId) ?? [];
    return email ?? this.detached.get(accountId)?.email ?? '';
  }

  /** メールのコードで入った人には、同じアドレスの切り離したものも返す */
  #openable(accountId: string): OpenableAccount[] {
    const email = this.#emailOf(accountId);
    const attached = this.accounts.get(email);
    const all = [
      ...(attached ? [{ accountId: attached.id, detached: null }] : []),
      ...[...this.detached.values()]
        .filter((account) => account.email === email)
        .map(({ id, detached }) => ({ accountId: id, detached })),
    ];
    return this.startedBy ? all.filter((account) => account.accountId === accountId) : all;
  }

  #restoreNeedsEmailCode(): boolean {
    const detachedAt = this.detached.get(this.#account().id)?.detachedAt ?? 0;
    return this.emailVerifiedAt === null || this.emailVerifiedAt <= detachedAt;
  }

  #standing(accountId: string): AccountStanding {
    const detached = this.detached.get(accountId)?.detached ?? null;
    return { detached, previousDeletedAt: null, reset: null };
  }

  #open(accountId: string, device: NewDevice | null): Promise<OpenSession> {
    if (this.reset.phase !== 'available' && !this.detached.has(accountId)) {
      this.reset = { phase: 'cancelled', cancelledAt: 0, blockedUntil: 30 };
    }
    if (device && !this.devices.has(device.id)) {
      this.devices.set(device.id, { ...device, accountId, removed: false });
    }
    return this.#start({
      state: 'open',
      sessionId: crypto.randomUUID(),
      accountId,
      deviceId: device?.id ?? null,
    });
  }

  async #proven(authKey: AuthKey): Promise<OpenSession> {
    this.authKeys.push(authKey);
    const { session } = this;
    if (session === null) throw new ApiError('unauthenticated');
    if (session.state !== 'open') throw new ApiError('forbidden');
    if (String(await hashAuthKey(authKey)) !== this.#account().authKeyHash) {
      throw new ApiError('proof-rejected');
    }
    return session;
  }

  #account() {
    const id = this.session && 'accountId' in this.session ? this.session.accountId : undefined;
    const accounts = [...this.accounts.values(), ...this.detached.values()];
    const account = accounts.find((found) => found.id === id);
    if (!account) throw new ApiError('unauthenticated');
    return account;
  }

  #ownPasskeys() {
    const { id } = this.#account();
    return [...this.passkeys].filter(([, { accountId }]) => accountId === id);
  }

  #passkeyChallenge(purpose: 'registration' | 'login'): Bytes {
    const value = crypto.getRandomValues(new Uint8Array(32));
    this.#passkeyChallenges.push({ purpose, value });
    return value;
  }

  #takePasskeyChallenge(purpose: 'registration' | 'login', value: Bytes): boolean {
    const index = this.#passkeyChallenges.findIndex(
      (known) => known.purpose === purpose && known.value === value,
    );
    if (index === -1) return false;
    this.#passkeyChallenges.splice(index, 1);
    return true;
  }

  #challenge(): Promise<Bytes> {
    const value = crypto.getRandomValues(new Uint8Array(32));
    this.#challenges.push(value);
    return Promise.resolve(value);
  }

  async #proved(accountId: string, proof: DeviceProof, sessionId?: string) {
    const known = this.#challenges.includes(proof.challenge);
    this.#challenges = this.#challenges.filter((value) => value !== proof.challenge);
    const device = this.devices.get(proof.deviceId);
    if (!known || device?.accountId !== accountId) return undefined;
    const base = { account: accountId, device: device.id, challenge: proof.challenge };
    const verified = await verifyDeviceProof(
      device.publicKey,
      sessionId === undefined
        ? { ...base, purpose: 'device-status' }
        : { ...base, purpose: 'unlock', session: sessionId },
      proof.signature,
    );
    return verified ? device : undefined;
  }
}

/** 1 つの端末の保存場所。同じ端末のタブで分け合う */
export class MemoryStore implements DeviceStore {
  current: RememberedDevice | null = null;
  candidate: RememberedDevice | null = null;
  left: LeftKeys[] = [];
  logoutPending = false;
  idleLock: { lastUsedAt: number; locked: boolean } | null = null;
  /** 書き込みだけを失敗させる */
  broken = false;
  unreadable: StorageErrorCode | null = null;

  load() {
    if (this.unreadable) return Promise.reject(new StorageError(this.unreadable));
    const { current, candidate, left, logoutPending, idleLock } = this;
    return Promise.resolve({ current, candidate, left, logoutPending, idleLock });
  }
  saveCandidate(device: RememberedDevice) {
    return this.#write(() => {
      if (this.logoutPending) throw new StorageError('storage');
      this.candidate = device;
    });
  }
  settle(deviceId: string) {
    return this.#write(() => {
      if (this.candidate?.deviceId === deviceId) {
        this.current = this.candidate;
        this.left = this.left.filter(({ accountId }) => accountId !== this.current?.accountId);
        this.#unlock();
      } else if (this.current?.deviceId !== deviceId) return;
      this.candidate = null;
    });
  }
  async saveHouseholds(deviceId: string, keys: readonly HouseholdKeys[]) {
    let kept: readonly HouseholdKeys[] | null = null;
    await this.#write(() => {
      for (const slot of ['current', 'candidate'] as const) {
        const device = this[slot];
        if (device?.deviceId !== deviceId) continue;
        kept = mergeKeys(device.households ?? [], keys);
        this[slot] = { ...device, households: kept };
        return;
      }
    });
    return kept;
  }
  async dropHouseholds(deviceId: string, ids: readonly string[]) {
    let kept: readonly HouseholdKeys[] | null = null;
    await this.#write(() => {
      for (const slot of ['current', 'candidate'] as const) {
        const device = this[slot];
        if (device?.deviceId !== deviceId) continue;
        kept = withoutEnded(device.households ?? [], ids);
        this[slot] = { ...device, households: kept };
        return;
      }
    });
    return kept;
  }
  forget(deviceId: string) {
    return this.#write(() => {
      if (this.current?.deviceId === deviceId) this.current = null;
      if (this.candidate?.deviceId === deviceId) this.candidate = null;
    });
  }
  leave(deviceId: string) {
    return this.#write(() => {
      for (const slot of ['current', 'candidate'] as const) {
        const device = this[slot];
        if (device?.deviceId !== deviceId) continue;
        const { accountId } = device;
        const vaults = openableVaults(device.vaults, device.households);
        this.left = [
          ...this.left.filter((keys) => keys.accountId !== accountId),
          { accountId, vaults },
        ];
        this[slot] = null;
      }
    });
  }
  forgetLeft(accountId: string) {
    return this.#write(() => {
      this.left = this.left.filter((keys) => keys.accountId !== accountId);
    });
  }
  clear() {
    return this.#write(() => {
      this.#unlock();
      this.left = [];
      this.current = null;
      this.candidate = null;
    });
  }
  signOut() {
    return this.#write(() => {
      this.current = null;
      this.candidate = null;
      this.left = [];
      this.logoutPending = true;
      this.#unlock();
    });
  }
  lockIdle() {
    return this.#write(() => {
      this.left = [];
      this.current = null;
      this.candidate = null;
      if (this.idleLock) this.idleLock = { ...this.idleLock, locked: true };
    });
  }
  logoutSent() {
    return this.#write(() => {
      this.logoutPending = false;
    });
  }
  setIdleLock(lastUsedAt: number | null) {
    return this.#write(() => {
      this.idleLock = lastUsedAt === null ? null : { lastUsedAt, locked: false };
    });
  }
  markUsed(at: number) {
    return this.#write(() => {
      if (this.idleLock) this.idleLock = { ...this.idleLock, lastUsedAt: at };
    });
  }
  #unlock() {
    if (this.idleLock) this.idleLock = { ...this.idleLock, locked: false };
  }
  async #write(work: () => void) {
    await Promise.resolve();
    if (this.broken) throw new StorageError('storage');
    work();
  }
}

/**
 * 本人がいつも応じる認証器。`prf` で、作るときに出力が返るか、作った後の認証でだけ返るか、
 * 使えないかを選ぶ。
 */
export class FakeAuthenticator implements Authenticator {
  readonly supported = true;
  prf: 'on-create' | 'on-get' | 'none' = 'on-create';
  readonly passkeys = new Map<string, { accountId: string; secret: Bytes | null }>();
  readonly forgotten: string[] = [];
  readonly renamed: string[] = [];
  /** 渡した PRF の出力。使い終わったら、受け取った側が 0 にする */
  readonly outputs: PrfOutput[] = [];
  readonly asked: ('create' | 'get')[] = [];
  readonly #faults: { method: 'create' | 'get'; code: PasskeyErrorCode }[] = [];
  #gate: Promise<unknown> = Promise.resolve();

  /** 次の 1 回を失敗させる */
  fail(method: 'create' | 'get', code: PasskeyErrorCode = 'passkey-cancelled') {
    this.#faults.push({ method, code });
  }

  /** 次の操作を、返した関数を呼ぶまで待たせる */
  hold(): () => void {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    this.#gate = promise;
    return () => {
      resolve(undefined);
    };
  }

  async create({ accountId, registeredIds }: Parameters<Authenticator['create']>[0]) {
    await this.#answer('create');
    if (registeredIds.some((id) => this.passkeys.has(id))) throw new PasskeyError('passkey-exists');
    const id = crypto.randomUUID();
    const secret = this.prf === 'none' ? null : crypto.getRandomValues(new Uint8Array(32));
    this.passkeys.set(id, { accountId, secret });
    return {
      attestation: { id, clientDataJSON: 'client-data', attestationObject: 'attestation' },
      place: 'this-device' as const,
      prf: this.prf === 'on-get' ? ('ask-again' as const) : this.#output(secret),
    };
  }

  async get({ ids }: Parameters<Authenticator['get']>[0]) {
    await this.#answer('get');
    const found = [...this.passkeys].find(([id]) => ids.length === 0 || ids.includes(id));
    if (!found) throw new PasskeyError('passkey-cancelled');
    const [id, { accountId, secret }] = found;
    return {
      assertion: {
        id,
        clientDataJSON: 'client-data',
        authenticatorData: 'data',
        signature: 'signature',
        userHandle: accountId,
      },
      prf: this.#output(secret),
    };
  }

  forgetUnknown(_rpId: string, id: string) {
    this.forgotten.push(id);
    this.passkeys.delete(id);
  }

  rename(_rpId: string, _accountId: string, name: string) {
    this.renamed.push(name);
  }

  #output(secret: Bytes | null): PrfOutput | null {
    if (!secret) return null;
    const output = toPrfOutput(secret.slice());
    this.outputs.push(output);
    return output;
  }

  async #answer(method: 'create' | 'get') {
    this.asked.push(method);
    const gate = this.#gate;
    this.#gate = Promise.resolve();
    await gate;
    const index = this.#faults.findIndex((fault) => fault.method === method);
    const [fault] = index === -1 ? [] : this.#faults.splice(index, 1);
    if (fault) throw new PasskeyError(fault.code);
  }
}

/** パスキーに対応していないブラウザ */
const noAuthenticator: Authenticator = {
  supported: false,
  create: () => Promise.reject(new PasskeyError('passkey-failed')),
  get: () => Promise.reject(new PasskeyError('passkey-failed')),
  forgetUnknown: () => undefined,
  rename: () => undefined,
};

/** 1 つのブラウザ。タブを開くたびに、メモリは空から始まる */
export class FakeBrowser {
  readonly server: FakeServer;
  readonly store = new MemoryStore();
  time = 1_000_000;
  /** まだ送っていない変更が残っているアカウント */
  unsent: string[] = [];
  /** 消してよいと決めてもらって消した変更 */
  readonly discarded: [string, readonly string[]][] = [];
  readonly #listeners = new Set<(message: TabMessage) => void>();
  #queue: Promise<unknown> = Promise.resolve();

  readonly #authenticator: Authenticator;

  constructor(server = new FakeServer(), authenticator: Authenticator = noAuthenticator) {
    this.server = server;
    this.#authenticator = authenticator;
  }

  /** どのタブの操作も、1 つずつ行う */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#queue.then(work);
    this.#queue = turn.catch(() => undefined);
    return turn;
  }

  /** まだ起動していないタブ */
  tab(
    connectAgent: IdentityPorts['connectAgent'] = () => Promise.resolve(),
    household: IdentityPorts['household'] = {
      open: () => Promise.resolve([]),
      change: () => Promise.resolve([]),
    },
    allowAgents: IdentityPorts['allowAgents'] = () => Promise.resolve(),
    loosenAgent: IdentityPorts['loosenAgent'] = () => Promise.resolve(),
  ) {
    let own: ((message: TabMessage) => void) | undefined;
    const ports: IdentityPorts = {
      api: this.server.api,
      store: this.store,
      authenticator: this.#authenticator,
      exclusive: (work) => this.exclusive(work),
      tabs: {
        announce: (message) => {
          for (const listener of this.#listeners) if (listener !== own) listener(message);
        },
        listen: (listener) => {
          own = listener;
          this.#listeners.add(listener);
        },
      },
      keepStorage: () => undefined,
      unsentAccounts: () => Promise.resolve(this.unsent),
      discardUnsent: (accountId, revisions) => {
        this.discarded.push([accountId, revisions]);
        return Promise.resolve();
      },
      connectAgent,
      allowAgents,
      loosenAgent,
      household,
      now: () => this.time,
    };
    return createIdentity(ports);
  }

  async open() {
    const identity = this.tab();
    await identity.start();
    return identity;
  }

  /** ほかのタブが動き終わるのを待つ */
  async idle() {
    let seen: unknown;
    while (seen !== this.#queue) {
      seen = this.#queue;
      await this.#queue;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
}
