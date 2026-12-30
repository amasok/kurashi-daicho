import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { follow } from './gesture.ts';
import { lower, raise, rise } from './stage.ts';

/** 下げた割合が、これを超えたら閉じる */
const ENOUGH = 0.3;
/** 開くボタンを 2 度押したときの 2 つ目で、閉じない */
const DOUBLE_PRESS = 350;

/**
 * 下から出るシート。閉じ方はどれも `onClose` を呼ぶだけで、消すのは親が行う。
 * 裏を押せなくするのと、読み上げの範囲を絞るのは、`showModal` に任せる
 */
export function Sheet({
  title,
  label = '登録',
  closeText = 'やめる',
  onClose,
  children,
}: {
  title: ReactNode;
  label?: string;
  closeText?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const isGone = useRef(false);
  const shownAt = useRef(0);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    isGone.current = false;
    // 画面のロックで文書から外れている。戻すときに、最前面に出す (app-lock-gate.tsx)
    if (element.isConnected) element.showModal();
    else element.setAttribute('open', '');
    shownAt.current = performance.now();
    rise(element);
    return () => {
      isGone.current = true;
      element.close();
    };
  }, []);
  const close = () => {
    if (!isGone.current) onClose();
  };
  return (
    <dialog
      ref={dialog}
      className="sheet-dialog"
      aria-label={label}
      onCancel={(event) => {
        // 消すのは、履歴を戻してから
        event.preventDefault();
        close();
      }}
      // Android の「戻る」を続けて押すと、`cancel` を飛ばして閉じることがある
      onClose={() => {
        if (!dialog.current?.open) close();
      }}
    >
      <div
        className="sheet-shade"
        onClick={({ timeStamp }) => {
          if (timeStamp - shownAt.current > DOUBLE_PRESS) close();
        }}
      />
      <div className="sheet">
        <div
          className="sheet-head"
          onPointerDown={({ nativeEvent }) => {
            const element = dialog.current;
            const height = element?.querySelector<HTMLElement>('.sheet')?.offsetHeight;
            if (!element || !height || nativeEvent.button !== 0) return;
            follow(nativeEvent, 'y', {
              onStart: () => undefined,
              onMove: (distance) => {
                lower(element, distance);
              },
              onEnd: ({ distance, isFast, isCancelled }) => {
                if (!isCancelled && (isFast || distance > height * ENOUGH)) close();
                else raise(element);
              },
            });
          }}
        >
          <div className="sheet-grip" />
          {title}
        </div>
        {children}
        <button type="button" className="button button-text" onClick={close}>
          {closeText}
        </button>
      </div>
    </dialog>
  );
}
