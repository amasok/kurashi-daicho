import { MAX_PASSKEYS } from '@torisetsu/domain/identity';
import { type ReactNode, useEffect, useId, useState, useSyncExternalStore } from 'react';
import type { AppLockControl } from '../application/app-lock.ts';
import type { Identity } from '../application/identity.ts';
import type { AccountStanding, DeviceSummary, PasskeySummary } from '../application/ports.ts';
import type { IdentityState, KeyChange } from '../application/state.ts';
import { AppLockChoice, type UsablePasskeys } from './app-lock-choice.tsx';
import { dateOf, deviceName, KEY_CHANGE_NOTICES } from './messages.ts';
import { BackBar, Heading, ProblemText } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { StandingSection } from './standing.tsx';
import { RecoveryKeyForm } from './unlock.tsx';

type Remote<T> = T | 'loading' | 'failed';

/** 設定の「ログインと鍵」 */
export function SecurityScreen({
  identity,
  appLock,
  state,
  deviceId,
  online,
  standing,
  afterKeyChange,
  onWithdraw,
  onBack,
}: {
  identity: Identity;
  appLock: AppLockControl;
  state: Pick<IdentityState, 'busy' | 'problem' | 'notice'>;
  /** この端末。覚えていなければ null */
  deviceId: string | null;
  online: boolean;
  /** まだ分からなければ null */
  standing: AccountStanding | null;
  /** パスキーか端末を外した後に足すもの。app/ が渡す */
  afterKeyChange: ReactNode;
  onWithdraw: () => void;
  onBack: () => void;
}) {
  const summary = useRemote(identity.keys.summary, online);
  const email = useRemote(identity.email, online);
  // 付け戻しで切り離されたアカウントは、見ることだけができる
  const disabled = state.busy || !online || standing?.detached?.reason === 'restore';
  const start = (change: KeyChange) => {
    if (!disabled) void identity.keys.start(change);
  };
  const lock = useSyncExternalStore(appLock.subscribe, appLock.state);
  /** 画面のロックの設定を変える前に、復旧キーを入れてもらっている */
  const [submit, setSubmit] = useState<((recoveryKey: string) => Promise<boolean>) | null>(null);
  if (submit) {
    return (
      <RecoveryKeyForm
        state={{ busy: lock.busy !== null, problem: lock.problem }}
        onBack={() => {
          appLock.cancel();
          setSubmit(null);
        }}
        onSubmit={(recoveryKey) => {
          void submit(recoveryKey).then((isDone) => {
            if (isDone) setSubmit(null);
          });
        }}
      />
    );
  }
  return (
    <>
      <BackBar title={<Heading>ログインと鍵</Heading>} onBack={onBack} />
      <main className="column screen sections">
        <div role="status">
          {state.notice &&
            state.notice !== 'person-added' &&
            state.notice !== 'person-approved' && (
              <p className="note">{KEY_CHANGE_NOTICES[state.notice]}</p>
            )}
        </div>
        {(state.notice === 'passkey-removed' || state.notice === 'device-removed') &&
          afterKeyChange}
        <ProblemText problem={state.problem} />
        {standing && (
          <StandingSection
            standing={standing}
            disabled={disabled}
            onRestore={() => {
              start({ kind: 'restore-account' });
            }}
          />
        )}
        {/* 切り離したアカウントは、30 日で消える。アドレスは、もう別のアカウントのもの */}
        {!standing?.detached && (
          <section className="section">
            <h2>メールアドレス</h2>
            <p className="text">
              {!online ? (
                'つながっているときに出ます。'
              ) : email === 'loading' ? (
                '確かめています。'
              ) : email === 'failed' ? (
                'いまは確かめられません。'
              ) : (
                <span className="email">{email}</span>
              )}
            </p>
            <button
              type="button"
              className="button"
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) void identity.emailChange.start();
              }}
            >
              メールアドレスを変える
            </button>
          </section>
        )}
        <section className="section">
          <h2>パスキー</h2>
          <Loaded online={online} value={summary}>
            {({ passkeys }) => (
              <PasskeyList passkeys={passkeys} disabled={disabled} onChange={start} />
            )}
          </Loaded>
          {identity.supportsPasskeys && !isFull(summary) && (
            <button
              type="button"
              className="button"
              aria-disabled={disabled}
              onClick={() => {
                start({ kind: 'add-passkey' });
              }}
            >
              <Icon name="add" />
              パスキーを足す
            </button>
          )}
        </section>
        <section className="section">
          <h2>復旧キー</h2>
          <p className="text">
            {typeof summary === 'object' && `${dateOf(summary.recoveryKey.createdAt)}に作成。`}
            なくしたら、作り直してください。前のものは使えなくなります。
          </p>
          <button
            type="button"
            className="button"
            aria-disabled={disabled}
            onClick={() => {
              start({ kind: 'replace-recovery-key' });
            }}
          >
            復旧キーを作り直す
          </button>
        </section>
        <section className="section">
          <h2>この端末</h2>
          {deviceId === null ? (
            <p className="text">覚えていないので、画面を閉じると鍵を消します。</p>
          ) : (
            <>
              <AppLockChoice
                lock={appLock}
                passkeys={usableOf(summary, online, identity.supportsPasskeys)}
                askRecoveryKey={(next) => {
                  setSubmit(() => next);
                }}
              />
              <IdleLockChoice identity={identity} />
            </>
          )}
        </section>
        <section className="section">
          <h2>覚えた端末</h2>
          <Loaded online={online} value={summary}>
            {({ devices }) => (
              <DeviceList
                devices={devices}
                current={deviceId}
                disabled={disabled}
                onChange={start}
              />
            )}
          </Loaded>
          <button
            type="button"
            className="button button-text"
            aria-disabled={disabled}
            onClick={() => {
              start({ kind: 'end-other-sessions' });
            }}
          >
            ほかの端末をすべてログアウト
          </button>
        </section>
        {!standing?.detached && (
          <section className="section">
            <h2>退会</h2>
            <p className="text">
              アカウントと、製品や書類をすべて消します。30 日の間は取り消せます。
            </p>
            <button type="button" className="button button-text" onClick={onWithdraw}>
              退会について見る
            </button>
          </section>
        )}
      </main>
    </>
  );
}

