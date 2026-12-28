/** これだけ動くまでは、押しただけかもしれないとみなす */
const SLOP = 8;
/** 速く払ったとみなす速さ (px/ミリ秒) と、最低限の動き */
const FAST = 0.55;
const FAST_FROM = 40;

export interface End {
  readonly distance: number;
  readonly isFast: boolean;
  /** 縦のスクロールや OS の操作に替わったか、指が増えた。何もしなかったことにする */
  readonly isCancelled: boolean;
  readonly at: number;
}

let isFollowing = false;

/** 右か下への動きだけを追う。ほかの向きに動き始めたら、手を出さない。同時に追うのは 1 つだけ */
export function follow(
  { pointerId, clientX, clientY, timeStamp }: PointerEvent,
  axis: 'x' | 'y',
  {
    onStart,
    onMove,
    onEnd,
  }: { onStart: () => void; onMove: (distance: number) => void; onEnd: (end: End) => void },
): void {
  if (isFollowing) return;
  isFollowing = true;
  let distance = 0;
  let isStarted = false;
  const stop = () => {
    isFollowing = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('pointerdown', another, true);
  };
  const end = (at: number, isCancelled: boolean) => {
    stop();
    if (!isStarted) return;
    const isFast = distance > FAST_FROM && distance / Math.max(1, at - timeStamp) > FAST;
    onEnd({ distance, isFast, isCancelled, at });
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    const [x, y] = [event.clientX - clientX, event.clientY - clientY];
    const [along, aside] = axis === 'x' ? [x, y] : [y, x];
    if (!isStarted) {
      if (Math.hypot(x, y) < SLOP) return;
      if (along <= Math.abs(aside)) {
        stop();
        return;
      }
      isStarted = true;
      onStart();
    }
    distance = Math.max(0, along);
    onMove(distance);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId === pointerId) end(event.timeStamp, false);
  };
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === pointerId) end(event.timeStamp, true);
  };
  const another = (event: PointerEvent) => {
    end(event.timeStamp, true);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('pointerdown', another, true);
}

/** 短く震わせる。できない端末では何もしない */
export function buzz(): void {
  // iPhone の Safari にはない
  const { vibrate } = navigator as { vibrate?: Navigator['vibrate'] };
  vibrate?.call(navigator, [12]);
}
