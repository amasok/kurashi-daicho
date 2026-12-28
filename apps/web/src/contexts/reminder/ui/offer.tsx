import type { Reminder } from '../application/reminder.ts';
import type { ReminderState } from '../application/state.ts';

/** はじめて期限を入れた後に、1 度だけ聞く。押したときにだけ、ブラウザの許可を求める */
export function ReminderOffer({
  reminder,
  state: { status, remembered, permission, on, answered, busy },
  hasNotice,
  hasSignals,
  onFailed,
}: {
  reminder: Reminder;
  state: ReminderState;
  /** 知らせる期限があり、いま入れられる */
  hasNotice: boolean;
  /** リマインダーも使える */
  hasSignals: boolean;
  /** 入れられなかった。理由は、設定に出ている */
  onFailed: () => void;
}) {
  const isShown =
    status === 'ready' &&
    remembered &&
    hasNotice &&
    !on &&
    !answered &&
    !busy &&
    (permission === 'default' || permission === 'granted');
  return (
    <div role="status">
      {isShown && (
        <div className="connection reminder-offer">
          <p>
            <strong>知らせを受け取りますか</strong>
            {hasSignals
              ? '期限の近いものがあることと、リマインダーの時刻が来たことを知らせます。'
              : '期限の近いものがあることだけを、朝に知らせます。名前は出ません。'}
          </p>
          <div>
            <button
              type="button"
              className="button button-main"
              onClick={() => {
                void reminder.turnOn().then(() => {
                  if (!reminder.state().on) onFailed();
                });
              }}
            >
              受け取る
            </button>
            <button type="button" className="button" onClick={reminder.decline}>
              いらない
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
