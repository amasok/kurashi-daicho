import type { Identity } from '../contexts/identity/index.ts';
import type { Library } from '../contexts/library/index.ts';
import type { Reminder, Signals } from '../contexts/reminder/index.ts';

/**
 * アカウントが開いている間だけ通知の宛先と知らせる日を見て、記録を受け取り終えるたびに送る。
 * 鍵が消えた人の宛先は捨てる
 */
export function followReminder(
  identity: Identity,
  library: Library,
  reminder: Reminder,
  signals: Signals,
): void {
  let screen = '';
  /** 最後にサーバーに聞いたとき。画面に戻るか、つながり直すと変わる */
  let asked = '';
  const follow = () => {
    const { view, checks } = identity.state();
    if (view.screen === 'open') {
      const { accountId, deviceId } = view.account;
      const account = { accountId, remembered: deviceId !== null };
      signals.open(account);
      reminder.open(account);
      const check = view.connection === 'online' ? [accountId, deviceId, checks].join(' ') : '';
      const isNew = check !== asked;
      asked = check;
      if (isNew && check !== '') {
        void signals.refresh();
        void reminder.refresh();
      }
    } else {
      signals.close();
      reminder.close();
      asked = '';
      if (view.screen !== screen && view.screen !== 'starting') void reminder.tidy();
    }
    ({ screen } = view);
  };
  identity.subscribe(follow);
  library.subscribe(reminder.deliver);
  library.subscribe(signals.follow);
  follow();
}
