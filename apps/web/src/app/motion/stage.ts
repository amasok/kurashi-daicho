// 画面の移り方。決まりは docs/design.md の「画面の動き」
import { flushSync } from 'react-dom';
import { deviceLabel } from '../../contexts/identity/infrastructure/browser.ts';
import { HAS_MODAL, isTopPath, NEW_RECORD_PATH } from '../../contexts/library/ui/navigation.ts';
import {
  copy,
  copySheet,
  FLYING,
  homeOf,
  openSheet,
  type Snapshot,
  tabsOf,
  takeSnapshot,
} from './snapshot.ts';
import { type Change, createTrail } from './trail.ts';

const EASE = 'cubic-bezier(.22,.9,.28,1)';
const FORWARD_MS = 380;
const BACK_MS = 300;
const RETURN_MS = 240;
const SHEET_OUT_MS = 260;
/** 後ろの画面のずれと暗さ */
const BEHIND = -24;
const DIM = 0.28;

const NARROW = matchMedia('(max-width: 799px)');
const CALM = matchMedia('(prefers-reduced-motion: reduce)');
const isSupported =
  CSS.supports('overflow', 'clip') &&
  'inert' in HTMLElement.prototype &&
  'animate' in HTMLElement.prototype;

export const isCalm = (): boolean => CALM.matches || !isSupported;
/** 一覧と詳細が並ぶ幅と、タブが左にある幅では、滑らせない */
const slides = (): boolean => NARROW.matches && !isCalm();
export const isNarrow = (): boolean => NARROW.matches;

/** iPhone と iPad は、左の端から払う「戻る」を OS が受け持ち、動きも OS が付ける */
export const isApple = ['iphone', 'ipad'].includes(deviceLabel());

const isTop = (path: string) => isTopPath(path) || path === '/settings';

/** 先の画面を開いたリンク。同じ記録へのリンクが並ぶことがあるので、何番目かも持つ */
interface Opened {
  readonly to: string;
  readonly index: number;
}
interface Left {
  readonly shot: Snapshot;
  readonly opened: Opened | null;
}
interface Pending {
  readonly way: 'forward' | 'back';
  readonly shot: Snapshot;
  /** 去る画面の絵のあった所 */
  readonly picture: DOMRect | null;
  readonly opened: Opened | null;
  /** 指で動かした割合。ここから続ける */
  readonly from: number;
}

let trail: ReturnType<typeof createTrail<Left>> | null = null;

let pending: Pending | null = null;
/** いま動いているものの片付け */
let clean: (() => void) | null = null;
/** 指で動かしている割合。動かしていなければ null */
let held: number | null = null;
/** 縦の位置。`popstate` が届いたときには、もう変わっていることがある */
let scroll = 0;
/** OS が動きを付けて移ってきた。シートも、上がる動きをしない */
let isMovedByOs = false;

/** 途中のものを片付けて、いまの画面をそのまま見せる */
export function finish(): void {
  held = null;
  const run = clean;
  clean = null;
  run?.();
}

/** ログインした後の画面がある間だけ、道を控える。残した写しも、ログアウトで一緒に捨てる */
export function watchStage(): () => void {
  trail = createTrail<Left>(isTop, window.location.pathname);
  const remember = () => {
    scroll = window.scrollY;
  };
  remember();
  window.addEventListener('scroll', remember, { passive: true });
  NARROW.addEventListener('change', finish);
  CALM.addEventListener('change', finish);
  return () => {
    window.removeEventListener('scroll', remember);
    NARROW.removeEventListener('change', finish);
    CALM.removeEventListener('change', finish);
    finish();
    pending = null;
    trail = null;
  };
}

/** 前の画面の写しを捨てる。もう見せてはいけないものが、写っていることがある */
export function forget(): void {
  trail?.forget();
}

/**
 * 場所が変わる直前か (`goTo`)、変わった直後 (`popstate`) で、まだ前の画面が出ている間に呼ぶ
 * @param isBack 戻るつもりで移る
 * @param byOs 動きを OS が付けた
 * @returns 縦の位置を変えずに、上にシートを重ねるなら true
 */
