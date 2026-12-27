import { type AccountKey, deriveAuthKey } from '@torisetsu/crypto';
import type {
  AgentPermissions,
  AgentVaultSetting,
  AgentVaultSettings,
} from '@torisetsu/domain/agent';
import type { OpenedVault } from '../../vault/index.ts';
import { AgentError, type AgentErrorCode, type AgentPorts } from './ports.ts';
import { type AgentInput, type MadeToken, makeToken, openName } from './sealed-token.ts';

export interface Agent extends AgentPermissions {
  readonly id: string;
  /** 開けなければ null。それでも、止めることはできる */
  readonly name: string | null;
  readonly expiresAt: number;
  /** UTC の日付 (YYYY-MM-DD) */
  readonly lastUsedOn: string | null;
  /** 使える鍵を持っている、共有の保管庫。鍵を入れ替えると、なくなる */
  readonly sharedVaultIds: readonly string[];
}

export interface AgentList {
  /** 新しくつなげるか。機能が切の間は、見ることと止めることだけができる */
  readonly creatable: boolean;
  readonly agents: readonly Agent[];
}

/** 作ったトークンの行き先 */
export type Connecting =
  /** 送って、返事を待っている。閉じると、使えるトークンだけがサーバーに残りうる */
  | { readonly step: 'sending'; readonly name: string }
  /** 送ったが、作れたかどうかが分からない。まだ文字列は見せない */
  | {
      readonly step: 'unknown';
      readonly name: string;
      readonly busy: boolean;
      readonly problem: AgentErrorCode;
    }
  /** 作れた。閉じるまでの間だけ、文字列を見せる */
  | { readonly step: 'made'; readonly name: string; readonly text: string };

export interface AgentsState {
  /** 前に聞けたものは、聞き直せなくても出し続ける */
  readonly list: AgentList | 'loading' | 'failed';
  readonly connecting: Connecting | null;
  /** つなげなかった理由 */
  readonly problem: AgentErrorCode | null;
  /** 確かめないままやめた、エージェントの名前 */
  readonly abandoned: string | null;
  /** 自分だけの保管庫の設定。まだ聞けていなければ null */
  readonly vault: AgentVaultSettings | null;
  /** 設定を変えられなかった理由 */
  readonly vaultProblem: AgentErrorCode | null;
}

const CLOSED: AgentsState = {
  list: 'loading',
  ...{ connecting: null, problem: null, abandoned: null },
  ...{ vault: null, vaultProblem: null },
};

/** 前に送った分がどうなったかまでは分からない答え。ほかの答えなら、作られていない */
const UNCERTAIN: readonly AgentErrorCode[] = ['unreachable', 'trouble'];

const CODES: readonly AgentErrorCode[] = ['unreachable', 'too-many-requests', 'unauthenticated'];

export type Agents = ReturnType<typeof createAgents>;

/**
 * つないでいるエージェントと、新しくつなぐ流れ。
 *
 * トークンの文字列は、この中のメモリだけに置く。結果が分かるまで捨てず、同じものを送り直す。
 * 画面を閉じるか、アカウントの鍵が閉じたら消える。
 */
