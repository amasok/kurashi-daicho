import {
  type ComponentType,
  createElement,
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';

/** 短い待ちでは、読み込み中と出さない。出してすぐ消えるほうが、待たせて見える */
const SLOW_MS = 400;

/** 起動のときには読まず、後から読む画面 */
export interface Late<Props> {
  readonly subscribe: (listener: () => void) => () => void;
  /** 読めていれば、すぐに描ける */
  readonly screen: () => ComponentType<Props> | null;
  /** 読む。読めなければ断り、次に呼ばれたときに、もう一度読む */
  readonly load: () => Promise<void>;
}

/** 一度読めたら、覚えておく。`React.lazy` は、読めていても 1 度は待ちの表示を挟み、動きが途切れる */
export function late<Props>(read: () => Promise<ComponentType<Props>>): Late<Props> {
  const listeners = new Set<() => void>();
  let loaded: ComponentType<Props> | null = null;
  let loading: Promise<void> | null = null;
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    screen: () => loaded,
    load: () =>
      (loading ??= read().then(
        (screen) => {
          loaded = screen;
          for (const listener of listeners) listener();
        },
        (error: unknown) => {
          loading = null;
          throw error;
        },
      )),
  };
}

interface Shown<Props> {
  readonly late: Late<Props>;
  readonly props: Props;
  /** 読み終わるまでの間も出す、見出しや戻るボタン */
  readonly head: ReactNode;
  /** 並びの中に出す。もう main か section の中にある */
  readonly isPane?: boolean;
  /** 読めなかったときだけ、読み直す前に伝えること */
  readonly note?: ReactNode;
}

/** 後から読む画面。ふつうは `app/read-ahead.ts` が先に読んであるので、待たずに出る */
export function LateScreen<Props extends object>({ late, props, ...waiting }: Shown<Props>) {
  const screen = useSyncExternalStore(late.subscribe, late.screen);
  return screen ? createElement(screen, props) : <Waiting late={late} {...waiting} />;
}

function Waiting<Props>({ late, head, isPane = false, note }: Omit<Shown<Props>, 'props'>) {
  const [state, setState] = useState<'soon' | 'slow' | 'failed'>('soon');
  useEffect(() => {
    let isShown = true;
    const timer = setTimeout(() => {
      setState('slow');
    }, SLOW_MS);
    late.load().catch(() => {
      clearTimeout(timer);
      if (isShown) setState('failed');
    });
    return () => {
      isShown = false;
      clearTimeout(timer);
    };
  }, [late]);
  const Column = isPane ? 'div' : 'main';
  return (
    <>
      {head}
      <Column className="column screen">
        <p role="status" className="aside">
          {state === 'slow' && '開いています'}
        </p>
        {state === 'failed' && (
          <>
            <p role="alert" className="problem">
              この画面を読み込めませんでした。記録は消えていません。つながっているときに、読み直してください。
            </p>
            {note}
            {/* 読めなかったことをブラウザが覚えていることと、新しい版に替わって、もうないことがある */}
            <button
              type="button"
              className="button"
              onClick={() => {
                window.location.reload();
              }}
            >
              読み直す
            </button>
          </>
        )}
      </Column>
    </>
  );
}
