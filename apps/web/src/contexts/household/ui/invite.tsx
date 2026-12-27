import { useId, useState } from 'react';
import type { ScreenProps } from './household-screens.tsx';
import { BackBar, Heading, ProblemText } from './parts.tsx';
import { qrCode } from './qr.ts';

/** 招く前の案内 */
export function InviteScreen({ households, state, blocked, busy, onBack, onSubmit }: ScreenProps) {
  return (
    <>
      <BackBar title={<Heading>家族に招く</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">招く人だけが開けるリンクを作ります。</p>
        <ul className="points">
          <li>
            先に、この人のメールアドレスを運営者に伝えてください。伝えていないと、登録できません。
          </li>
          <li>リンクは 1 人だけが使えて、7 日で切れます。</li>
          <li>申し込みが届いたら、あなたが確かめて認めるまで、家族のものは見えません。</li>
        </ul>
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          <ProblemText problem={state.problem} />
          <button
            type="button"
            className="button button-main"
            aria-disabled={busy || blocked !== null}
            onClick={() => {
              if (busy || blocked) return;
              households.prepare({});
              onSubmit({ kind: 'invite' });
            }}
          >
            リンクを作る
          </button>
        </div>
      </main>
    </>
  );
}

/** 作ったリンク。閉じると、もう出せない */
export function InviteMadeScreen({ link, onDone }: { link: string; onDone: () => void }) {
  const id = useId();
  const [result, setResult] = useState<'copied' | 'failed' | null>(null);
  return (
    <main className="column screen">
      {/* 押し間違えると 2 度と出せないので、戻るボタンは置かない */}
      <p className="connect-title">家族に招く</p>
      <Heading>
        招く人に、リンクを
        <br />
        渡してください
      </Heading>
      <QrCode text={link} />
      <div className="field">
        <label htmlFor={id}>招待のリンク</label>
        {/* 読み上げでも選べるように、入力欄に出す。ブラウザには残させない */}
        <textarea
          id={id}
          className="copyable"
          readOnly
          rows={3}
          value={link}
          autoComplete="off"
          spellCheck={false}
          onFocus={({ target }) => {
            target.select();
          }}
        />
        <button
          type="button"
          className="button"
          onClick={() => {
            // 使えないブラウザでは navigator.clipboard がなく、その場で例外になる
            void Promise.resolve()
              .then(() => navigator.clipboard.writeText(link))
              .then(
                () => {
                  setResult('copied');
                },
                () => {
                  setResult('failed');
                },
              );
          }}
        >
          リンクをコピー
        </button>
        <p role="status" className="aside">
          {result === 'copied' && 'コピーしました。'}
          {result === 'failed' &&
            'コピーできませんでした。上の欄を長く押して、コピーしてください。'}
        </p>
      </div>
      <div className="caution">
        <p>
          <strong>リンクは、招く人だけに送ってください。</strong>
          この画面を閉じると、もう一度は出せません。7 日で切れます。
        </p>
      </div>
      <div className="stack push-down">
        <button type="button" className="button button-main" onClick={onDone}>
          渡しました
        </button>
      </div>
    </main>
  );
}

/** 読み取るには、まわりに 4 つ分の余白が要る */
const QUIET = 4;

function QrCode({ text }: { text: string }) {
  const matrix = qrCode(text);
  if (!matrix) return null;
  const size = matrix.length + QUIET * 2;
  const path = matrix
    .flatMap((row, y) =>
      row.map((isDark, x) => (isDark ? `M${String(x + QUIET)} ${String(y + QUIET)}h1v1h-1z` : '')),
    )
    .join('');
  return (
    <div className="qr">
      <svg
        role="img"
        aria-label="招待のリンクの QR コード"
        viewBox={`0 0 ${String(size)} ${String(size)}`}
        shapeRendering="crispEdges"
      >
        <path d={path} />
      </svg>
      <p className="aside centered">近くにいる人は、カメラで読み取れます。</p>
    </div>
  );
}