function Loaded<T extends object>({
  online,
  value,
  children,
}: {
  online: boolean;
  value: Remote<T>;
  children: (value: T) => ReactNode;
}) {
  if (!online) return <p className="text">つながっているときに出ます。</p>;
  if (value === 'loading') return <p className="text">確かめています。</p>;
  if (value === 'failed') return <p className="text">いまは確かめられません。</p>;
  return children(value);
}

interface ListProps {
  disabled: boolean;
  onChange: (change: KeyChange) => void;
}

function PasskeyList({
  passkeys,
  disabled,
  onChange,
}: ListProps & { passkeys: readonly PasskeySummary[] }) {
  if (passkeys.length === 0) return <p className="text">まだありません。</p>;
  return (
    <>
      <ul className="rows">
        {passkeys.map(({ id, label, createdAt, opensKeys }) => (
          <li key={id}>
            <Icon name="key" />
            <div>
              <strong>{deviceName(label)}</strong>
              <span>
                {dateOf(createdAt)}に追加
                {!opensKeys && '。ログインだけに使えます'}
              </span>
            </div>
            <RowAction
              label={`${deviceName(label)}のパスキー (${dateOf(createdAt)}に追加) を消す`}
              disabled={disabled}
              onClick={() => {
                onChange({ kind: 'remove-passkey', id, label });
              }}
            >
              消す
            </RowAction>
          </li>
        ))}
      </ul>
      {passkeys.length >= MAX_PASSKEYS && (
        <p className="text">
          {MAX_PASSKEYS} 個まで足せます。新しく足すには、使わないものを消してください。
        </p>
      )}
    </>
  );
}

