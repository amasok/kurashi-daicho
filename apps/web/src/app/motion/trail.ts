/** 画面の移り方。`none` は動かさない */
export type Way = 'forward' | 'back' | 'none';
export type Change = 'push' | 'replace' | 'pop';

interface Step<Left> {
  readonly path: string;
  /** この画面に、どう移ってきたか */
  readonly way: Way;
  /** この画面から先へ進んだときに残したもの */
  left: Left | null;
}

const REVERSED = { forward: 'back', back: 'forward', none: 'none' } as const;
/** 残しておく、前の画面の数 */
const KEPT = 6;

/**
 * 移ってきた道の控え。進むのか戻るのかを決めるためだけに使う。
 * 履歴そのものには何も足さないので、読み直した後など、分からないときは `none` にする
 */
export function createTrail<Left>(isTop: (path: string) => boolean, start: string) {
  let steps: Step<Left>[] = [{ path: start, way: 'none', left: null }];
  let at = 0;
  const current = () => steps[at] as Step<Left>;

  /**
   * @param isBack 戻るつもりで移る。履歴の上では、進んでいても、差し替えていてもよい
   * @returns 動かす向き
   */
  function move(path: string, change: Change, isBack = false): Way {
    const { path: before, way } = current();
    if (change === 'push') {
      const next = isBack ? 'back' : isTop(path) ? 'none' : 'forward';
      steps = [...steps.slice(0, at + 1), { path, way: next, left: null }];
      at += 1;
      const old = steps[at - 1 - KEPT];
      if (old) old.left = null;
      return next;
    }
    if (change === 'replace') {
      steps[at] = { path, way, left: null };
      if (path === before) return 'none';
      const rises = (isTop(path) && !isTop(before)) || before.startsWith(`${path}/`);
      return isBack || rises ? 'back' : 'none';
    }
    if (steps[at - 1]?.path === path) {
      at -= 1;
      return path === before ? 'none' : REVERSED[way];
    }
    if (steps[at + 1]?.path === path) {
      at += 1;
      return path === before ? 'none' : current().way;
    }
    steps = [{ path, way: 'none', left: null }];
    at = 0;
    return isBack && path !== before && !(isTop(path) && isTop(before)) ? 'back' : 'none';
  }

  return {
    move,
    /** 進んだ後で、前の画面に残す */
    leave: (left: Left) => {
      const before = steps[at - 1];
      if (before) before.left = left;
    },
    /** 1 つ前の画面が残したもの。同じ道なら、戻っても画面は変わらないので、使わない */
    before: () => {
      const before = steps[at - 1];
      return before && before.path !== current().path ? before.left : null;
    },
    /** 残したものを、すべて捨てる */
    forget: () => {
      for (const step of steps) step.left = null;
    },
    /** いまの画面が、前に残したもの */
    left: () => current().left,
  };
}