export function leave(
  to: string,
  change: Change,
  {
    isBack = false,
    byOs = false,
    link = null,
  }: { isBack?: boolean; byOs?: boolean; link?: Element | null } = {},
): boolean {
  const home = homeOf();
  const sheet = openSheet();
  const opens = to === NEW_RECORD_PATH && NARROW.matches && HAS_MODAL;
  const seen = change === 'pop' ? scroll : window.scrollY;
  const from = held ?? 0;
  const way = trail?.move(to, change, isBack) ?? 'none';
  isMovedByOs = byOs;
  pending = null;
  if (!home || !slides() || byOs || (way === 'none' && !opens && !sheet)) {
    finish();
    return opens;
  }
  if (sheet) {
    finish();
    sink(sheet);
    return opens;
  }
  const opened = change === 'push' ? openedOf(home, to, link) : (trail?.left()?.opened ?? null);
  const picture = pictureIn(
    change === 'push' ? opened && linkOf(home, opened) : home.querySelector('.product-picture'),
  );
  const place = picture?.getBoundingClientRect() ?? null;
  const mark = picture && markOf(picture);
  mark?.setAttribute(`data-${FLYING}`, '');
  const shot = takeSnapshot(home, seen);
  mark?.removeAttribute(`data-${FLYING}`);
  finish();
  if (change === 'push') trail?.leave({ shot, opened });
  if (way !== 'none' && !opens) pending = { way, shot, picture: place, opened, from };
  return opens;
}

/** 新しい画面ができて、まだ描かれていないときに呼ぶ */
export function arrive(): void {
  const next = pending;
  pending = null;
  const home = homeOf();
  if (!next || !home || !slides()) return;
  if (next.way === 'forward') slideIn(home, next);
  else slideOut(home, next);
}

/** 場所を変えずに、先の画面へ進む */
export function slideTo(change: () => void): void {
  const home = homeOf();
  const shot = slides() && home ? takeSnapshot(home, window.scrollY) : null;
  finish();
  pending = shot && { way: 'forward', shot, picture: null, opened: null, from: 0 };
  flushSync(change);
  window.scrollTo(0, 0);
  arrive();
}

/* 滑らせる */

interface Scene {
  readonly layer: HTMLElement;
  readonly dim: HTMLElement;
  /** 本物の画面のうち、一緒に動くもの */
  readonly live: readonly HTMLElement[];
  readonly animate: (
    element: Element,
    from: Keyframe,
    to: Keyframe,
    ms: number,
    easing?: string,
  ) => void;
  /** 終わったときか、途中でやめたときに片付けるもの */
  readonly after: (work: () => void) => void;
  /** 動かし終わったら片付ける */
  readonly end: () => void;
}

function open(home: HTMLElement, way: 'forward' | 'back', hadTabs: boolean): Scene {
  finish();
  const layer = document.createElement('div');
  layer.className = 'motion-layer';
  layer.inert = true;
  layer.setAttribute('aria-hidden', 'true');
  const dim = document.createElement('div');
  dim.className = 'motion-dim';
  const animations: Animation[] = [];
  const works: (() => void)[] = [];
  const tabs = tabsOf(home);
  const stays = tabs !== null && hadTabs;
  const content = home.querySelector<HTMLElement>(':scope > .home-content');
  home.dataset.motion = way;
  home.toggleAttribute('data-tabs-stay', stays);
  document.body.append(layer);
  const close = () => {
    for (const animation of animations) animation.cancel();
    layer.remove();
    delete home.dataset.motion;
    home.removeAttribute('data-tabs-stay');
    for (const work of works) work();
  };
  clean = close;
  return {
    layer,
    dim,
    live: [content, stays ? null : tabs].filter((element) => element !== null),
    animate: (element, from, to, ms, easing = EASE) => {
      animations.push(element.animate([from, to], { duration: ms, easing, fill: 'both' }));
    },
    after: (work) => {
      works.push(work);
    },
    end: () => {
      void Promise.all(animations.map(({ finished }) => finished)).then(
        () => {
          if (clean === close) finish();
        },
        // 途中でやめた。片付けは、やめた側がする
        () => undefined,
      );
    },
  };
}

const across = (percent: number): Keyframe => ({ transform: `translateX(${String(percent)}%)` });

