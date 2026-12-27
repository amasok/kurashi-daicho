// 共有の保管庫を使う人の端末。アカウント・保管庫・製品の受け取りをつないだもの。名前は架空のもの
import type { AccountKey } from '@torisetsu/crypto';
import type { MemberRole } from '@torisetsu/domain/household';
import { expect } from 'vitest';
import { followIdentity } from '../../src/app/follow-identity.ts';
import type { Agents } from '../../src/contexts/agent/index.ts';
import type { Household, Households } from '../../src/contexts/household/index.ts';
import type { HouseholdChange, Identity } from '../../src/contexts/identity/index.ts';
import type { Library, LibraryAccount, VaultAccess } from '../../src/contexts/library/index.ts';
import type { HouseholdKeys, OpenedVault } from '../../src/contexts/vault/index.ts';
import { FakeAgentServer } from './agents.ts';
import { CODE, FakeBrowser } from './fakes.ts';
import type { FakeHouseholdServer } from './household.ts';

/** 1 人の、1 つの端末 */
export class Tab {
  readonly identity: Identity;
  readonly households: Households;
  readonly agents: Agents;
  readonly agentServer: FakeAgentServer;
  /** 受け取ったときに、製品のほうが開いていた保管庫 */
  readonly synced: (readonly OpenedVault[])[] = [];
  /** 使われた AK。使い終わったら 0 になる */
  readonly accountKeys: AccountKey[] = [];
  vaults: readonly OpenedVault[] = [];
  /** 製品のほうに渡った、もう入っていない保管庫 */
  ended: readonly OpenedVault[] = [];
  access: ReadonlyMap<string, VaultAccess> = new Map();
  agentVaults: readonly OpenedVault[] = [];
  recoveryKey = '';

  readonly server: FakeHouseholdServer;
  readonly browser: FakeBrowser;
  readonly email: string;

  constructor(server: FakeHouseholdServer, browser: FakeBrowser, email: string) {
    this.server = server;
    this.browser = browser;
    this.email = email;
    this.households = server.households(browser, () => this.identity);
    this.identity = browser.tab((...given) => this.agents.connect(...given), {
      open: (accountId, accountKey, personal) => {
        this.accountKeys.push(accountKey);
        return this.households.openAlong(accountId, accountKey, personal);
      },
      change: (accountId, accountKey, change) => {
        this.accountKeys.push(accountKey);
        return this.households.change(accountId, accountKey, change);
      },
    });
    const library = {
      open: ({ vaults, ended = [] }: LibraryAccount) => {
        this.vaults = vaults;
        this.ended = ended;
      },
      close: () => (this.vaults = []),
      follow: (access: ReadonlyMap<string, VaultAccess>) => (this.access = access),
      sync: () => Promise.resolve(this.synced.push(this.vaults)),
      tidy: () => Promise.resolve(),
    } as unknown as Library;
    this.agentServer = new FakeAgentServer(browser.server);
    const agents = this.agentServer.agents(this.identity, (...given) =>
      this.households.lendKeys(...given),
    );
    this.agents = agents;
    const open = agents.open.bind(agents);
    agents.open = (accountId, vaults) => {
      this.agentVaults = vaults;
      open(accountId, vaults);
    };
    followIdentity(this.identity, library, agents, this.households);
  }

  static async signUp(server: FakeHouseholdServer, email: string, remember = true) {
    const tab = new Tab(server, new FakeBrowser(), email);
    await tab.identity.start();
    await tab.identity.requestCode(email);
    await tab.identity.verifyCode(CODE);
    const { view } = tab.identity.state();
    if (view.screen !== 'recovery-key') throw new Error(view.screen);
    tab.recoveryKey = view.text;
    await tab.identity.recoveryKeySaved();
    await tab.identity.register(view.text.slice(-4), remember);
    await tab.idle();
    return tab;
  }

  /** 同じ人が、別の端末で復旧キーを使って開く */
  async another({ browser = new FakeBrowser(this.browser.server) } = {}) {
    const tab = new Tab(this.server, browser, this.email);
    this.browser.server.session = null;
    await tab.identity.start();
    await tab.identity.requestCode(this.email);
    await tab.identity.verifyCode(CODE);
    await tab.identity.unlockWithRecoveryKey(this.recoveryKey, true);
    tab.recoveryKey = this.recoveryKey;
    await tab.idle();
    return tab;
  }

  get accountId(): string {
    const { view } = this.identity.state();
    if (view.screen !== 'open') throw new Error(view.screen);
    return view.account.accountId;
  }

  get household(): Household {
    const { list } = this.households.state();
    const [household] = typeof list === 'object' ? list.households : [];
    return household ?? expect.fail('保管庫に入っていない');
  }

  /** 名前で選んだ保管庫 */
  named(name: string): Household {
    const { list } = this.households.state();
    const found = typeof list === 'object' ? list.households : [];
    return found.find((household) => household.name === name) ?? expect.fail(`${name}がない`);
  }

  /** 端末に置いた、1 つの保管庫の鍵 */
  keysOf(id: string): HouseholdKeys | undefined {
    return this.browser.store.current?.households?.find((keys) => keys.id === id);
  }

  get stored(): HouseholdKeys | undefined {
    return this.browser.store.current?.households?.[0];
  }

  async change(change: HouseholdChange) {
    await this.identity.keys.start({ kind: 'household', change });
    await this.identity.keys.open({ recoveryKey: this.recoveryKey });
    await this.idle();
  }

  async invite(role: MemberRole = 'edit', household = this.household.id): Promise<string> {
    await this.change({ kind: 'invite', household, role });
    const { invite } = this.households.state();
    if (!invite) throw new Error(this.households.state().problem ?? 'no invite');
    return invite.secret;
  }

  async join(secret: string, memberName: string) {
    expect(this.households.receive(`https://app.example/join#${secret}`)).toBe(true);
    await this.households.openLink();
    await this.change({ kind: 'join', memberName });
  }

  /** 届いた申し込みを開く。認めるのは、名前を見てから */
  async review(household = this.household) {
    const invite = household.invites.find(({ requestedAt }) => requestedAt !== null);
    if (!invite) throw new Error('no request');
    await this.change({ kind: 'review', household: household.id, inviteId: invite.id });
  }

  /** 保管庫の画面を出したときの知らせ */
  async notices() {
    this.households.watch(this.household.id);
    await this.idle();
    return this.households.state().notices?.found;
  }

  async refresh() {
    await this.households.refresh();
    await this.idle();
  }

  /** 聞き直しも、名前を開くのも終わるまで待つ */
  async idle() {
    for (let quiet = 0; quiet < 12; quiet += 1) {
      const before = this.households.state();
      await this.browser.idle();
      // 名前を開くのと同じ列に並ぶ
      await crypto.subtle.digest('SHA-256', new Uint8Array(1));
      if (before !== this.households.state()) quiet = 0;
    }
  }
}
