import type { Bytes } from '@torisetsu/crypto';

/** 写真の中の四角。写真全体を 1 とし、向きを直す前の写真で測る */
export interface Area {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** 右へ 90 度回した回数 */
export type Turns = 0 | 1 | 2 | 3;

/** 写真に焼き込むもの */
export interface PhotoEdit {
  readonly turns: Turns;
  readonly crop: Area;
  /** 塗りつぶす所 */
  readonly covers: readonly Area[];
}

export type PhotoProblem =
  /** 写真ではないか、受け付けない形式 */
  | 'unsupported'
  /** このブラウザでは開けない HEIC */
  | 'heic'
  /** 画素数かファイルが大きすぎる */
  | 'too-large'
  | 'broken';

export class PhotoError extends Error {
  readonly problem: PhotoProblem;

  constructor(problem: PhotoProblem) {
    super(problem);
    this.name = 'PhotoError';
    this.problem = problem;
  }
}

/** 写真を画素から作り直す。失敗はすべて PhotoError。使った画像とキャンバスは、毎回すぐに放す */
export interface PhotoPort {
  /**
   * 向き・切り抜き・塗りつぶしを焼き込んだ JPEG を作る。元の写真の情報と、隠した画素は入らない
   * @param longSide 長い辺の上限 (画素)。小さい写真を大きくはしない
   */
  render(photo: Blob, edit: PhotoEdit, longSide: number): Promise<Bytes>;
  /** 一覧に出す、小さな JPEG を作る */
  thumbnail(photo: Bytes): Promise<Bytes>;
}

/** 保存する写真の、長い辺の上限 (画素) */
export const LONG_SIDE = 2560;
/** 一覧に出す絵の、長い辺の上限 (画素) */
export const THUMBNAIL_SIDE = 128;
/** 切り抜いた後の、短いほうの辺の下限。これより小さくすると、掴めなくなる */
const MIN_CROP = 0.05;

export const WHOLE: Area = { left: 0, top: 0, right: 1, bottom: 1 };
export const UNEDITED: PhotoEdit = { turns: 0, crop: WHOLE, covers: [] };

export const nextTurn = (turns: Turns): Turns => ((turns + 1) % 4) as Turns;

interface Point {
  readonly x: number;
  readonly y: number;
}

/** 回して見せている写真の上の点を、元の写真の点にする */
export function toPhoto({ x, y }: Point, turns: Turns): Point {
  switch (turns) {
    case 0:
      return { x, y };
    case 1:
      return { x: y, y: 1 - x };
    case 2:
      return { x: 1 - x, y: 1 - y };
    case 3:
      return { x: 1 - y, y: x };
  }
}

/** 元の写真の四角を、回して見せている写真の四角にする */
export function toScreen(area: Area, turns: Turns): Area {
  const back = ((4 - turns) % 4) as Turns;
  return areaOf([
    toPhoto({ x: area.left, y: area.top }, back),
    toPhoto({ x: area.right, y: area.bottom }, back),
  ]);
}

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/** 点をすべて囲む四角。写真の外には出さない */
export function areaOf(points: readonly Point[], margin: Point = { x: 0, y: 0 }): Area {
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  return {
    left: clamp(Math.min(...xs) - margin.x),
    top: clamp(Math.min(...ys) - margin.y),
    right: clamp(Math.max(...xs) + margin.x),
    bottom: clamp(Math.max(...ys) + margin.y),
  };
}

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** 見えている四角の角を動かす。反対の角は越えない */
export function moveCorner(area: Area, corner: Corner, { x, y }: Point): Area {
  const [isTop, isLeft] = [corner.startsWith('top'), corner.endsWith('left')];
  return {
    left: isLeft ? Math.min(clamp(x), area.right - MIN_CROP) : area.left,
    right: isLeft ? area.right : Math.max(clamp(x), area.left + MIN_CROP),
    top: isTop ? Math.min(clamp(y), area.bottom - MIN_CROP) : area.top,
    bottom: isTop ? area.bottom : Math.max(clamp(y), area.top + MIN_CROP),
  };
}

/** 隠す所を足すときの、真ん中の四角 */
export const CENTER: Area = { left: 0.4, top: 0.4, right: 0.6, bottom: 0.6 };

/** 四角を、大きさを変えずに動かす。写真の端で止める */
export function moveArea(area: Area, { x, y }: Point): Area {
  const [dx, dy] = [
    Math.min(1 - area.right, Math.max(-area.left, x)),
    Math.min(1 - area.bottom, Math.max(-area.top, y)),
  ];
  return {
    left: area.left + dx,
    right: area.right + dx,
    top: area.top + dy,
    bottom: area.bottom + dy,
  };
}

/** 画素で測った四角 */
export interface PixelArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 縮めるときに混ざる隣の画素の分だけ、塗る所を広げる */
const BLEED = 3;

/**
 * 焼き込む所を、画素で決める。切り抜きは内側へ、塗りつぶしは外側へ丸め、境目に元の画素を残さない
 * @param longSide できあがりの長い辺の上限
 */
export function layOut(
  photo: { readonly width: number; readonly height: number },
  { crop, covers }: PhotoEdit,
  longSide: number,
): {
  readonly source: PixelArea;
  readonly size: { width: number; height: number };
  readonly covers: PixelArea[];
} {
  const { width, height } = photo;
  const [x, y] = [Math.ceil(crop.left * width), Math.ceil(crop.top * height)];
  const source = {
    x: Math.min(x, width - 1),
    y: Math.min(y, height - 1),
    width: Math.max(1, Math.floor(crop.right * width) - x),
    height: Math.max(1, Math.floor(crop.bottom * height) - y),
  };
  const scale = Math.min(1, longSide / Math.max(source.width, source.height));
  const size = {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale)),
  };
  const [scaleX, scaleY] = [size.width / source.width, size.height / source.height];
  return {
    source,
    size,
    covers: covers.flatMap((cover) => {
      const left = Math.floor((cover.left * width - source.x) * scaleX) - BLEED;
      const top = Math.floor((cover.top * height - source.y) * scaleY) - BLEED;
      const right = Math.ceil((cover.right * width - source.x) * scaleX) + BLEED;
      const bottom = Math.ceil((cover.bottom * height - source.y) * scaleY) + BLEED;
      const [l, t] = [Math.max(0, left), Math.max(0, top)];
      const [r, b] = [Math.min(size.width, right), Math.min(size.height, bottom)];
      // 切り抜いた外にある
      return r <= l || b <= t ? [] : [{ x: l, y: t, width: r - l, height: b - t }];
    }),
  };
}
