import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { follow } from './gesture.ts';
import { lower, raise, rise } from './stage.ts';

/** 下げた割合が、これを超えたら閉じる */
const ENOUGH = 0.3;

/**
 * 下から出るシート。閉じ方はどれも `onClose` を呼ぶだけで、消すのは親が行う。
 * 裏を押せなくするのと、読み上げの範囲を絞るのは、`showModal` に任せる
 */
export function Sheet({
  title,
  onClose,
  children,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const isGone = useRef(false);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    isGone.current = false;
    element.showModal();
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
      aria-label="登録"
      onCancel={(event) => {
        // 消すのは、履歴を戻してから
        event.preventDefault();
        close();
      }}
      // Android の「戻る」を続けて押すと、`cancel` を飛ばして閉じることがある
      onClose={close}
    >
      <div className="sheet-shade" onClick={close} />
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
          やめる
        </button>
      </div>
    </dialog>
  );
}