function slideIn(home: HTMLElement, { shot, picture }: Pending): void {
  const scene = open(home, 'forward', shot.hasTabs);
  const { layer, dim, live, animate } = scene;
  layer.append(shot.view, dim);
  shot.settle();
  const large = pictureIn(home.querySelector('.product-picture'));
  if (picture && large) fly(scene, large, picture, large.getBoundingClientRect(), FORWARD_MS);
  for (const element of live) animate(element, across(100), across(0), FORWARD_MS);
  animate(shot.view, across(0), across(BEHIND), FORWARD_MS);
  animate(dim, { opacity: 0 }, { opacity: DIM }, FORWARD_MS);
  scene.end();
}

function slideOut(home: HTMLElement, { shot, picture, opened, from }: Pending): void {
  const scene = open(home, 'back', shot.hasTabs);
  const { layer, dim, live, animate } = scene;
  layer.append(dim, shot.view);
  shot.settle();
  shot.view.style.transform = `translateX(${String(from * 100)}%)`;
  // 縦の位置は、このすぐ後にブラウザが戻す。写しがおおっている間に待つ
  const frame = requestAnimationFrame(() => {
    const ms = BACK_MS * (1 - from * 0.5);
    const small = opened && pictureIn(linkOf(home, opened));
    if (picture && small) fly(scene, small, picture, small.getBoundingClientRect(), ms);
    for (const element of live) animate(element, across(BEHIND * (1 - from)), across(0), ms);
    animate(shot.view, across(from * 100), across(100), ms);
    animate(dim, { opacity: DIM * (1 - from) }, { opacity: 0 }, ms);
    scene.end();
  });
  scene.after(() => {
    cancelAnimationFrame(frame);
  });
}

/** 行の絵と、詳しい画面の帯の絵の間を動かす。動かすのは写しで、本物は着くまで隠す */
function fly(scene: Scene, target: Element, from: DOMRect, to: DOMRect, ms: number): void {
  if (!isSeen(from) || !isSeen(to)) return;
  const box = document.createElement('div');
  box.className = 'motion-fly';
  box.inert = true;
  box.setAttribute('aria-hidden', 'true');
  // 小さくするほうが、粗く見えない
  const base = from.width > to.width ? from : to;
  Object.assign(box.style, {
    left: `${String(base.left)}px`,
    top: `${String(base.top)}px`,
    width: `${String(base.width)}px`,
    height: `${String(base.height)}px`,
  });
  const picture = copy(target) as HTMLElement | SVGElement;
  Object.assign(picture.style, { width: '100%', height: '100%', opacity: '1' });
  box.append(picture);
  const mark = markOf(target);
  mark.setAttribute(`data-${FLYING}`, '');
  document.body.append(box);
  scene.after(() => {
    box.remove();
    mark.removeAttribute(`data-${FLYING}`);
  });
  const at = (place: DOMRect): Keyframe => {
    const x = place.left + place.width / 2 - (base.left + base.width / 2);
    const y = place.top + place.height / 2 - (base.top + base.height / 2);
    const scale = Math.min(place.width / base.width, place.height / base.height);
    return {
      transform: `translate(${String(x)}px, ${String(y)}px) scale(${String(scale)})`,
    };
  };
  scene.animate(box, at(from), at(to), ms);
}

const isSeen = ({ width, top, bottom }: DOMRect) =>
  width > 0 && bottom > 0 && top < window.innerHeight;

const pictureIn = (box: Element | null) =>
  box?.querySelector<HTMLElement | SVGElement>('.photo, .picture, .large-photo') ?? null;

/** 帯の絵は、動いている間に大きな写真に替わることがあるので、枠に印を付ける */
const markOf = (picture: Element): Element => picture.closest('.product-picture') ?? picture;

const linksTo = (home: HTMLElement, to: string) =>
  home.querySelectorAll(`a[href="${CSS.escape(to)}"]`);
const linkOf = (home: HTMLElement, { to, index }: Opened): Element | null => {
  const links = linksTo(home, to);
  return links[index] ?? links[0] ?? null;
};
const openedOf = (home: HTMLElement, to: string, link: Element | null): Opened | null => {
  const index = link ? [...linksTo(home, to)].indexOf(link) : -1;
  return index < 0 ? null : { to, index };
};

/* 左の端から払って戻る */

