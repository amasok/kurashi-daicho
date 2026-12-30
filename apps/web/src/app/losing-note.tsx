import { useSyncExternalStore } from 'react';
import type { Library } from '../contexts/library/index.ts';
import { useLeaveWarning } from './use-leave-warning.ts';

/**
 * アプリを描けなかったときに、読み直すと消える変更があれば伝える。
 * アプリが外れると、閉じる前の確かめも外れるので、ここで付け直す
 */
export function LosingNote({ library }: { library: Library }) {
  const { kept, unsent } = useSyncExternalStore(library.subscribe, library.state);
  const losing = !kept && unsent > 0;
  useLeaveWarning(losing);
  return (
    losing && (
      <p className="text" role="status">
        まだ送っていない変更が {unsent}{' '}
        件あります。読み直すと消えます。つながっていれば、この画面のまま少し待つと送ります。
      </p>
    )
  );
}
