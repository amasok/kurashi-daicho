import { type ReactNode, useId } from 'react';
import type { Reminder } from '../application/reminder.ts';
import { receivesNotices, type ReminderState } from '../application/state.ts';
import { PROBLEMS } from './messages.ts';
import { Trial } from './trial.tsx';

export interface NamedVault {
  readonly id: string;
  readonly name: string;
}

/** 切かどうかが分からない間は、入れてある端末にだけ出す */
export const showsReminders = ({ status, on }: ReminderState): boolean =>
  status !== 'unavailable' && (status !== 'unknown' || on);

/** 設定の「お知らせ」。機能が切なら、何も出さない */
export function ReminderSection({
  reminder,
  state,
  vaults,
  online,
  isPhone,
  isApple,
  installGuide,
  hasSignals,
}: {
  reminder: Reminder;
  state: ReminderState;
  vaults: readonly NamedVault[];
  online: boolean;
  isPhone: boolean;
  /** iPhone か iPad */
  isApple: boolean;
  /** iPhone と iPad のブラウザで開いているときの、ホーム画面に追加する手順。ほかでは null */
  installGuide: ReactNode;
  /** リマインダーも使える */
  hasSignals: boolean;
}) {
  const id = useId();
  if (!showsReminders(state)) return null;
  return (
    <section aria-labelledby={id}>
      <h2 className="subheading" id={id}>
        お知らせ
      </h2>
      <Switches {...{ reminder, state, vaults, online, isPhone, installGuide, hasSignals }} />
      <p className="aside">
        {hasSignals
          ? '期限とリマインダーを知らせます。期限は、朝に知らせます。リマインダーの文も、名前や金額も、運営者にも見えません。'
          : '朝に、期限の近いものがあることだけを知らせます。名前や金額は、運営者にも見えません。'}
      </p>
      {installGuide === null && state.remembered && receivesNotices(state) && (
        <Trial reminder={reminder} isApple={isApple} />
      )}
    </section>
  );
}

function Switches({
  reminder,
  state: { status, remembered, permission, on, broken, muted, names, busy, problem },
  vaults,
  online,
  isPhone,
  installGuide,
  hasSignals,
}: Omit<Parameters<typeof ReminderSection>[0], 'isApple'>) {
  if (installGuide !== null) {
    return (
      <>
        <p className="note">ホーム画面に追加すると、知らせを受け取れます。</p>
        {installGuide}
      </>
    );
  }
  if (!remembered) {
    return (
      <p className="note">
        この端末を覚えていないので、知らせを受け取れません。ログインし直して、「この端末を覚える」を選ぶと使えます。
      </p>
    );
  }
  if (permission === 'unsupported') {
    return <p className="note">このブラウザでは、知らせを受け取れません。</p>;
  }
  const canChange = online && status === 'ready' && !busy;
  const isBlocked = permission === 'denied';
  // この端末だけの設定なので、つながっていなくても変えられる。
  // リマインダーが切の間は、サーバーが期限の通知の日かを答えないので、入れても出ない
  const canName = hasSignals && on && !broken && !isBlocked;
  // 1 つしかなければ、端末のスイッチと同じになる。切ってあれば、戻せるように出す
  const listed = vaults.length > 1 || vaults.some(({ id }) => muted.includes(id)) ? vaults : [];
  return (
    <>
      {(!isBlocked || on) && (
        <ul className="rows">
          <SwitchRow
            name={isPhone ? 'このスマホに知らせる' : 'この端末に知らせる'}
            isMain
            checked={on}
            disabled={!canChange}
            onChange={() => {
              void (on ? reminder.turnOff() : reminder.turnOn());
            }}
          />
          {on &&
            !broken &&
            listed.map((vault) => (
              <SwitchRow
                key={vault.id}
                name={vault.name}
                checked={!muted.includes(vault.id)}
                disabled={!canChange}
                onChange={() => {
                  reminder.mute(vault.id, !muted.includes(vault.id));
                }}
              />
            ))}
          {canName && (
            <SwitchRow
              name="期限の名前を出す"
              checked={names}
              disabled={busy}
              onChange={() => {
                void reminder.showNames(!names);
              }}
            />
          )}
        </ul>
      )}
      {canName && (
        <p className="aside">
          「期限の名前を出す」を入れると、何の期限が近いかも知らせます。鍵のかかった画面にも出ます。
        </p>
      )}
      {isBlocked && (
        <p className="note">
          通知が止められています。
          {isPhone
            ? 'スマホの設定で、このアプリかブラウザの通知を許可してから、ここに戻ってください。'
            : 'ブラウザか端末の設定で、このサイトの通知を許可してから、ここに戻ってください。'}
        </p>
      )}
      {!online ? (
        <p className="aside">つながっているときに変えられます。</p>
      ) : (
        status === 'failed' && <p className="aside">いまは、サーバーに確かめられません。</p>
      )}
      <div role="status">
        {busy ? (
          <p className="aside">変えています</p>
        ) : (
          !isBlocked &&
          (broken || problem !== null) && (
            <div className="note stack">
              <p>
                {broken && (
                  <>
                    <strong>通知が切れています</strong>
                    <br />
                  </>
                )}
                {problem === null
                  ? 'この端末には、いま届きません。もう一度入れてください。'
                  : PROBLEMS[problem]}
              </p>
              {broken && (
                <button
                  type="button"
                  className="button"
                  aria-disabled={!canChange}
                  onClick={() => {
                    if (canChange) void reminder.turnOn();
                  }}
                >
                  もう一度入れる
                </button>
              )}
            </div>
          )
        )}
      </div>
    </>
  );
}

function SwitchRow({
  name,
  isMain = false,
  checked,
  disabled,
  onChange,
}: {
  name: string;
  isMain?: boolean;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        role="switch"
        className="switch-row"
        aria-checked={checked}
        aria-disabled={disabled}
        onClick={() => {
          if (!disabled) onChange();
        }}
      >
        <span className="switch-text">
          <strong className={isMain ? undefined : 'switch-sub'}>{name}</strong>
        </span>
        <span className="switch" />
      </button>
    </li>
  );
}