/** 後ろに前の画面を出す。残っていなければ、何もない地を出す */
export function hold(): void {
  finish();
  const home = homeOf();
  if (!home || !slides()) {
    held = 0;
    return;
  }
  const before = trail?.before()?.shot ?? null;
  const scene = open(home, 'forward', before?.hasTabs ?? tabsOf(home) !== null);
  const behind = before?.view ?? null;
  if (behind) scene.layer.append(behind);
  scene.layer.append(scene.dim);
  behind?.querySelector(`[data-${FLYING}]`)?.removeAttribute(`data-${FLYING}`);
  before?.settle();
  dragged = { scene, behind };
  scene.after(() => {
    for (const element of [...scene.live, behind]) element?.style.removeProperty('transform');
    dragged = null;
  });
  held = 0;
  drag(0);
}

/** 指で動かしたまま、まだどこへも移っていない。`finish` で片付いたら、同じ指では動かし直さない */
export const isHeld = (): boolean => held !== null;

let dragged: { readonly scene: Scene; readonly behind: HTMLElement | null } | null = null;

/** @param part 画面の幅に対する、指の動いた割合 */
export function drag(part: number): void {
  if (held === null) return;
  held = Math.min(1, Math.max(0, part));
  if (!dragged) return;
  const { scene, behind } = dragged;
  for (const element of scene.live) element.style.transform = `translateX(${String(held * 100)}%)`;
  if (behind) behind.style.transform = `translateX(${String(BEHIND * (1 - held))}%)`;
  scene.dim.style.opacity = String(DIM * (1 - held));
}

/** やめて、元の位置へ戻す */
export function release(): void {
  const from = held ?? 0;
  held = null;
  if (!dragged) return;
  const { scene, behind } = dragged;
  for (const element of scene.live) {
    scene.animate(element, across(from * 100), across(0), RETURN_MS);
  }
  if (behind) scene.animate(behind, across(BEHIND * (1 - from)), across(BEHIND), RETURN_MS);
  scene.animate(scene.dim, { opacity: DIM * (1 - from) }, { opacity: DIM }, RETURN_MS);
  scene.end();
}

/* シート */

const SHADE = 0.45;
const partsOf = (dialog: HTMLElement) => ({
  sheet: dialog.querySelector<HTMLElement>('.sheet'),
  shade: dialog.querySelector<HTMLElement>('.sheet-shade'),
});

export function rise(dialog: HTMLElement): void {
  const { sheet, shade } = partsOf(dialog);
  if (!slides() || isMovedByOs) return;
  sheet?.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], {
    duration: FORWARD_MS,
    easing: EASE,
  });
  shade?.animate([{ opacity: 0 }, { opacity: SHADE }], { duration: FORWARD_MS, easing: EASE });
}

/** 指で下げた分だけ、シートを下げる */
export function lower(dialog: HTMLElement, px: number): void {
  const { sheet, shade } = partsOf(dialog);
  if (!sheet || !shade || !slides()) return;
  for (const element of [sheet, shade]) {
    element.getAnimations().forEach((animation) => {
      animation.cancel();
    });
  }
  sheet.style.transform = `translateY(${String(px)}px)`;
  shade.style.opacity = String(SHADE * (1 - Math.min(1, px / sheet.offsetHeight)));
}

/** 指を離したので、元の高さへ戻す */
export function raise(dialog: HTMLElement): void {
  const { sheet, shade } = partsOf(dialog);
  for (const [element, property] of [
    [sheet, 'transform'],
    [shade, 'opacity'],
  ] as const) {
    if (!element) continue;
    const from = element.style[property];
    element.style.removeProperty(property);
    if (from !== '' && slides()) {
      element.animate([{ [property]: from }, {}], { duration: RETURN_MS, easing: EASE });
    }
  }
}

/** 閉じたシートの写しを、いまの高さから下へしまう */
function sink(dialog: HTMLElement): void {
  const { sheet, shade } = partsOf(dialog);
  const home = homeOf();
  if (!sheet || !shade || !home) return;
  const from = getComputedStyle(sheet).transform;
  const dark = getComputedStyle(shade).opacity;
  const scene = open(home, 'back', false);
  home.dataset.motion = 'sheet';
  const { layer, animate } = scene;
  layer.classList.add('motion-over');
  const box = copySheet(dialog);
  layer.append(box);
  const copied = partsOf(box);
  if (copied.sheet) {
    const start = from === 'none' ? 'translateY(0)' : from;
    animate(copied.sheet, { transform: start }, { transform: 'translateY(100%)' }, SHEET_OUT_MS);
  }
  if (copied.shade) animate(copied.shade, { opacity: dark }, { opacity: 0 }, RETURN_MS);
  scene.end();
}
