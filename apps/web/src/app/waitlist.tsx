import { useEffect, useId, useRef, useState } from 'react';
import { WAITLIST } from '@torisetsu/domain/identity';
import type { Identity, Problem } from '../contexts/identity/index.ts';
import { BackBar, Heading, MainButton, ProblemText } from '../contexts/identity/ui/parts.tsx';
import { useRemote } from '../contexts/identity/ui/use-remote.ts';
import { Link } from './link.tsx';
import { goBack } from './use-path.ts';

export const WAITLIST_PATH = '/waitlist';
/** 静的なページ。アプリの画面ではないので、そのまま開く */
const ABOUT_PATH = '/about/';
const DAY = 24 * 60 * 60_000;

/** 入口に出す、いまは試験中だという案内 */
export function TrialNote({ invited }: { invited: boolean }) {
  return (
    <div className="note trial">
      <p>
        <strong>いまは試験中です。</strong>
        運営者が許したアドレスの方だけが使えます。ほかのアドレスには、コードは届きません。
      </p>
      {invited ? (
        // 画面を移ると、開いた招待がなくなる
        <p>届かないときは、招待のリンクをくれた方に伝えてください。</p>
      ) : (
        <ul>
          <li>
            <Link to={WAITLIST_PATH}>使ってみたい方はこちら</Link>
          </li>
          <li>
            <a href={ABOUT_PATH}>できることと使い方</a>
          </li>
        </ul>
      )}
    </div>
  );
}

/** 使えるようになるのを待つ申し込み。ログインしていない人が使う */
export function WaitlistScreen({ identity }: { identity: Identity }) {
  const id = useId();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Problem | 'accepted' | null>(null);
  // 聞けなければ、欄を出しておく。受け付けていなければ、送ったときに分かる
  const open = useRemote(identity.waitlist.isOpen, true);
  const closed = open === false || result === 'closed';
  const answered = result === 'accepted' || result === 'closed';
  const answer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 押したボタンが欄ごと消えるので、結果に移る
    if (answered) answer.current?.focus();
  }, [answered]);
  return (
    <>
      <BackBar
        title="使ってみたい方へ"
        onBack={() => {
          goBack('/');
        }}
      />
      <main className="column screen">
        <Heading>
          使えるようになったら
          <br />
          お知らせします
        </Heading>
        <div ref={answer} role="status" tabIndex={-1}>
          {closed && <p className="note">いまは受け付けていません。</p>}
          {result === 'accepted' && (
            <p className="note">
              受け付けました。確認のメールは送りません。使えるようになったら、入れたアドレスにお知らせします。
            </p>
          )}
        </div>
        {!closed && result !== 'accepted' && (
          <>
            <p className="text">
              いまは試験中で、少しずつ使える方を増やしています。メールアドレスを送っておくと、使えるようになったときにお知らせします。順番や時期は、お約束できません。
            </p>
            <ul className="text">
              <li>アドレスは、使えるようになったときの連絡だけに使います</li>
              <li>運営者は、このアドレスを読めます</li>
              <li>
                使えるようになったら待機リストから消します。そうでなくても、
                {String(WAITLIST.lifetime / DAY)} 日たつと消えます
              </li>
            </ul>
            <form
              className="stack"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                if (busy) return;
                setBusy(true);
                setResult(null);
                void identity.waitlist.join(email).then((problem) => {
                  setBusy(false);
                  setResult(problem ?? 'accepted');
                });
              }}
            >
              <div className="field">
                <label htmlFor={id}>メールアドレス</label>
                <input
                  id={id}
                  name="email"
                  type="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={email}
                  aria-invalid={result === 'invalid-email'}
                  aria-describedby={`${id}-problem`}
                  onChange={({ target }) => {
                    setEmail(target.value);
                  }}
                />
              </div>
              {result === 'daily-limit' ? (
                <div id={`${id}-problem`} role="alert">
                  <p className="problem">
                    いまは受け付けられません。日をおいて、もう一度試してください。
                  </p>
                </div>
              ) : (
                <ProblemText id={`${id}-problem`} problem={result} />
              )}
              <MainButton busy={busy}>送る</MainButton>
            </form>
          </>
        )}
      </main>
    </>
  );
}
