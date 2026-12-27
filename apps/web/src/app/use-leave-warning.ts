import { useEffect } from 'react';

/** 閉じると消えるものがあるときに画面を閉じようとしたら、ブラウザに確かめてもらう */
export function useLeaveWarning(needed: boolean): void {
  useEffect(() => {
    if (!needed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [needed]);
}
