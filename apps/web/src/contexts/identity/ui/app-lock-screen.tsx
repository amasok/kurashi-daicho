import { useState, useSyncExternalStore } from 'react';
import type { AppLockControl } from '../application/app-lock.ts';
import { Heading, ProblemText } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { RecoveryKeyForm } from './unlock.tsx';

/** 画面のロック。中身の代わりに出す。中身のことは、件数も出さない */
export function AppLockScreen({ lock }: { lock: AppLockControl }) {
  const state = useSyncExternalStore(lock.subscribe, lock.state);
  const [isTyping, setIsTyping] = useState(false);
  if (isTyping) {
    return (
      <RecoveryKeyForm
        state={{ busy: state.busy === 'recovery-key', problem: state.problem }}
        onBack={() => {
          lock.cancel();
          setIsTyping(false);
        }}
        onSubmit={(recoveryKey) => void lock.unlock({ recoveryKey })}
      />
    );
  }
  return (
    <main className="column screen">
      <div className="unlock-key">
        <Icon name="key" size={64} />
      </div>
      <Heading>
        本人か
        <br />
        確かめてください
      </Heading>
      <p className="text">{import.meta.env.APP_NAME}を、ほかの人に見られないように閉じています。</p>
      {/* 返ってこない認証器で固まらないように、待っている間も押せるままにする */}
      {state.canUsePasskey && (
        <button
          type="button"
          className="button button-main"
          aria-busy={state.busy === 'passkey'}
          onClick={() => void lock.unlock('passkey')}
        >
          <Icon name="key" />
          パスキーで開く
        </button>
      )}
      <button
        type="button"
        className={state.canUsePasskey ? 'button' : 'button button-main'}
        onClick={() => {
          lock.cancel();
          setIsTyping(true);
        }}
      >
        復旧キーで開く
      </button>
      <div role="status">
        {state.busy === 'passkey' && (
          <p className="aside">進まないときは、もう一度押すか、復旧キーで開いてください。</p>
        )}
      </div>
      <ProblemText problem={state.problem} />
    </main>
  );
}
