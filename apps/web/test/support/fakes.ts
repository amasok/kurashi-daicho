// 画面の application のテストの道具。サーバー・端末の保存場所・ほかのタブの代わり。
import { type Bytes, hashAuthKey, verifyDeviceProof } from '@torisetsu/crypto';
import {
  ApiError,
  type ApiErrorCode,
  type DeviceProof,
  type DeviceStore,
  type IdentityApi,
  type IdentityPorts,
  type NewDevice,
  type OpenSession,
  type RegistrationRequest,
  type RememberedDevice,
  type Session,
  StorageError,
  type StorageErrorCode,
  type TabMessage,
} from '../../src/contexts/identity/application/ports.ts';
import { createIdentity } from '../../src/contexts/identity/application/identity.ts';
import type { VaultKeyWrap } from '../../src/contexts/vault/index.ts';

export const CODE = '123456';

interface Account {
  registrationId: string;
  authKeyHash: string;
  recoveryKeyWrap: Bytes;
  vault: VaultKeyWrap;
}

type Method = keyof IdentityApi;

/** 本物と同じ決まりで答えるサーバー。1 つの Cookie を持つブラウザから使う */
export class FakeServer {
  readonly accounts = new Map<string, Account & { id: string }>();
  readonly devices = new Map<string, NewDevice & { accountId: string; removed: boolean }>();
  readonly calls: Method[] = [];
  readonly registrations: RegistrationRequest[] = [];
  readonly authKeys: Bytes[] = [];
  session: Session | null = null;
  offline = false;
  #verified = '';
  #emails = new Map<string, string>();
  #challenges: Bytes[] = [];
  readonly #faults: { method: Method; when: 'before' | 'after'; code: ApiErrorCode }[] = [];
  readonly #gates = new Map<Method, Promise<void>>();

  /** 次の 1 回を、届く前に失敗させる */
  fail(method: Method, code: ApiErrorCode = 'unreachable') {
    this.#faults.push({ method, when: 'before', code });
  }

  /** 次の 1 回は、サーバーでは済み、応答だけが届かない */
  lose(method: Method) {
    this.#faults.push({ method, when: 'after', code: 'unreachable' });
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
        this.#verified = email;
        const account = this.accounts.get(email);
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
        this.accounts.set(request.email, {
          id: request.accountId,
          registrationId: request.registrationId,
          authKeyHash,
          recoveryKeyWrap: request.recoveryKeyWrap,
          vault: request.vault,
        });
        return this.#open(request.accountId, request.device);
      },
      recoveryKeyWrap: () => Promise.resolve({ version: 1, wrap: this.#account().recoveryKeyWrap }),
      vaultKeyWraps: () => Promise.resolve([this.#account().vault]),
      unlockChallenge: () => this.#challenge(),
      unlockWithDevice: async (proof) => {
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('unauthenticated');
        const device = await this.#proved(session.accountId, proof, session.sessionId);
        if (!device || device.removed) throw new ApiError('proof-rejected');
        return this.#open(session.accountId, device);
      },
      unlockWithAuthKey: async (authKey, device) => {
        this.authKeys.push(authKey);
        const { session } = this;
        if (session?.state !== 'key-pending') throw new ApiError('unauthenticated');
        if (String(await hashAuthKey(authKey)) !== this.#account().authKeyHash) {
          throw new ApiError('proof-rejected');
        }
        return this.#open(session.accountId, device);
      },
      deviceStatusChallenge: () => this.#challenge(),
      deviceStatus: async (accountId, proof) => {
        const device = await this.#proved(accountId, proof);
        if (!device) throw new ApiError('proof-rejected');
        return device.removed ? 'removed' : 'active';
      },
      logOut: () => {
        this.session = null;
        return Promise.resolve();
      },
      email: () => Promise.resolve(this.#verified),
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
    this.session = before?.state === 'registration' ? before : null;
    throw new ApiError(fault.code);
  }

  #start<S extends Session>(session: S): Promise<S> {
    this.session = session;
    return Promise.resolve(session);
  }

  #open(accountId: string, device: NewDevice | null): Promise<OpenSession> {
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

  #account() {
    const id = this.session && 'accountId' in this.session ? this.session.accountId : undefined;
    const account = [...this.accounts.values()].find((found) => found.id === id);
    if (!account) throw new ApiError('unauthenticated');
    return account;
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
  logoutPending = false;
  /** 書き込みだけを失敗させる */
  broken = false;
  unreadable: StorageErrorCode | null = null;

  load() {
    if (this.unreadable) return Promise.reject(new StorageError(this.unreadable));
    const { current, candidate, logoutPending } = this;
    return Promise.resolve({ current, candidate, logoutPending });
  }
  saveCandidate(device: RememberedDevice) {
    return this.#write(() => {
      if (this.logoutPending) throw new StorageError('storage');
      this.candidate = device;
    });
  }
  settle(deviceId: string) {
    return this.#write(() => {
      if (this.candidate?.deviceId === deviceId) this.current = this.candidate;
      else if (this.current?.deviceId !== deviceId) return;
      this.candidate = null;
    });
  }
  forget(deviceId: string) {
    return this.#write(() => {
      if (this.current?.deviceId === deviceId) this.current = null;
      if (this.candidate?.deviceId === deviceId) this.candidate = null;
    });
  }
  clear() {
    return this.#write(() => {
      this.current = null;
      this.candidate = null;
    });
  }
  signOut() {
    return this.#write(() => {
      this.current = null;
      this.candidate = null;
      this.logoutPending = true;
    });
  }
  logoutSent() {
    return this.#write(() => {
      this.logoutPending = false;
    });
  }
  async #write(work: () => void) {
    await Promise.resolve();
    if (this.broken) throw new StorageError('storage');
    work();
  }
}

/** 1 つのブラウザ。タブを開くたびに、メモリは空から始まる */
export class FakeBrowser {
  readonly server: FakeServer;
  readonly store = new MemoryStore();
  time = 1_000_000;
  readonly #listeners = new Set<(message: TabMessage) => void>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(server = new FakeServer()) {
    this.server = server;
  }

  /** まだ起動していないタブ */
  tab() {
    let own: ((message: TabMessage) => void) | undefined;
    const ports: IdentityPorts = {
      api: this.server.api,
      store: this.store,
      exclusive: (work) => {
        const turn = this.#queue.then(work);
        this.#queue = turn.catch(() => undefined);
        return turn;
      },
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
