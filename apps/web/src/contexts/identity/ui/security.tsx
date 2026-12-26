import { useEffect, useState } from 'react';
import type { Identity, IdentityState } from '../application/identity.ts';
import type { PasskeySummary } from '../application/ports.ts';
import { BackBar, Heading, ProblemText } from './parts.tsx';
import { Icon } from './pictures.tsx';

/** 知らない種類は「そのほかの端末」にする。新しい版が足した種類があるかもしれない */
const LABELS: Partial<Record<string, string>> = {
  iphone: 'iPhone',
  ipad: 'iPad',
  android: 'Android の端末',
  mac: 'Mac',
  windows: 'Windows の PC',
  linux: 'Linux の PC',
  chromeos: 'Chromebook',
  external: 'ほかの端末かセキュリティキー',
};

/** 設定の「ログインと鍵」 */
export function SecurityScreen({
  identity,
  state,
  online,
  onBack,
}: {
  identity: Identity;
  state: Pick<IdentityState, 'busy' | 'problem'>;
  online: boolean;
  onBack: () => void;
}) {
  const passkeys = usePasskeys(identity, online);
  return (
    <>
      <BackBar title={<Heading>ログインと鍵</Heading>} onBack={onBack} />
      <main className="column screen">
        <section className="section">
          <h2>パスキー</h2>
          <PasskeyList passkeys={passkeys} online={online} />
          {identity.supportsPasskeys && (
            <button
              type="button"
              className="button"
              aria-disabled={state.busy || !online}
              onClick={() => {
                if (online) void identity.startPasskeySetup();
              }}
            >
              <Icon name="add" />
              パスキーを足す
            </button>
          )}
          <ProblemText problem={state.problem} />
        </section>
      </main>
    </>
  );
}

function PasskeyList({
  passkeys,
  online,
}: {
  passkeys: PasskeySummary[] | 'loading' | 'failed';
  online: boolean;
}) {
  if (!online) return <p className="text">つながっているときに出ます。</p>;
  if (passkeys === 'loading') return <p className="text">確かめています。</p>;
  if (passkeys === 'failed') return <p className="text">いまは確かめられません。</p>;
  if (passkeys.length === 0) return <p className="text">まだありません。</p>;
  return (
    <ul className="rows">
      {passkeys.map(({ id, label, createdAt, opensKeys }) => (
        <li key={id}>
          <Icon name="key" />
          <div>
            <strong>{LABELS[label] ?? 'そのほかの端末'}</strong>
            <span>
              {dateOf(createdAt)}に追加{!opensKeys && '。ログインだけに使えます'}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 端末には置かないので、出すたびにサーバーに聞く */
export function usePasskeys(
  identity: Identity,
  online: boolean,
): PasskeySummary[] | 'loading' | 'failed' {
  const [passkeys, setPasskeys] = useState<PasskeySummary[] | 'loading' | 'failed'>('loading');
  useEffect(() => {
    if (!online) return;
    let stale = false;
    identity.passkeys().then(
      (found) => {
        if (!stale) setPasskeys(found);
      },
      () => {
        if (!stale) setPasskeys('failed');
      },
    );
    return () => {
      stale = true;
    };
  }, [identity, online]);
  return passkeys;
}

function dateOf(time: number): string {
  const date = new Date(time);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('ja-JP', {
    ...(!thisYear && { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
  });
}
