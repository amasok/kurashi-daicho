import { useEffect } from 'react';
import {
  LATE_DETAIL,
  LATE_MONEY,
  LATE_MONEY_DETAIL,
  LATE_MOVE,
  LATE_PAGE,
  LATE_PHOTO,
  LATE_SHARE,
} from '../contexts/library/ui/late-screens.ts';
import { LATE_EXPORT, LATE_OWNER, LATE_SETTINGS } from './late-screens.ts';

const SCREENS = [
  ...[LATE_DETAIL, LATE_PAGE, LATE_SHARE, LATE_MOVE, LATE_PHOTO, LATE_MONEY, LATE_MONEY_DETAIL],
  ...[LATE_SETTINGS, LATE_EXPORT, LATE_OWNER],
];
/** ずっと手が空かなくても、ここまで待ったら読む */
const LONGEST_WAIT_MS = 2_000;

const nextIdle = () =>
  new Promise<void>((resolve) => {
    const done = () => {
      resolve();
    };
    // Safari には requestIdleCallback がない
    if ('requestIdleCallback' in window) requestIdleCallback(done, { timeout: LONGEST_WAIT_MS });
    else setTimeout(done, 200);
  });

/**
 * はじめの画面が出たら、手が空いたときに、残りの画面も読んでおく。開くときに待たせないためと、
 * 次のことがあっても開けるようにするため
 * - はじめて開いた後に電波が切れた。Service Worker は、次に開くまでこの画面を受け持たない
 * - ほかのタブが新しい版に替えて、この版のファイルが、もう端末にもサーバーにもない
 */
export function useReadAhead(isReady: boolean): void {
  useEffect(() => {
    if (!isReady) return;
    void (async () => {
      for (const screen of SCREENS) {
        await nextIdle();
        // 読めなければ、開いたときにもう一度読み、そこで伝える
        await screen.load().catch(() => undefined);
      }
    })();
  }, [isReady]);
}
