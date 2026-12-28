// 去る画面の写し。React が消した後も、滑り終わるまで見せるために使う。押すことも、読み上げることもできない

/** 写しに要らないか、2 つあると本物に障る属性。`name` が残ると、本物のラジオボタンの選択が外れる */
const DROPPED = ['id', 'name', 'for', 'role', 'autofocus', 'aria-live'];
/** 中身を写さないもの。`iframe` は、写すと読み込みが始まる */
const EMPTY = 'iframe, dialog, video, script';
/** 一覧がこれより長ければ、見えている行だけを写す */
const LONG_LIST = 30;

/** 隠しておく印。別の所で、同じ絵を動かしている間だけ付ける */
export const FLYING = 'flying';

export interface Snapshot {
  readonly view: HTMLElement;
  /** 画面と同じ位置まで送る。文書に入れてからでないと効かない */
  readonly settle: () => void;
  readonly hasTabs: boolean;
}

export const homeOf = (): HTMLElement | null => document.querySelector('#root > .home');
export const openSheet = (): HTMLElement | null =>
  document.querySelector('#root dialog.sheet-dialog[open]');

export function tabsOf(home: HTMLElement): HTMLElement | null {
  const tabs = home.querySelector<HTMLElement>(':scope > .tabs');
  return tabs && getComputedStyle(tabs).display !== 'none' ? tabs : null;
}

/**
 * いまの画面を写す
 * @param scroll 見ていた縦の位置。`popstate` では、ブラウザが先に戻していることがある
 */
export function takeSnapshot(home: HTMLElement, scroll: number): Snapshot {
  const view = document.createElement('div');
  view.className = 'motion-view';
  const page = document.createElement('div');
  page.className = 'motion-page';
  const shift = window.scrollY - scroll;
  page.append(copy(home, { top: -shift, bottom: window.innerHeight - shift }));
  // 指で動かしている途中でも、写しは元の位置から始める
  for (const part of page.querySelectorAll<HTMLElement>('.home-content, .tabs')) {
    part.style.removeProperty('transform');
  }
  view.append(page);
  const sheet = openSheet();
  if (sheet) view.append(copySheet(sheet));
  const filters = [...home.querySelectorAll('.filter')].map(({ scrollLeft }) => scrollLeft);
  return {
    view,
    hasTabs: tabsOf(home) !== null,
    settle: () => {
      page.scrollTop = scroll;
      page.querySelectorAll('.filter').forEach((filter, index) => {
        filter.scrollLeft = filters[index] ?? 0;
      });
    },
  };
}

export function copySheet(sheet: HTMLElement): HTMLElement {
  const box = document.createElement('div');
  box.className = 'sheet-dialog';
  box.append(...[...sheet.childNodes].map((node) => copy(node)));
  return box;
}

interface Span {
  readonly top: number;
  readonly bottom: number;
}
const EVERYTHING: Span = { top: -Infinity, bottom: Infinity };

export function copy<T extends Node>(node: T, seen: Span = EVERYTHING): T {
  const copied = node.cloneNode(false) as T;
  if (!(node instanceof Element) || !(copied instanceof Element)) return copied;
  for (const name of DROPPED) copied.removeAttribute(name);
  if (node.matches(EMPTY)) {
    return document.createElement('div') as unknown as T;
  }
  const children =
    node.matches('.items') && node.childElementCount > LONG_LIST && seen !== EVERYTHING
      ? copyRows(node, seen)
      : [...node.childNodes].map((child) => copy(child, seen));
  copied.append(...children);
  if (node instanceof HTMLSelectElement && copied instanceof HTMLSelectElement) {
    copied.selectedIndex = node.selectedIndex;
  }
  return copied;
}

/** 見えない行は、同じ高さの空きにする。数千行あっても、開くのを待たせない */
function copyRows(list: Element, { top, bottom }: Span): Node[] {
  const rows = [...list.children];
  const margin = bottom - top;
  const first = firstAt(rows, (row) => row.getBoundingClientRect().bottom > top - margin);
  const last = firstAt(rows, (row) => row.getBoundingClientRect().top > bottom + margin);
  const space = (from: number, to: number): Node[] => {
    const [start, end] = [rows[from], rows[to - 1]];
    if (from >= to || !start || !end) return [];
    const gap = document.createElement('li');
    const height = end.getBoundingClientRect().bottom - start.getBoundingClientRect().top;
    gap.style.height = `${String(height)}px`;
    return [gap];
  };
  return [
    ...space(0, first),
    ...rows.slice(first, last).map((row) => copy(row)),
    ...space(last, rows.length),
  ];
}

/** 上から並ぶ行の中で、はじめて当てはまるもの。なければ行の数 */
function firstAt(rows: readonly Element[], matches: (row: Element) => boolean): number {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const row = rows[middle];
    if (row && matches(row)) high = middle;
    else low = middle + 1;
  }
  return low;
}
