import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { EDGE } from './edge.ts';
import { buzz, follow } from './gesture.ts';
import { isCalm } from './stage.ts';

/** ここまで払って離すと「やった」になる */
const ENOUGH = 96;
/** ここから先は、指より遅く動く */
const LOOSE = 110;
const SVG = 'http://www.w3.org/2000/svg';
const CHECK = 'M4 13l5 5L20 6';

/** 左から現れるチェック */
export function Tick() {
  return (
    <span className="tick" aria-hidden="true">
      <span>
        <svg viewBox="0 0 24 24" width={26} height={26}>
          <path d={CHECK} />
        </svg>
      </span>
    </span>
  );
}

/** `Tick` と同じ形。React の外に置くので、ここで組み立てる */
function tickOf(): HTMLElement {
  const tick = document.createElement('span');
  tick.className = 'tick';
  const inner = document.createElement('span');
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '26');
  svg.setAttribute('height', '26');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', CHECK);
  svg.append(path);
  inner.append(svg);
  tick.append(inner);
  return tick;
}

/** 済んだ行をおおって、少しだけ見せる。終わったら `onEnd` で行を外してもらう */
export function Cheer({ onEnd }: { onEnd: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const end = useRef(onEnd);
  useLayoutEffect(() => {
    end.current = onEnd;
  });
  useLayoutEffect(() => {
    if (!box.current || isCalm()) {
      end.current();
      return;
    }
    const animation = fade(box.current);
    animation.onfinish = () => {
      end.current();
    };
    return () => {
      animation.cancel();
    };
  }, []);
  return (
    <div ref={box} className="cheer" aria-hidden="true">
      <Tick />
      やった
    </div>
  );
}

const fade = (box: Element) =>
  box.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: 0 }], {
    duration: 620,
    fill: 'forwards',
  });

const Under = () => (
  <div className="swipe-under" aria-hidden="true">
    <svg viewBox="0 0 24 24" width={26} height={26}>
      <path d={CHECK} />
    </svg>
    やった
  </div>
);

/** 右へ払うと「やった」になる行。ボタンと同じことをするだけなので、読み上げには出さない */
export function SwipeDone({
  disabled,
  goes = false,
  onDone,
  children,
}: {
  disabled: boolean;
  /** 済むと消える行。印は、残した行の側で出す */
  goes?: boolean;
  /** @param at 指を離した時刻。`timeStamp` と同じ */
  onDone: (at: number) => void;
  children: ReactNode;
}) {
  const row = useRef<HTMLDivElement>(null);
  const face = useRef<HTMLDivElement>(null);
  const [isSwiping, setSwiping] = useState(false);
  const place = (px: number) => {
    if (face.current && !isCalm()) face.current.style.transform = `translateX(${String(px)}px)`;
  };
  return (
    <div
      ref={row}
      className="swipe"
      data-swiping={isSwiping || undefined}
      data-off={disabled || undefined}
      onPointerDown={({ nativeEvent, target }) => {
        if (
          disabled ||
          nativeEvent.pointerType !== 'touch' ||
          !nativeEvent.isPrimary ||
          nativeEvent.clientX < EDGE ||
          (target instanceof Element && target.closest('button'))
        ) {
          return;
        }
        // 済みにするのは、触ったときに見えていた回。払っている間に行が替わっても、次の回にしない
        let wasEnough = false;
        follow(nativeEvent, 'x', {
          onStart: () => {
            face.current?.getAnimations().forEach((animation) => {
              animation.cancel();
            });
            setSwiping(!isCalm());
          },
          onMove: (distance) => {
            const isEnough = distance >= ENOUGH;
            if (isEnough && !wasEnough) buzz();
            wasEnough = isEnough;
            row.current?.toggleAttribute('data-enough', isEnough);
            place(distance < LOOSE ? distance : LOOSE + (distance - LOOSE) * 0.35);
          },
          onEnd: ({ distance, isCancelled, at }) => {
            const isDone = !isCancelled && distance >= ENOUGH;
            if (isDone && !goes && row.current) flash(row.current);
            row.current?.removeAttribute('data-enough');
            const from = face.current?.style.transform ?? '';
            face.current?.style.removeProperty('transform');
            if (isDone || from === '' || !face.current) setSwiping(false);
            else {
              face.current
                .animate([{ transform: from }, { transform: 'none' }], {
                  duration: 220,
                  easing: 'cubic-bezier(.22,.9,.28,1)',
                })
                .finished.then(
                  () => {
                    setSwiping(false);
                  },
                  () => undefined,
                );
            }
            if (isDone) onDone(at);
          },
        });
      }}
    >
      {isSwiping && <Under />}
      <div ref={face} className="swipe-face">
        {children}
      </div>
    </div>
  );
}

/** ボタンで「やった」にしたとき */
export function cheer(row: Element | null): void {
  buzz();
  if (row) flash(row);
}

/**
 * 済んだことを、行の上に少しだけ出す。
 * 済んだ行はすぐに消えることがあるので、行とは別に置く。送るのも消すのも、これを待たない
 */
function flash(row: Element): void {
  if (isCalm()) return;
  const { left, top, width, height } = row.getBoundingClientRect();
  const box = document.createElement('div');
  box.className = 'cheer';
  box.inert = true;
  box.setAttribute('aria-hidden', 'true');
  Object.assign(box.style, {
    left: `${String(left + window.scrollX)}px`,
    top: `${String(top + window.scrollY)}px`,
    width: `${String(width)}px`,
    height: `${String(height)}px`,
  });
  box.append(tickOf(), 'やった');
  document.body.append(box);
  const remove = () => {
    box.remove();
  };
  fade(box).finished.then(remove, remove);
}
