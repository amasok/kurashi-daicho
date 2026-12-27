import { canInHousehold } from '@torisetsu/domain/household';
import type { Agents } from '../contexts/agent/index.ts';
import type { Households } from '../contexts/household/index.ts';
import type { Identity, View } from '../contexts/identity/index.ts';
import type { Library, VaultAccess } from '../contexts/library/index.ts';
import { endedVaults, joinedVaults, type OpenedVault } from '../contexts/vault/index.ts';

/** 開いていたアカウントのまま通る画面。鍵を変える間と、切れたログインを続ける間 */
const SAME_ACCOUNT: readonly View['screen'][] = [
  'key-unlock',
  'code',
  'new-email',
  'new-email-code',
  'restore-by-email',
  'new-recovery-key',
  'new-recovery-key-check',
  'recovery-key-replaced',
  'recovery-key-unknown',
  'new-recovery-key-void',
  'passkey-setup',
  'passkey-login-only',
];

const isSameAccount = (view: View): boolean =>
  SAME_ACCOUNT.includes(view.screen) || (view.screen === 'entry' && view.canReturn);

/**
 * アカウントが開いている間だけ製品を出し、つながったら受け取る。鍵が消えた人の控えは消す。
 * エージェントと共有の保管庫のほうは、結果の分からないものを失わないように、同じ人の間は開いておく
 */
export function followIdentity(
  identity: Identity,
  library: Library,
  agents: Agents,
  households: Households,
): void {
  let screen = '';
  /** 最後に受け取ったときのつながり。替わったら、また受け取る */
  let received = '';
  /** 最後に、共有の保管庫の様子を聞いたとき */
  let asked = '';
  const follow = () => {
    const { view, checks } = identity.state();
    if (view.screen === 'open') {
      const { accountId, deviceId, vaults: own, households: keys = [] } = view.account;
      const vaults = joinedVaults(own, keys);
      const ended = endedVaults(keys);
      // エージェントに渡すのは、自分だけの保管庫の鍵だけ
      agents.open(accountId, own);
      households.open(
        accountId,
        keys,
        own.map(({ id }) => id),
      );
      library.open({
        ...{ accountId, vaults, ended },
        remembered: deviceId !== null,
      });
      // 覚えるかどうかが替わると開き直すので、そのときも受け取る
      const online = view.connection === 'online';
      const check = online ? [accountId, deviceId, checks].join(' ') : '';
      // 鍵だけが替わったときも、外れた保管庫が増減したときも、開き直すので、続きを受け取って送る
      const marks = [...vaults.map(markOf), 'ended', ...ended.map(({ id }) => id)];
      const next = online ? [check, ...marks].join(' ') : '';
      // つながり直したときは、送れなかった写真も送る
      const resend = received === '';
      const isNew = next !== received;
      const refreshing = online && check !== asked ? households.refresh() : null;
      received = next;
      asked = check;
      if (isNew && online) {
        // 先に聞くと、届いた新しい鍵で開け、変わっていない保管庫は受け取らずに済む
        if (refreshing && keys.length > 0) {
          void refreshing.then((latest) => library.sync({ resend, latest }));
        } else void library.sync({ resend });
      }
    } else {
      if (view.screen === 'unlock') {
        agents.suspend(view.accountId);
        households.suspend(view.accountId);
      } else if (!isSameAccount(view)) {
        agents.close();
        households.close();
      }
      library.close();
      received = '';
      asked = '';
      if (view.screen !== screen && view.screen !== 'starting') void library.tidy();
    }
    ({ screen } = view);
  };
  // 見られるだけの保管庫と、確かめ直しを待つ保管庫では、送ったり受け取ったりしない
  let known: unknown = null;
  households.subscribe(() => {
    const { list } = households.state();
    if (list === known || typeof list !== 'object') return;
    known = list;
    library.follow(
      new Map(
        list.households.map(({ id, role, paused, name, members }): [string, VaultAccess] => [
          id,
          {
            ...{ paused, name },
            canChange: canInHousehold(role, 'change'),
            isOwned: role === 'manager',
            people: [...members]
              .sort((a, b) => a.joinedAt - b.joinedAt)
              .map((member) => ({
                accountId: member.accountId,
                name: member.name,
                isOwner: member.role === 'manager',
                canChange: canInHousehold(member.role, 'change'),
                isSelf: member.isSelf,
                joinedAt: member.joinedAt,
              })),
          },
        ]),
      ),
    );
  });
  identity.subscribe(follow);
  follow();
}

const markOf = ({ id, keyVersion, previous = [] }: OpenedVault): string =>
  [id, keyVersion, ...previous.map((old) => old.keyVersion)].join('/');
