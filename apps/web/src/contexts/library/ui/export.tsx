import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { Exporting, ExportResult, SavedFile } from '../application/export.ts';
import { useAmountsHidden } from './amount.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { BackBar, Heading } from './parts.tsx';

/** 書き出しの始め方 */
export interface ExportStart {
  readonly label: string;
  readonly isMain?: boolean;
  /** null なら、やめた */
  readonly make: () => Exporting | Promise<Exporting | null>;
}

/** 書き出す。暗号化が外れることを、先に伝える */
export function ExportFiles({
  make,
  onSaved,
}: {
  make: () => Exporting | Promise<Exporting>;
  /** すべて保存した */
  onSaved?: (result: ExportResult) => void;
}) {
  return <ExportSteps starts={[{ label: 'ファイルに書き出す', make }]} onSaved={onSaved} />;
}

/** 大きいときは、1 つずつ作って保存する */
function ExportSteps({
  starts,
  disabled = false,
  onSaved,
  children,
}: {
  starts: readonly ExportStart[];
  disabled?: boolean;
  onSaved?: ((result: ExportResult) => void) | undefined;
  /** 書き出すものを選ぶところ。途中では変えられない */
  children?: (locked: boolean) => ReactNode;
}) {
  const running = useRef<Exporting | null>(null);
  const stop = useRef<AbortController | null>(null);
  const [step, setStep] = useState<
    | { readonly name: 'start' }
    /** `resumes` は、作りかけがあり、続きから始められる */
    | { readonly name: 'failed'; readonly resumes: boolean }
    | { readonly name: 'busy'; readonly done: number; readonly files: number }
    /** 1 つ保存したが、続きがある */
    | { readonly name: 'more'; readonly saved: number }
    | { readonly name: 'done'; readonly result: ExportResult }
  >({ name: 'start' });
  const [saved, setSaved] = useState(0);
  useEffect(
    () => () => {
      stop.current?.abort();
    },
    [],
  );
  const save = async (make: ExportStart['make']) => {
    const controller = new AbortController();
    const { signal } = controller;
    stop.current = controller;
    setStep({ name: 'busy', done: 0, files: 0 });
    try {
      const exporting = running.current ?? (await make());
      signal.throwIfAborted();
      if (!exporting) {
        setStep({ name: 'start' });
        return;
      }
      running.current = exporting;
      const { files } = exporting;
      const part = await exporting.next(signal, (done) => {
        if (!signal.aborted) setStep({ name: 'busy', done, files });
      });
      signal.throwIfAborted();
      const { result } = part;
      const isEmpty = result !== null && result.count === 0;
      if (!isEmpty) saveFile(part);
      if (!result) {
        setSaved(saved + 1);
        setStep({ name: 'more', saved: saved + 1 });
        return;
      }
      // もう一度押したら、その時の内容で、はじめから作る
      running.current = null;
      setSaved(0);
      setStep({ name: 'done', result });
      if (!isEmpty) onSaved?.(result);
    } catch {
      if (!signal.aborted) setStep({ name: 'failed', resumes: running.current !== null });
    }
  };
  const busy = step.name === 'busy';
  const resumes = saved > 0 || (step.name === 'failed' && step.resumes);
  const [first] = starts;
  const shown =
    resumes && first
      ? [
          {
            ...first,
            label:
              saved > 0
                ? `続きを書き出す (${String(saved + 1)} つ目)`
                : starts.length > 1
                  ? '続きを書き出す'
                  : first.label,
          },
        ]
      : starts;
  return (
    <div className="section">
      {children?.(busy || resumes)}
      <p className="note">
        ZIP の中身は、暗号化が外れて、だれでも読める形になります。しまう場所に気をつけてください。
      </p>
      {shown.map(({ label, isMain, make }, index) => (
        <button
          key={index}
          type="button"
          className={isMain ? 'button button-main' : 'button'}
          aria-disabled={busy || (disabled && !resumes)}
          onClick={() => {
            if (!busy && (!disabled || resumes)) void save(make);
          }}
        >
          {label}
        </button>
      ))}
      <div role="status">
        {step.name === 'busy' ? (
          <p className="aside">
            まとめています。
            {step.files > 0 && `書類 ${String(step.done)} / ${String(step.files)}`}
          </p>
        ) : step.name === 'done' ? (
          <Result result={step.result} />
        ) : (
          step.name !== 'start' && (
            <p className="note">
              {step.name === 'failed'
                ? '書き出せませんでした。もう一度押してください。'
                : `大きいので、いくつかに分けています。${String(step.saved)} つ目を保存できたことを確かめてから、続きを書き出してください。`}
            </p>
          )
        )}
      </div>
    </div>
  );
}

