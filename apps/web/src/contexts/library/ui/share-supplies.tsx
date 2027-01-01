import { oneLine } from '@torisetsu/domain/library';
import { useId, useRef, useState } from 'react';
import type { SoonRow } from '../application/lists.ts';
import { calledName, SHARE_TEXTS } from './messages.ts';

/**
 * 買うものの呼び名。近い順のまま、同じ呼び名は 1 つにまとめる。メンテは買うものではないので入れない。
 * 受け取る側が 1 行を 1 つの品として読めるように、どれも 1 行にする
 */
export const namesToBuy = (rows: readonly SoonRow[]): string[] => [
  ...new Set(
    rows.flatMap(({ entry, task }) =>
      task ? [] : oneLine(calledName(entry.product)).trim() || [],
    ),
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
  /** 共有の画面を出している間の、2 回目の押し */
  const isSharing = useRef(false);
  const names = namesToBuy(rows);
  const chosen = names.filter((name) => !left.includes(name));
  const text = shareText(chosen);
  const isEmpty = chosen.length === 0;
  // 型ではいつもあるが、ないブラウザがある
  const canShare = 'share' in navigator;

  const share = async () => {
    if (isEmpty || isSharing.current) return;
    isSharing.current = true;
    setResult(null);
    try {
      await navigator.share({ text });
      onShared();
    } catch (error) {
      // 取りやめたのは、失敗ではない
      if (!(error instanceof DOMException && error.name === 'AbortError')) setResult('unshared');
    } finally {
      isSharing.current = false;
    }
  };
  const copy = async () => {
    if (isEmpty) return;
    try {
      // 使えないブラウザでは navigator.clipboard がなく、ここで例外になる
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      setResult('uncopied');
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
      <p className="aside">{SHARE_TEXTS.about}</p>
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
        {isEmpty ? SHARE_TEXTS.empty : result && SHARE_TEXTS[result]}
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
