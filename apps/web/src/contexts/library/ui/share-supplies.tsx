import { isVisible, oneLine } from '@torisetsu/domain/library';
import { useId, useRef, useState } from 'react';
import type { SoonRow } from '../application/lists.ts';
import { calledName } from './messages.ts';

/** そろそろ買うものを、端末の「共有」で送るところ */
const TEXTS = {
  about: '送るのは、印を付けたものの名前だけです。',
  empty: '送るものに、1 つ以上印を付けてください。',
  unshared: '共有できませんでした。「コピー」を押して、送りたい所に貼り付けてください。',
  copied: 'コピーしました。送りたい所に貼り付けてください。',
  uncopied: 'コピーできませんでした。下の欄を長く押して、コピーしてください。',
} as const;

/** 見えないまま文に紛れる文字。絵文字をつなぐ U+200D は残す */
const UNSEEN = /[\u200B\u2060\uFEFF\u{E0000}-\u{E007F}]/gu;
const plainName = (name: string): string => oneLine(name.replace(UNSEEN, '')).trim();

/**
 * 買うものの呼び名。近い順のまま、同じ呼び名は 1 つにまとめる。メンテは買うものではないので入れない。
 * 受け取る側が 1 行を 1 つの品として読めるように、どれも 1 行にする
 */
export const namesToBuy = (rows: readonly SoonRow[]): string[] => [
  ...new Set(
    rows
      .filter(({ task }) => !task)
      .map(({ entry: { product } }) => {
        const called = plainName(calledName(product));
        // 呼び名が見えない文字だけなら、製品の名前で送る
        return isVisible(called) ? called : plainName(product.name);
      })
      .filter(isVisible),
  ),
];

/** 送る文。呼び名のほかは、見出しも何も付けない */
export const shareText = (names: readonly string[]): string => names.join('\n');

type Result = 'unshared' | 'copied' | 'uncopied';

/** 買うものを選んで、端末の「共有」に渡す。サーバーには何も送らない */
export function ShareSupplies({
  rows,
  onShared,
}: {
  rows: readonly SoonRow[];
  onShared: () => void;
}) {
  const id = useId();
  /** 外したもの。開いている間に増えたものは、はじめと同じく印を付けて出す */
  const [left, setLeft] = useState<readonly string[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  /** 同じ結果が続いても、読み上げ直すように替える */
  const [tries, setTries] = useState(0);
  /** 共有の画面を出している間の、2 回目の押し */
  const isSharing = useRef(false);
  const names = namesToBuy(rows);
  const chosen = names.filter((name) => !left.includes(name));
  const text = shareText(chosen);
  const isEmpty = chosen.length === 0;
  // 型ではいつもあるが、ないブラウザがある
  const canShare = 'share' in navigator;

  const tell = (next: Result) => {
    setResult(next);
    setTries((count) => count + 1);
  };
  const share = async () => {
    if (isEmpty || isSharing.current) return;
    isSharing.current = true;
    setResult(null);
    try {
      await navigator.share({ text });
      onShared();
    } catch (error) {
      // 取りやめたのは、失敗ではない
      if (!(error instanceof DOMException && error.name === 'AbortError')) tell('unshared');
    } finally {
      isSharing.current = false;
    }
  };
  const copy = async () => {
    if (isEmpty) return;
    try {
      // 使えないブラウザでは navigator.clipboard がなく、ここで例外になる
      await navigator.clipboard.writeText(text);
      tell('copied');
    } catch {
      tell('uncopied');
    }
  };

  return (
    <div className="entry-panel">
      <fieldset className="share-names">
        <legend>送るもの</legend>
        {names.map((name) => (
          <label key={name} className="check-row">
            <input
              type="checkbox"
              checked={!left.includes(name)}
              onChange={({ target }) => {
                setResult(null);
                setLeft(target.checked ? left.filter((each) => each !== name) : [...left, name]);
              }}
            />
            <span>{name}</span>
          </label>
        ))}
      </fieldset>
      <p className="aside">{TEXTS.about}</p>
      {canShare && (
        <button
          type="button"
          className="button button-main"
          aria-disabled={isEmpty}
          onClick={() => void share()}
        >
          送る
        </button>
      )}
      {(!canShare || result !== null) && (
        <button
          type="button"
          className={canShare ? 'button' : 'button button-main'}
          aria-disabled={isEmpty}
          onClick={() => void copy()}
        >
          コピー
        </button>
      )}
      <p role="status" className="aside">
        {isEmpty ? TEXTS.empty : result && <span key={tries}>{TEXTS[result]}</span>}
      </p>
      {result === 'uncopied' && (
        <div className="field">
          <label htmlFor={id}>送る文</label>
          <textarea id={id} className="copyable" readOnly rows={chosen.length} value={text} />
        </div>
      )}
    </div>
  );
}
