import type { Agents } from '../contexts/agent/index.ts';
import type { Identity, View } from '../contexts/identity/index.ts';
import type { Library } from '../contexts/library/index.ts';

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
 * エージェントのほうは、結果の分からないトークンを失わないように、同じ人の間は開いておく
 */
export function followIdentity(identity: Identity, library: Library, agents: Agents): void {
  let screen = '';
  /** 最後に受け取ったときのつながり。替わったら、また受け取る */
  let received = '';
  const follow = () => {
    const { view, checks } = identity.state();
    if (view.screen === 'open') {
      const { accountId, deviceId, vaults } = view.account;
      agents.open(accountId, vaults);
      library.open({ accountId, remembered: deviceId !== null, vaults });
      // 覚えるかどうかが替わると開き直すので、そのときも受け取る
      const online = view.connection === 'online';
      const next = online ? [accountId, deviceId, checks].join(' ') : '';
      // つながり直したときは、送れなかった写真も送る
      if (online && next !== received) void library.sync({ resend: received === '' });
      received = next;
    } else {
      if (view.screen === 'unlock') agents.suspend(view.accountId);
      else if (!isSameAccount(view)) agents.close();
      library.close();
      received = '';
      if (view.screen !== screen && view.screen !== 'starting') void library.tidy();
    }
    ({ screen } = view);
  };
  identity.subscribe(follow);
  follow();
}