function DeviceList({
  devices,
  current,
  disabled,
  onChange,
}: ListProps & { devices: readonly DeviceSummary[]; current: string | null }) {
  if (devices.length === 0) return <p className="text">ありません。</p>;
  return (
    <ul className="rows">
      {devices.map(({ id, label, lastUsedAt, signedIn }) => (
        <li key={id}>
          <Icon name="device" />
          <div>
            <strong>{deviceName(label)}</strong>
            <span>
              {id === current
                ? 'この端末'
                : `${dateOf(lastUsedAt)}にログイン${signedIn ? '' : '。いまは切れています'}`}
            </span>
          </div>
          {id !== current && (
            <RowAction
              label={`${deviceName(label)} (${dateOf(lastUsedAt)}にログイン) を外す`}
              disabled={disabled}
              onClick={() => {
                onChange({ kind: 'remove-device', id, label });
              }}
            >
              外す
            </RowAction>
          )}
        </li>
      ))}
    </ul>
  );
}

function RowAction({
  label,
  disabled,
  onClick,
  children,
}: {
  /** 読み上げで、どれのボタンかが分かる名前 */
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="row-action"
      aria-label={label}
      aria-disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** 端末だけの設定なので、つながっていなくても変えられる */
function IdleLockChoice({ identity }: { identity: Identity }) {
  const id = useId();
  const [checked, setChecked] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false;
    identity.locksWhenIdle().then(
      (on) => {
        if (!stale) setChecked(on);
      },
      () => {
        if (!stale) setFailed(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [identity]);
  return (
    <>
      <div className="choice">
        <input
          id={id}
          type="checkbox"
          checked={checked ?? false}
          disabled={checked === null}
          aria-describedby={`${id}-note`}
          onChange={({ target }) => {
            const on = target.checked;
            setChecked(on);
            setFailed(false);
            identity.setLocksWhenIdle(on).catch(() => {
              setChecked(!on);
              setFailed(true);
            });
          }}
        />
        <div>
          <label htmlFor={id}>使わないときは鍵を閉じる</label>
          <p id={`${id}-note`}>
            24 時間使わないと、この端末の鍵を消します。次は、パスキーか復旧キーが要ります。
          </p>
        </div>
      </div>
      <div role="alert">
        {failed && <p className="problem">この端末の設定を読み書きできませんでした。</p>}
      </div>
    </>
  );
}

function usableOf(
  summary: Remote<{ passkeys: readonly PasskeySummary[] }>,
  online: boolean,
  isSupported: boolean,
): UsablePasskeys {
  if (!online || typeof summary !== 'object') return 'unknown';
  if (!isSupported) return 'unsupported';
  if (summary.passkeys.length === 0) return 'none';
  return summary.passkeys.some(({ opensKeys }) => opensKeys) ? 'usable' : 'login-only';
}

const isFull = (summary: Remote<{ passkeys: readonly PasskeySummary[] }>) =>
  typeof summary === 'object' && summary.passkeys.length >= MAX_PASSKEYS;

/** 端末には置かないので、出すたびにサーバーに聞く */
export function useRemote<T>(
  load: () => Promise<T>,
  online: boolean,
  /** 変わったら聞き直す。聞き直せなかったら、前のものを出し続ける */
  trigger?: unknown,
): Remote<T> {
  const [value, setValue] = useState<Remote<T>>('loading');
  useEffect(() => {
    if (!online) return;
    let stale = false;
    load().then(
      (found) => {
        if (!stale) setValue(() => found);
      },
      () => {
        if (!stale) setValue((known) => (known === 'loading' ? 'failed' : known));
      },
    );
    return () => {
      stale = true;
    };
  }, [load, online, trigger]);
  return value;
}
