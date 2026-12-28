// 左の端から右へ払って戻る
import { follow } from './gesture.ts';
import { openSheet } from './snapshot.ts';
import { drag, finish, hold, isApple, isHeld, isNarrow, release } from './stage.ts';

/** 左の端の、払いを受ける幅。行の「やった」の払いは、ここからは始めない */
export const EDGE = 32;
const ENOUGH = 0.35;
/** ここから始まった動きは拾わない */
const BUSY = 'input, textarea, select, [contenteditable], .filter';
/** 指で写真や PDF を動かす画面 */
const BUSY_SCREENS = '.photo-editor, .viewer, .pdf-document, .stage';

const backButton = () =>
  document.querySelector<HTMLButtonElement>(
    '#root .home-content .back-bar button[aria-label="戻る"]',
  );

/** @param isLeaving いま、ほかの画面へ移っているところか */
export function watchEdge(isLeaving: () => boolean): () => void {
  // OS の「戻る」とぶつかる端末では、OS に任せる
  if (isApple) return () => undefined;
  document.documentElement.dataset.edgeBack = '';
  const start = (event: PointerEvent) => {
    const { target } = event;
    if (
      event.pointerType !== 'touch' ||
      !event.isPrimary ||
      event.clientX >= EDGE ||
      !isNarrow() ||
      isLeaving() ||
      !(target instanceof Element) ||
      !target.closest('#root .home-content') ||
      target.closest(BUSY) ||
      openSheet() ||
      document.querySelector(BUSY_SCREENS) ||
      !backButton()
    ) {
      return;
    }
    const width = window.innerWidth;
    follow(event, 'x', {
      onStart: hold,
      onMove: (distance) => {
        drag(distance / width);
      },
      onEnd: ({ distance, isFast, isCancelled }) => {
        // 払っている間に、ほかの操作で移ったか、幅が変わった
        if (!isHeld()) return;
        const button = backButton();
        if (isCancelled || !button || !(isFast || distance / width > ENOUGH)) {
          release();
          return;
        }
        // 画面ごとの戻り方と、離れるときの確かめを、ボタンと同じにする
        button.click();
        // 画面の中だけで戻った
        if (!isLeaving() && isHeld()) finish();
      },
    });
  };
  window.addEventListener('pointerdown', start);
  return () => {
    window.removeEventListener('pointerdown', start);
    delete document.documentElement.dataset.edgeBack;
  };
}
