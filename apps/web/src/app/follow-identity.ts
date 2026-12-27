import type { Identity } from '../contexts/identity/index.ts';
import type { Library } from '../contexts/library/index.ts';

/** アカウントが開いている間だけ製品を出し、つながったら受け取る。鍵が消えた人の控えは消す */
export function followIdentity(identity: Identity, library: Library): void {
  let screen = '';
  /** 最後に受け取ったときのつながり。替わったら、また受け取る */
  let received = '';
  const follow = () => {
    const { view, checks } = identity.state();
    if (view.screen === 'open') {
      const { accountId, deviceId, vaults } = view.account;
      library.open({ accountId, remembered: deviceId !== null, vaults });
      // 覚えるかどうかが替わると開き直すので、そのときも受け取る
      const online = view.connection === 'online';
      const next = online ? [accountId, deviceId, checks].join(' ') : '';
      // つながり直したときは、送れなかった写真も送る
      if (online && next !== received) void library.sync({ resend: received === '' });
      received = next;
    } else {
      library.close();
      received = '';
      if (view.screen !== screen && view.screen !== 'starting') void library.tidy();
    }
    ({ screen } = view);
  };
  identity.subscribe(follow);
  follow();
}
