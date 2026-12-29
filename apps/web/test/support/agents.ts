// エージェントのトークンのサーバーの代わり。名前は架空のもの
import type { Bytes } from '@torisetsu/crypto';
import {
  type AgentApi,
  AgentError,
  type AgentErrorCode,
  type AgentPorts,
  type NewAgentToken,
  type StoredAgent,
} from '../../src/contexts/agent/application/ports.ts';
import { createAgents } from '../../src/contexts/agent/index.ts';
import type { Identity } from '../../src/contexts/identity/index.ts';
import type { AgentRestChange, AgentVaultSettings } from '@torisetsu/domain/agent';
import type { FakeServer } from './fakes.ts';

type Method = keyof AgentApi;

export class FakeAgentServer {
  readonly tokens = new Map<string, StoredAgent & { request: NewAgentToken }>();
  /** 送られてきたもの。その時点の中身を写しておく */
  readonly requests: NewAgentToken[] = [];
  /** 使い終わったら 0 になる、送った側のバイト列 */
  readonly authKeys: Bytes[] = [];
  creatable = true;
  vault: AgentVaultSettings = { access: true, people: false };
  readonly #server: FakeServer | undefined;
  readonly #faults: { method: Method; when: 'before' | 'after'; code: AgentErrorCode }[] = [];
  #gate: Promise<unknown> = Promise.resolve();

  constructor(server?: FakeServer) {
    this.#server = server;
  }

  /** 次の 1 回を、届く前に失敗させる */
  fail(method: Method, code: AgentErrorCode = 'unreachable') {
    this.#faults.push({ method, when: 'before', code });
  }

  /** 次の 1 回は、サーバーでは済み、応答だけが届かない */
  lose(method: Method, code: AgentErrorCode = 'unreachable') {
    this.#faults.push({ method, when: 'after', code });
  }

  /** 返した関数を呼ぶまで、応答を待たせる */
  hold(): () => void {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    this.#gate = promise;
    return () => {
      resolve(undefined);
    };
  }

  agents(
    identity: Identity,
    sharedVaultKeys: AgentPorts['sharedVaultKeys'] = () => Promise.resolve([]),
  ) {
    return createAgents({
      api: this.api,
      vaultKeyWraps: () => this.#server?.api.vaultKeyWraps() ?? Promise.resolve([]),
      sharedVaultKeys,
      asOpened: identity.keys.ask,
      sessionLost: () => void identity.sessionLost(),
    });
  }

  readonly api: AgentApi = {
    list: () =>
      this.#answer('list', () => ({
        creatable: this.creatable,
        agents: [...this.tokens.values()],
      })),
    create: (request, authKey) => {
      this.requests.push(structuredClone(request));
      this.authKeys.push(authKey);
      return this.#answer('create', () => {
        const found = this.tokens.get(request.id);
        if (found) {
          if (JSON.stringify(found.request) !== JSON.stringify(request)) {
            throw new AgentError('rejected');
          }
          return;
        }
        this.tokens.set(request.id, {
          ...request,
          request: structuredClone(request),
          createdAt: 0,
          expiresAt: 1,
          lastUsedOn: null,
          sharedVaultIds: request.shared.map(({ vaultId }) => vaultId),
          rest: { paused: null, idleDays: request.idleDays, triedOn: null, isOutdated: false },
        });
      });
    },
    stop: (id) =>
      this.#answer('stop', () => {
        if (!this.tokens.delete(id)) throw new AgentError('closed');
      }),
    tighten: (id, change) =>
      this.#answer('tighten', () => {
        this.#change(id, change);
      }),
    loosen: (id, change, authKey) => {
      this.authKeys.push(authKey);
      return this.#answer('loosen', () => {
        this.#change(id, change);
      });
    },
    vault: () => this.#answer('vault', () => this.vault),
    setVault: (setting, authKey) => {
      if (authKey) this.authKeys.push(authKey);
      return this.#answer('setVault', () => {
        this.vault = { ...this.vault, [setting]: authKey !== null };
      });
    },
  };

  #change(id: string, change: AgentRestChange): void {
    const token = this.tokens.get(id);
    if (!token?.rest) throw new AgentError('closed');
    const { rest } = token;
    this.tokens.set(id, {
      ...token,
      rest: {
        ...rest,
        ...(change.change === 'idle'
          ? { idleDays: change.idleDays }
          : { paused: change.change === 'pause' ? 'person' : null, triedOn: null }),
      },
    });
  }

  async #answer<T>(method: Method, work: () => T): Promise<T> {
    const at = this.#faults.findIndex((fault) => fault.method === method);
    const [fault] = at === -1 ? [] : this.#faults.splice(at, 1);
    if (fault?.when === 'before') throw new AgentError(fault.code);
    const result = work();
    await this.#gate;
    if (fault) throw new AgentError(fault.code);
    return result;
  }
}
