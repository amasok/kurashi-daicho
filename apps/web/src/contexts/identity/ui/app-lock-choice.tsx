import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  type AppLockControl,
  type AppLockMethod,
  LOCK_DELAYS,
  type LockDelay,
} from '../application/app-lock.ts';
import { ProblemText } from './parts.tsx';
import { Icon } from './pictures.tsx';

const DELAYS: Record<LockDelay, string> = {
  0: 'すぐ',
  60000: '1 分たったら',
  300000: '5 分たったら',
};

/** 確かめてから変えること。数は、戻ったときに求めるまでの長さ */
type Change = 'on' | 'off' | LockDelay;

/** このアカウントで、確かめに使えるパスキーがあるか。つながっていなければ分からない */
export type UsablePasskeys = 'unknown' | 'unsupported' | 'none' | 'login-only' | 'usable';

/** 端末だけの設定。入れるときだけ、つながっている必要がある */
export function AppLockChoice({
  lock,
  passkeys,
  askRecoveryKey,
}: {
  lock: AppLockControl;
  passkeys: UsablePasskeys;
  /** 復旧キーの入力の画面を出す。`submit` が true を返したら閉じる */
  askRecoveryKey: (submit: (recoveryKey: string) => Promise<boolean>) => void;
}) {
  const id = useId();
  const state = useSyncExternalStore(lock.subscribe, lock.state);
  const [asking, setAsking] = useState<Change | null>(null);
  useEffect(
    () => () => {
      // 閉じている間は、ロックを開く確かめのほうを止めない
      if (lock.state().phase === 'open') lock.cancel();
    },
    [lock],
  );
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 小さい画面では、下のタブに隠れる
    if (asking !== null) panel.current?.scrollIntoView({ block: 'center' });
  }, [asking]);
  const isOn = state.delay !== null;
  const canStart = isOn || passkeys === 'usable';
  const ask = (change: Change | null) => {
    lock.cancel();
    setAsking(change);
  };
  const apply = async (change: Change, method: AppLockMethod): Promise<boolean> => {
    const isDone = await (change === 'on'
      ? lock.enable()
      : change === 'off'
        ? lock.disable(method)
        : lock.setDelay(change, method));
    if (isDone) setAsking(null);
    return isDone;
  };
  // ほかのタブで先に変わって、もうすることがない
  const pending = asking !== null && (asking === 'on') === isOn ? null : asking;
  return (
    <>
      <div className="choice">
        <input
          id={id}
          type="checkbox"
          checked={isOn}
          disabled={!canStart}
          aria-describedby={`${id}-note`}
          onChange={() => {
            ask(isOn ? 'off' : 'on');
          }}
        />
        <div>
          <label htmlFor={id}>開くときにパスキーで確かめる</label>
          <p id={`${id}-note`}>
            端末を手に取った人に見られないように、画面を隠します。鍵は端末に残すので、端末の中のファイルを直接読める人からは守れません。
            {!canStart && <strong>{REASONS[passkeys]}</strong>}
          </p>
        </div>
      </div>
      {isOn && (
        <fieldset className="role-choice lock-delays">
          <legend>ほかのアプリから戻ったとき・読み直したとき</legend>
          <div>
            {LOCK_DELAYS.map((delay) => (
              <label key={delay}>
                <input
                  type="radio"
                  name={`${id}-delay`}
                  checked={state.delay === delay}
                  onChange={() => {
                    if (state.delay !== null && delay > state.delay) ask(delay);
                    else {
                      ask(null);
                      void lock.setDelay(delay, null);
                    }
                  }}
                />
                <span>{DELAYS[delay]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {pending !== null && (
        <div className="stack" role="group" aria-label="本人の確かめ" ref={panel}>
          <p className="text">
            {pending === 'on'
              ? 'パスキーで 1 度確かめてから入れます。パスキーを使えないときは復旧キーで開くので、控えがあるかも確かめてください。'
              : pending === 'off'
                ? '切る前に、本人か確かめます。'
                : `「${DELAYS[pending]}」に延ばす前に、本人か確かめます。`}
          </p>
          {(pending === 'on' || state.canUsePasskey) && (
            <button
              type="button"
              className="button button-main"
              aria-busy={state.busy === 'passkey'}
              onClick={() => void apply(pending, 'passkey')}
            >
              <Icon name="key" />
              パスキーで確かめる
            </button>
          )}
          {pending !== 'on' && (
            <button
              type="button"
              className={state.canUsePasskey ? 'button' : 'button button-main'}
              onClick={() => {
                lock.cancel();
                askRecoveryKey((recoveryKey) => apply(pending, { recoveryKey }));
              }}
            >
              復旧キーで確かめる
            </button>
          )}
          <button
            type="button"
            className="button button-text"
            onClick={() => {
              ask(null);
            }}
          >
            やめる
          </button>
        </div>
      )}
      {state.problem === 'storage' ? (
        <div role="alert">
          <p className="problem">この端末の設定を読み書きできませんでした。</p>
        </div>
      ) : (
        <ProblemText problem={state.problem} />
      )}
    </>
  );
}

const REASONS: Record<UsablePasskeys, string> = {
  unknown: 'つながっているときに入れられます。',
  unsupported: 'このブラウザでは、パスキーを使えません。',
  none: 'パスキーを足すと使えます。',
  'login-only': '鍵を開けるパスキーを足すと使えます。',
  usable: '',
};
