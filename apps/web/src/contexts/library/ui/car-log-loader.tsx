import { type ComponentType, useEffect, useState } from 'react';
import type { CarLogProps } from './car-log.tsx';
import { productPath } from './navigation.ts';
import { BackBar } from './parts.tsx';

/** 1 度読めたら、覚えておく。直して戻ったときに、すぐ出ないと、前に見ていた所に帰れない */
let loaded: ComponentType<CarLogProps> | null = null;

/** 車の記録。グラフなどを使うのはこの画面だけなので、開いたときに読み込む */
export function CarLogLoader(props: CarLogProps) {
  const [Screen, setScreen] = useState(() => loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (Screen) return;
    let isShown = true;
    import('./car-log.tsx').then(
      ({ CarLogScreen }) => {
        loaded = CarLogScreen;
        if (isShown) setScreen(() => CarLogScreen);
      },
      () => {
        if (isShown) setFailed(true);
      },
    );
    return () => {
      isShown = false;
    };
  }, [Screen]);
  if (Screen) return <Screen {...props} />;
  const { navigation, entry } = props;
  return (
    <>
      <BackBar
        onBack={() => {
          navigation.goBack(entry ? productPath(entry.id) : '/');
        }}
      />
      <main className="column screen">
        {failed ? (
          <>
            <p role="alert" className="problem">
              この画面を読み込めませんでした。つながっているときに、読み直してください。
            </p>
            {/* 読めなかったことをブラウザが覚えているので、画面ごと読み直す */}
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
        ) : (
          <p role="status" className="aside">
            開いています
          </p>
        )}
      </main>
    </>
  );
}