/** 画面に名前を出す、入らなかったものの数。残りは、ZIP の中の一覧で分かる */
const SHOWN_LOST = 5;

function Result({
  result: { count, missing, lost, lostPaths, limited, unopened },
}: {
  result: ExportResult;
}) {
  const text = [
    count > 0
      ? `${String(count)} 件を書き出しました。ファイルを保存できたことを確かめてください。`
      : missing === 0 && unopened.length === 0 && '書き出すものがありません。',
    missing > 0 && `${String(missing)} 件は読めないので、入っていません。`,
    unopened.length > 0 && `${unopened.join('、')}は開けなかったので、入っていません。`,
    lost > 0 &&
      `写真と PDF のうち ${String(lost)} 個は、開けなかったので入っていません。「入らなかったもの.txt」に一覧があります。`,
    limited &&
      '1 日に受け取れる数に達しました。残りは、日本時間の朝 9 時を過ぎてから、もう一度書き出してください。',
  ];
  return (
    <div className="note">
      <p>{text.filter(Boolean).join('')}</p>
      {lost > 0 && (
        <ul className="lost-files">
          {lostPaths.slice(0, SHOWN_LOST).map((path) => (
            <li key={path}>{path}</li>
          ))}
          {lost > SHOWN_LOST && <li>ほか {lost - SHOWN_LOST} 個</li>}
        </ul>
      )}
    </div>
  );
}

/** 選んで書き出せる保管庫 */
export interface ExportVault {
  readonly id: string;
  /** フォルダの名前と `export.json` に使う */
  readonly name: string;
  /** 選ぶときの名前。同じ名前には番号が付く */
  readonly label: string;
}

/** 設定から開く、すべての書き出し。本人かどうかの確かめ方は、呼び出し側が渡す */
export function ExportScreen({
  library,
  state,
  navigation,
  online,
  vaults,
  locked,
  confirms,
  problem,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation'> & {
  online: boolean;
  vaults: readonly ExportVault[];
  /** 鍵をまだ開いていない、共有の保管庫がある */
  locked: boolean;
  /** 確かめ方。確かめられたら true */
  confirms: readonly {
    readonly label: string;
    readonly isMain: boolean;
    readonly confirm: () => Promise<boolean>;
  }[];
  /** 確かめられなかった理由 */
  problem: ReactNode;
}) {
  const hidden = useAmountsHidden();
  /** 外したもの。途中で増えた保管庫は、選んである */
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const chosen = vaults.filter(({ id }) => !excluded.has(id));
  const starts = confirms.map(({ label, isMain, confirm }) => ({
    label,
    isMain,
    make: async () => ((await confirm()) ? library.exportAll(chosen) : null),
  }));
  return (
    <>
      <BackBar
        title={<Heading>全部書き出す</Heading>}
        onBack={() => {
          navigation.goBack('/settings');
        }}
      />
      <main className="column screen">
        <p className="text">
          記録を、写真と PDF と一緒に ZIP にまとめます。一覧は、表計算で開ける products.csv
          にも入ります。「消したもの」は入りません。
        </p>
        {hidden && (
          <p className="note">画面では金額を隠していますが、書き出したファイルには入ります。</p>
        )}
        {!online && (
          <p className="note">鍵を確かめるので、書き出しは、つながっているときに始められます。</p>
        )}
        {locked && (
          <p className="note">
            鍵をまだ開いていない共有の保管庫があります。その分は入りません。入れるときは、先に設定の「保管庫」から開いてください。
          </p>
        )}
        {!state.complete && (
          <p className="note">まだ受け取り終わっていない記録があります。その分は入りません。</p>
        )}
        {state.unread > 0 && (
          <p className="note">
            {state.unread} 件に、読めない変更か記録があります。その分は入りません。
          </p>
        )}
        <ExportSteps starts={starts} disabled={!online || chosen.length === 0}>
          {(isLocked) =>
            vaults.length > 1 && (
              <fieldset className="chips" disabled={isLocked}>
                <legend>書き出す保管庫</legend>
                {vaults.map(({ id, label }) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={!excluded.has(id)}
                      onChange={({ target }) => {
                        const next = new Set(excluded);
                        if (target.checked) next.delete(id);
                        else next.add(id);
                        setExcluded(next);
                      }}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
            )
          }
        </ExportSteps>
        {problem}
      </main>
    </>
  );
}

/** 端末に保存する。復号した中身を、ページとしては開かない */
export function saveFile({ name, blob }: SavedFile): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // 押した後すぐに消すと、保存が始まらないブラウザがある
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}
