import type { ReactNode } from 'react';
import type { Households } from '../application/household.ts';
import type { HouseholdState, KeyState } from '../application/state.ts';
import { departedText, leftText, namesText, vaultTitle } from './names.ts';
import { receivedPath, vaultPath } from './navigation.ts';
// 後から読む保管庫の画面の分も、はじめに読む。順番が変わると、styles.css との強さが変わる
import './household.css';

/** 確かめられないのではなく、することがはっきりしているもの */
const SETTLED: readonly KeyState[] = ['open', 'locked', 'check', 'checking'];

/** もう入っていない保管庫の知らせ。閉じるまで出す */
export function DepartedBar({
  households,
  state: { departed },
}: {
  households: Households;
  state: HouseholdState;
}) {
  return (
    <div role="status">
      {departed.length > 0 && (
        <div className="connection">
          <p>
            {departed.map((departure) => (
              <span key={departure.id} className="departed">
                {departedText(departure)}
              </span>
            ))}
          </p>
          <button type="button" className="button" onClick={households.dismissDeparted}>
            閉じる
          </button>
        </div>
      )}
    </div>
  );
}

/** 一覧などの上に出す、してほしいこと。いちばん先にしてほしい 1 つだけを出す */
export function HouseholdBar({
  state: { list },
  hidden,
  action,
}: {
  state: HouseholdState;
  hidden: boolean;
  /** 保管庫の画面へのリンク */
  action: (path: string, text: string) => ReactNode;
}) {
  const households = typeof list === 'object' ? list.households : [];
  const isEnabled = typeof list === 'object' && list.enabled;
  const locked = households.find(({ keys }) => keys === 'locked');
  const checked = households.find(({ keys }) => keys === 'check');
  const waiting = households.find(({ keys }) => keys === 'checking');
  const doubted = households.find(({ keys }) => !SETTLED.includes(keys));
  const stale = households.find(({ role, needsNewKey }) => role === 'manager' && needsNewKey);
  const received = typeof list === 'object' ? list.received[0] : undefined;
  // 答える番の人にだけ
  const handed = households.find(
    ({ keys, role, handover }) => keys === 'open' && handover?.isAccepted === (role === 'manager'),
  );
  // 替えられるのは 30 日の間だけ。機能を止めている間は、開いても何もできない
  const ready = households.find(
    ({ keys, successor, offer }) =>
      isEnabled && keys === 'open' && successor?.isSelf === true && offer?.step === 'ready',
  );
  // 開いただけで取りやめになったことを、オーナーに 1 度は伝える
  const cancelled = households.find(
    ({ role, offer }) => role === 'manager' && offer?.step === 'cancelled' && offer.isNew,
  );
  const asked = households.find(({ invites }) => invites.some((it) => it.requestedAt !== null));
  // 鍵がおかしいままの保管庫があっても、期限のある申し込みを隠さない
  const urgent = locked ?? checked ?? asked ?? handed ?? ready ?? cancelled;
  const shown = urgent ?? stale ?? doubted ?? waiting;
  const text = locked
    ? '共有の保管庫の鍵を開くと、中のものが見えます'
    : checked
      ? `${vaultTitle(checked)}の人を、確かめ直してください`
      : asked
        ? `${vaultTitle(asked)}に、参加の申し込みがあります`
        : handed
          ? handed.role === 'manager'
            ? `${namesText([handed.handover?.name ?? null])}が、オーナーを引き受けました`
            : `${vaultTitle(handed)}のオーナーを、譲り受けてほしいと頼まれています`
          : ready
            ? `${vaultTitle(ready)}の、オーナーになれます`
            : cancelled
              ? `${namesText([cancelled.successor?.name ?? null])}の引き継ぎの申し出は、取りやめになりました`
              : stale
                ? `${leftText(stale)}鍵を入れ替えてください`
                : doubted
                  ? `${vaultTitle(doubted)}の鍵を確かめられません`
                  : waiting && `${vaultTitle(waiting)}は、オーナーの確かめを待っています`;
  if (!hidden && !urgent && received) {
    return (
      <div role="status">
        <div className="connection">
          <p>招待が届いています</p>
          {action(receivedPath(received.household), '見る')}
        </div>
      </div>
    );
  }
  return (
    <div role="status">
      {!hidden && shown && (
        <div className="connection">
          <p>{text}</p>
          {action(vaultPath(shown.id), '見る')}
        </div>
      )}
    </div>
  );
}

/** ログインする前の画面に出す案内 */
export function JoinNote({ state: { joining } }: { state: HouseholdState }) {
  return (
    <div role="status">
      {joining && (
        <div className="connection">
          <p>
            <strong>招待のリンクを開きました</strong>
            {joining.step === 'failed'
              ? '読み取れませんでした。ログインした後に、設定の「保管庫」から貼ってください'
              : 'ログインするか登録すると、続きが出ます。この画面を閉じたら、リンクを開き直してください'}
          </p>
        </div>
      )}
    </div>
  );
}
