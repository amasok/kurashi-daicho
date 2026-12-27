import type { Bytes } from '@torisetsu/crypto';
import { type CSSProperties, type PointerEvent, useEffect, useState } from 'react';
import {
  type Area,
  areaOf,
  type Corner,
  moveCorner,
  nextTurn,
  type PhotoEdit,
  PhotoError,
  type PhotoPort,
  type PhotoProblem,
  toPhoto,
  toScreen,
  type Turns,
  UNEDITED,
} from '../application/photo.ts';
import { Jpeg } from './jpeg.tsx';
import { PHOTO_PROBLEMS } from './messages.ts';
import { BackBar, Heading } from './parts.tsx';

/** 画面に出すだけなので、小さく作る (長い辺の画素) */
const PREVIEW_SIDE = 1280;
/** なぞった所の周りに足す、指の太さの半分 (画面の px) */
const FINGER = 10;
/** 矢印キーで角を動かす幅 */
const KEY_STEP = 0.02;
const CORNERS: Record<Corner, string> = {
  'top-left': '左上',
  'top-right': '右上',
  'bottom-left': '左下',
  'bottom-right': '右下',
};
const ARROWS: Partial<Record<string, readonly [x: number, y: number]>> = {
  ArrowLeft: [-KEY_STEP, 0],
  ArrowRight: [KEY_STEP, 0],
  ArrowUp: [0, -KEY_STEP],
  ArrowDown: [0, KEY_STEP],
};

interface Point {
  readonly x: number;
  readonly y: number;
}

/** 触っている間の動き。離したら、編集に入れる */
type Drag =
  | { readonly kind: 'crop'; readonly corner: Corner; readonly area: Area }
  | { readonly kind: 'cover'; readonly points: readonly Point[]; readonly margin: Point };