export function createAgents({
  api,
  vaultKeyWraps,
  sharedVaultKeys,
  asOpened,
  sessionLost,
}: AgentPorts) {
  const listeners = new Set<() => void>();
  let state = CLOSED;
  /** 開いているアカウント。閉じるか、別の人が開くまで、同じものを使う */
  let opened: { readonly accountId: string; vaults: readonly OpenedVault[] } | null = null;
  let made: MadeToken | null = null;
  /** 入力の途中のもの。鍵を開く画面から戻ったときに、入れ直させない */
  let draft: AgentInput | null = null;
  let refreshes = 0;

  const update = (change: Partial<AgentsState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  function dropMade(): void {
    made?.authKey.fill(0);
    made = null;
  }

  function close(): void {
    dropMade();
    draft = null;
    opened = null;
    if (state !== CLOSED) update(CLOSED);
  }

  async function refresh(): Promise<void> {
    const account = opened;
    if (!account) return;
    refreshes += 1;
    const mine = refreshes;
    let list: AgentList | null = null;
    try {
      const { creatable, agents } = await asOpened(() => api.list());
      list = {
        creatable,
        agents: await Promise.all(
          agents.map(async (agent) => {
            const { id, canAdd, canDelete, expiresAt, lastUsedOn, sharedVaultIds } = agent;
            const name = await openName(agent, account.vaults);
            return { id, name, canAdd, canDelete, expiresAt, lastUsedOn, sharedVaultIds };
          }),
        ),
      };
    } catch (error) {
      noteSession(error);
    }
    // 待つ間に、閉じたか、ほかの人が開いたか、後から聞いたものが先に届いた
    if (account !== opened || mine !== refreshes) return;
    if (list) update({ list });
    else if (typeof state.list === 'string') update({ list: 'failed' });
  }

  function noteSession(error: unknown): void {
    if (codeOf(error) === 'unauthenticated') sessionLost();
  }

  /** 共有の保管庫の鍵を開いて、トークンを作る。1 つでも開けなければ、作らない */
  async function make(
    accountId: string,
    accountKey: AccountKey,
    input: AgentInput,
  ): Promise<MadeToken> {
    const shared = await sharedVaultKeys(accountId, accountKey, input.shared).catch(
      (error: unknown) => {
        const code = codeOf(error);
        throw new AgentError(code === 'trouble' ? 'vault-unavailable' : code);
      },
    );
    try {
      return await makeToken(accountId, accountKey, await vaultKeyWraps(), shared, input);
    } finally {
      for (const { key } of shared) key.fill(0);
    }
  }

  /** 自分だけの保管庫の設定を聞く。聞けなければ、いまのまま */
  async function askVault(): Promise<void> {
    const account = opened;
    if (!account) return;
    try {
      const vault = await asOpened(() => api.vault());
      if (account === opened) update({ vault });
    } catch (error) {
      noteSession(error);
    }
  }

  /** 送って、作れたかどうかを決める */
  async function send(current: MadeToken, resending: boolean): Promise<void> {
    const { name } = current.input;
    let problem: AgentErrorCode | null = null;
    try {
      await api.create(current.request, current.authKey);
    } catch (error) {
      problem = codeOf(error);
    }
    // 待つ間に閉じた。作れていたら、次に開いたときの一覧に出る
    if (made !== current) return;
    if (problem === null) {
      const { text } = current;
      dropMade();
      draft = null;
      update({ connecting: { step: 'made', name, text }, problem: null });
      return;
    }
    // 送り直す前にセッションや回数で断られたのなら、前に送った分は、まだ分からない
    const unsettled: readonly AgentErrorCode[] = resending
      ? [...UNCERTAIN, 'too-many-requests', 'unauthenticated', 'closed', 'read-only']
      : UNCERTAIN;
    if (unsettled.includes(problem)) {
      update({ connecting: { step: 'unknown', name, busy: false, problem } });
    } else {
      dropMade();
      update({ connecting: null, problem });
    }
  }

  return {
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    state: (): AgentsState => state,

    /** アカウントが開いた。同じ人なら、続きから */
    open(accountId: string, vaults: readonly OpenedVault[]): void {
      if (opened?.accountId === accountId) {
        opened.vaults = vaults;
        return;
      }
      close();
      opened = { accountId, vaults };
    },

    /** アカウントが閉じた。文字列も消える */
    close,

    /**
     * 鍵が閉じ、開き直してもらっている。同じ人なら、作れたか分からないものだけは失わない。
     * 見せていた文字列は消す
     */
    suspend(accountId: string): void {
      const step = state.connecting?.step;
      const unsettled = step === 'sending' || step === 'unknown';
      if (opened?.accountId !== accountId || !unsettled) close();
    },

    refresh,

    draft: (): AgentInput | null => draft,
    /** 鍵を開いてもらう前に、入れたものを取っておく */
    prepare(input: AgentInput): void {
      draft = input;
      update({ problem: null, abandoned: null });
    },
    /** 入力をやめた */
    discard(): void {
      draft = null;
      update({ problem: null });
    },

    /**
     * 開いてもらった AK で、トークンを作って送る。結果は `state` に出し、例外にしない。
     * 呼ぶ側が、セッションを確かめ終わっていること。
     * @param accountKey 呼び出し側が消す
     */
    async connect(accountId: string, accountKey: AccountKey, input: AgentInput): Promise<void> {
      const account = opened;
      if (account?.accountId !== accountId || made) return;
      update({ connecting: null, problem: null });
      let current: MadeToken;
      try {
        current = await make(accountId, accountKey, input);
      } catch (error) {
        // まだ何も送っていない
        if (opened?.accountId === accountId) update({ problem: codeOf(error) });
        return;
      }
      if (opened?.accountId !== accountId) {
        current.authKey.fill(0);
        return;
      }
      made = current;
      update({ connecting: { step: 'sending', name: input.name } });
      await send(current, false);
    },

    askVault,

    /**
     * 開いてもらった AK で、自分だけの保管庫の設定を許す。結果は `state` に出し、例外にしない
     * @param accountKey 呼び出し側が消す
     */
    async allowVault(
      accountId: string,
      accountKey: AccountKey,
      setting: AgentVaultSetting,
    ): Promise<void> {
      const account = opened;
      if (account?.accountId !== accountId) return;
      update({ vaultProblem: null });
      const authKey = await deriveAuthKey(accountKey);
      try {
        await api.setVault(setting, authKey);
        if (account === opened && state.vault)
          update({ vault: { ...state.vault, [setting]: true } });
      } catch (error) {
        if (account === opened) update({ vaultProblem: codeOf(error) });
      } finally {
        authKey.fill(0);
      }
    },

    /** 自分だけの保管庫の設定を止める。すぐに使えなくなる */
    async stopVault(setting: AgentVaultSetting): Promise<void> {
      const account = opened;
      update({ vaultProblem: null });
      try {
        await asOpened(() => api.setVault(setting, null));
        if (account === opened && state.vault) {
          update({ vault: { ...state.vault, [setting]: false } });
        }
      } catch (error) {
        noteSession(error);
        if (account === opened) update({ vaultProblem: codeOf(error) });
        // 応答だけが届かなかったのかもしれない
        await askVault();
      }
    },

    /** 結果が分からないものを、同じ内容で送り直す */
    async retry(): Promise<void> {
      const current = made;
      const { connecting } = state;
      if (!current || connecting?.step !== 'unknown' || connecting.busy) return;
      update({ connecting: { ...connecting, busy: true } });
      try {
        await asOpened(() => send(current, true));
      } catch (error) {
        if (made !== current) return;
        update({ connecting: { ...connecting, busy: false, problem: codeOf(error) } });
      }
    },

    /** 文字列を貼り終えたか、結果を確かめずにやめた。文字列は、もう出せない */
    finish(): void {
      const { connecting } = state;
      if (!connecting || connecting.step === 'sending') return;
      if (connecting.step === 'unknown' && connecting.busy) return;
      dropMade();
      draft = null;
      update({
        connecting: null,
        abandoned: connecting.step === 'unknown' ? connecting.name : null,
      });
    },

    /** つなぐのをやめる。すぐに使えなくなる。できたら null */
    async stop(id: string): Promise<AgentErrorCode | null> {
      const account = opened;
      try {
        await asOpened(() => api.stop(id));
      } catch (error) {
        noteSession(error);
        const problem = codeOf(error);
        // もうない。片付けが済んだものか、ほかの端末で止めたもの
        if (problem !== 'closed') return problem;
      }
      if (account === opened && typeof state.list === 'object') {
        // 止める前に聞いた一覧が後から届いて、戻って見えることがないようにする
        refreshes += 1;
        const agents = state.list.agents.filter((agent) => agent.id !== id);
        update({ list: { ...state.list, agents } });
      }
      return null;
    },
  };
}

/** `asOpened` が投げる例外は identity のもの。同じ名前の理由だけを受け取る */
function codeOf(error: unknown): AgentErrorCode {
  if (error instanceof AgentError) return error.code;
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  return CODES.find((known) => known === code) ?? 'trouble';
}
