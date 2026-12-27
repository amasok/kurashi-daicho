import { useEffect, useRef, useState } from 'react';
import type { Exporting, ExportResult, SavedFile } from '../application/export.ts';
import { useAmountsHidden } from './amount.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { BackBar, Heading } from './parts.tsx';

/** 書き出す。暗号化が外れることを、先に伝える。大きいときは、1 つずつ作って保存する */
export function ExportFiles({
  make,
  onSaved,
}: {
  make: () => Exporting | Promise<Exporting>;
  /** すべて保存した */
  onSaved?: (result: ExportResult) => void;
}) {
  const running = useRef<Exporting | null>(null);
  const stop = useRef<AbortController | null>(null);
  const [step, setStep] = useState<
    | { readonly name: 'start' }
    | { readonly name: 'failed' }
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
  const save = async () => {
    const controller = new AbortController();
    const { signal } = controller;
    stop.current = controller;
    setStep({ name: 'busy', done: 0, files: 0 });
    try {
      const exporting = running.current ?? (await make());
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
      if (!signal.aborted) setStep({ name: 'failed' });
    }
  };
  const busy = step.name === 'busy';
  return (
    <div className="section">
      <p className="text">
        書き出したファイルは、暗号化されていません。アプリの守りの外に出るので、人に見られない場所に置いてください。
      </p>
      <button
        type="button"
        className="button"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) void save();
        }}
      >
        {saved > 0 ? `続きを書き出す (${String(saved + 1)} つ目)` : 'ファイルに書き出す'}
      </button>
      <div role="status">
        {step.name === 'busy' ? (
          <p className="aside">
            まとめています。
            {step.files > 0 && `書類 ${String(step.done)} / ${String(step.files)}`}
          </p>
        ) : (
          step.name !== 'start' && (
            <p className="note">
              {step.name === 'failed'
                ? '書き出せませんでした。もう一度押してください。'
                : step.name === 'more'
                  ? `大きいので、いくつかに分けています。${String(step.saved)} つ目を保存できたことを確かめてから、続きを書き出してください。`
                  : resultText(step.result)}
            </p>
          )
        )}
      </div>
    </div>
  );
}

function resultText({ count, missing, lost }: ExportResult): string {
  return [
    count > 0 &&
      `${String(count)} 件を書き出しました。ファイルを保存できたことを確かめてください。`,
    missing > 0 && `${String(missing)} 件は読めないので、入っていません。`,
    lost > 0 &&
      `写真と PDF のうち ${String(lost)} 個は、開けなかったので入っていません。「入らなかったもの.txt」に一覧があります。`,
  ]
    .filter(Boolean)
    .join('');
}

/** 設定から開く、すべての書き出し */
export function ExportScreen({
  library,
  state,
  navigation,
  online,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation'> & { online: boolean }) {
  const hidden = useAmountsHidden();
  return (
    <>
      <BackBar
        title={<Heading>書き出し</Heading>}
        onBack={() => {
          navigation.goBack('/settings');
        }}
      />
      <main className="column screen">
        <p className="text">
          すべての製品を、写真と PDF と一緒に ZIP にまとめます。製品の一覧は、表計算で開ける
          products.csv にも入ります。「消したもの」は入りません。
        </p>
        {hidden && (
          <p className="note">画面では金額を隠していますが、書き出したファイルには入ります。</p>
        )}
        {!online && (
          <p className="note">
            つながっていないので、この端末にある書類だけが入ります。入らなかったものは、一覧にして付けます。
          </p>
        )}
        {!state.complete && (
          <p className="note">まだ受け取り終わっていない製品があります。その分は入りません。</p>
        )}
        {state.unread > 0 && (
          <p className="note">
            {state.unread} 件に、読めない変更があります。その変更は入りません。
          </p>
        )}
        <ExportFiles make={library.exportAll} />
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
