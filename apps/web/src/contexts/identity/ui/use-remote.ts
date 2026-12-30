import { useEffect, useState } from 'react';

export type Remote<T> = T | 'loading' | 'failed';

/** 端末には置かないので、出すたびにサーバーに聞く */
export function useRemote<T>(
  load: () => Promise<T>,
  online: boolean,
  /** 変わったら聞き直す。聞き直せなかったら、前のものを出し続ける */
  trigger?: unknown,
): Remote<T> {
  const [value, setValue] = useState<Remote<T>>('loading');
  useEffect(() => {
    if (!online) return;
    let stale = false;
    load().then(
      (found) => {
        if (!stale) setValue(() => found);
      },
      () => {
        if (!stale) setValue((known) => (known === 'loading' ? 'failed' : known));
      },
    );
    return () => {
      stale = true;
    };
  }, [load, online, trigger]);
  return value;
}