/** 切り抜く、隠す、回す。元の写真は変えず、「この写真を使う」で画素から作り直す */
export function PhotoEditor({
  photos,
  source,
  start,
  onBack,
  onDone,
}: {
  photos: PhotoPort;
  source: Blob;
  start: PhotoEdit;
  onBack: () => void;
  onDone: (edit: PhotoEdit) => Promise<void>;
}) {
  /** 最後のものが、いまの編集 */
  const [steps, setSteps] = useState<readonly [PhotoEdit, ...PhotoEdit[]]>([start]);
  const [mode, setMode] = useState<'crop' | 'cover'>('cover');
  const [drag, setDrag] = useState<Drag | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<PhotoProblem | null>(null);
  const edit = steps.at(-1) ?? start;
  const { turns } = edit;
  const [preview, previewProblem] = usePreview(photos, source, turns);
  const crop = toScreen(edit.crop, turns);
  const problem = failed ?? previewProblem;

  const push = (part: Partial<PhotoEdit>) => {
    setSteps([...steps, { ...edit, ...part }] as unknown as typeof steps);
  };
  /** 見えている四角を、元の写真の四角にして残す */
  const toSource = (area: Area): Area =>
    areaOf([
      toPhoto({ x: area.left, y: area.top }, turns),
      toPhoto({ x: area.right, y: area.bottom }, turns),
    ]);

  const pointOf = ({ currentTarget, clientX, clientY }: PointerEvent): Point => {
    const { left, top, width, height } = currentTarget.getBoundingClientRect();
    return { x: (clientX - left) / width, y: (clientY - top) / height };
  };
  const down = (event: PointerEvent) => {
    if (!event.isPrimary || !preview || saving) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = pointOf(event);
    if (mode === 'crop') {
      const corner = nearestCorner(crop, point);
      setDrag({ kind: 'crop', corner, area: moveCorner(crop, corner, point) });
    } else {
      const { width, height } = event.currentTarget.getBoundingClientRect();
      setDrag({
        kind: 'cover',
        points: [point],
        margin: { x: FINGER / width, y: FINGER / height },
      });
    }
  };
  const move = (event: PointerEvent) => {
    if (!drag || !event.isPrimary) return;
    const point = pointOf(event);
    setDrag(
      drag.kind === 'crop'
        ? { ...drag, area: moveCorner(drag.area, drag.corner, point) }
        : { ...drag, points: [...drag.points, point] },
    );
  };
  const up = () => {
    if (drag?.kind === 'crop') push({ crop: toSource(drag.area) });
    if (drag?.kind === 'cover') {
      push({ covers: [...edit.covers, toSource(areaOf(drag.points, drag.margin))] });
    }
    setDrag(null);
  };
  const cancel = () => {
    setDrag(null);
  };
  const submit = async () => {
    if (saving || !preview) return;
    setSaving(true);
    setFailed(null);
    try {
      await onDone(edit);
    } catch (error) {
      setSaving(false);
      setFailed(error instanceof PhotoError ? error.problem : 'broken');
    }
  };

  const shownCrop = drag?.kind === 'crop' ? drag.area : crop;
  const covers = [
    ...edit.covers.map((cover) => toScreen(cover, turns)),
    ...(drag?.kind === 'cover' ? [areaOf(drag.points, drag.margin)] : []),
  ];
  return (
    <>
      <BackBar title={<Heading>切り抜く、隠す</Heading>} onBack={onBack} />
      <main className="photo-form photo-editor">
        <div className="stage">
          {preview ? (
            <div
              className="canvas"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={cancel}
            >
              <Jpeg bytes={preview} alt="編集している写真" />
              <div className="covers">
                {covers.map((cover, index) => (
                  <span key={index} className="cover-box" style={boxOf(cover)} />
                ))}
                <span className="crop" style={boxOf(shownCrop)} />
              </div>
              {(Object.keys(CORNERS) as Corner[]).map((corner) => (
                <button
                  key={corner}
                  type="button"
                  className="corner"
                  data-corner={corner}
                  aria-label={`${CORNERS[corner]}の角`}
                  style={cornerOf(shownCrop, corner)}
                  onKeyDown={(event) => {
                    const step = ARROWS[event.key];
                    if (!step) return;
                    event.preventDefault();
                    const [x, y] = step;
                    const [top, left] = corner.split('-') as ['top' | 'bottom', 'left' | 'right'];
                    const moved = moveCorner(crop, corner, { x: crop[left] + x, y: crop[top] + y });
                    push({ crop: toSource(moved) });
                  }}
                />
              ))}
            </div>
          ) : (
            <p role="status" className="note">
              {problem ? PHOTO_PROBLEMS[problem] : '写真を開いています。'}
            </p>
          )}
        </div>
        <div className="column screen">
          <div className="tools">
            {(['crop', 'cover'] as const).map((tool) => (
              <button
                key={tool}
                type="button"
                className="button"
                aria-pressed={mode === tool}
                onClick={() => {
                  setMode(tool);
                }}
              >
                {tool === 'crop' ? '切り抜く' : '隠す'}
              </button>
            ))}
            <button
              type="button"
              className="button"
              onClick={() => {
                if (!saving) push({ turns: nextTurn(turns) });
              }}
            >
              回す
            </button>
            <button
              type="button"
              className="button"
              aria-disabled={steps.length === 1}
              onClick={() => {
                const [first, ...rest] = steps;
                if (rest.length > 0) setSteps([first, ...rest.slice(0, -1)]);
              }}
            >
              1 つ戻す
            </button>
          </div>
          <p className="text">
            {mode === 'crop'
              ? '残したい所に合わせて、赤い角を動かしてください。'
              : '隠したい所を、指でなぞってください。'}
          </p>
          <div className="stack push-down">
            <div role="alert">
              {preview && problem && <p className="problem">{PHOTO_PROBLEMS[problem]}</p>}
            </div>
            <p className="aside">保存すると、隠した所は元に戻せません。</p>
            <button
              type="button"
              className="button button-main"
              aria-disabled={saving || !preview}
              onClick={() => void submit()}
            >
              この写真を使う
            </button>
          </div>
        </div>
      </main>
    </>
  );
}

/** 向きだけを直した、画面に出すための写真 */
function usePreview(
  photos: PhotoPort,
  source: Blob,
  turns: Turns,
): [Bytes | null, PhotoProblem | null] {
  const [made, setMade] = useState<{ turns: Turns; bytes: Bytes } | null>(null);
  const [problem, setProblem] = useState<PhotoProblem | null>(null);
  useEffect(() => {
    let stale = false;
    photos.render(source, { ...UNEDITED, turns }, PREVIEW_SIDE).then(
      (bytes) => {
        if (!stale) setMade({ turns, bytes });
      },
      (error: unknown) => {
        if (!stale) setProblem(error instanceof PhotoError ? error.problem : 'broken');
      },
    );
    return () => {
      stale = true;
    };
  }, [photos, source, turns]);
  // 向きが違う写真の上に、四角を重ねない
  return [made?.turns === turns ? made.bytes : null, problem];
}

function nearestCorner(area: Area, { x, y }: Point): Corner {
  const vertical = Math.abs(y - area.top) < Math.abs(y - area.bottom) ? 'top' : 'bottom';
  const horizontal = Math.abs(x - area.left) < Math.abs(x - area.right) ? 'left' : 'right';
  return `${vertical}-${horizontal}`;
}

const percent = (value: number) => `${String(value * 100)}%`;

const boxOf = ({ left, top, right, bottom }: Area): CSSProperties => ({
  left: percent(left),
  top: percent(top),
  width: percent(right - left),
  height: percent(bottom - top),
});

const cornerOf = (area: Area, corner: Corner): CSSProperties => ({
  left: percent(corner.endsWith('left') ? area.left : area.right),
  top: percent(corner.startsWith('top') ? area.top : area.bottom),
});
