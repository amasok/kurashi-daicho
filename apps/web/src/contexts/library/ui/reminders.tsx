import { createContext, type ReactNode, use, useState, useSyncExternalStore } from 'react';
import type { SignalsState } from '../../reminder/index.ts';
import {
  createPressGuard,
  type DoneRounds,
  keyOf,
  listToday,
  type TodayRow,
} from '../application/reminders.ts';
import { type ProductEntry, shownVaultOf } from '../application/state.ts';
import { ProductImage } from './jpeg.tsx';
import { calledName, type Delivers, roundText } from './messages.ts';
import { productPath } from './navigation.ts';
import type { TopPaneProps } from './top-pane.tsx';
import { WaitingMark } from './waiting-mark.tsx';

export interface RemindersValue {
  readonly state: SignalsState;
  readonly accountId: string;
  /** この端末に、知らせが届くか */
  readonly delivers: Delivers;
  /** 設定の「お知らせ」への道 */
  readonly settings: ReactNode;
  readonly complete: (vaultId: string, recordId: string, through: number) => void;
  /** 断られた「やった」の知らせを閉じる */
  readonly forgive: (key: string) => void;
}

const Reminders = createContext<RemindersValue>({
  state: { enabled: false, done: {}, unsent: {}, refused: new Set(), drifts: new Map() },
  ...{ accountId: '', delivers: 'unavailable', settings: null },
  complete: () => undefined,
  forgive: () => undefined,
});

/** この下の画面で、リマインダーを使えるかと、どこまで済んだか。app/ が渡す */
export const RemindersProvider = Reminders.Provider;
export const useReminders = (): RemindersValue => use(Reminders);

const MINUTE = 60_000;
/** いま。時刻が来たものが、開いたままでも出るように、1 分ごとに変わる */
export const useNow = (): number =>
  useSyncExternalStore(everyMinute, () => Math.floor(Date.now() / MINUTE) * MINUTE);

function everyMinute(listener: () => void): () => void {
  const timer = setInterval(listener, MINUTE / 4);
  document.addEventListener('visibilitychange', listener);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', listener);
  };
}

export const UNSENT_DONE = '「やった」は、まだ送っていません。つながったら送ります。';

/** はじめから見せる数。続きは一覧で見る */
const SHOWN_ROWS = 5;

/** 期限の画面の、帯のすぐ下。自分あてのものがなければ、枠ごと出さない */
export function TodayReminders({ pane, onAll }: { pane: TopPaneProps; onAll: () => void }) {
  const { state, accountId, forgive } = useReminders();
  const now = useNow();
  /** いま済んだ行。印を見せる間だけ残す。送るのは、これを待たない */
  const [gone, setGone] = useState<readonly { row: TodayRow; index: number }[]>([]);
  if (!state.enabled) return null;
  const vaultId = shownVaultOf(pane.state)?.id;
  const entries = pane.state.entries.filter(
    (entry) => vaultId === undefined || entry.vaultId === vaultId,
  );
  const rows = listToday(entries, accountId, state.done, now);
  const shown = rows.slice(0, SHOWN_ROWS);
  for (const { row, index } of gone) {
    if (!shown.some(({ entry }) => entry.id === row.entry.id)) shown.splice(index, 0, row);
  }
  const refused = entries.filter((entry) => state.refused.has(keyOf(entry)));
  return (
    <>
      {shown.length > 0 && (
        <section className="soon-frame" aria-label="きょうのリマインダー">
          <h2>きょうのリマインダー</h2>
          <ul className="items">
            {shown.map((row, index) => {
              const { id } = row.entry;
              return (
                <Row
                  key={id}
                  {...{ row, now, pane }}
                  isGone={gone.some((each) => each.row.entry.id === id)}
                  onDone={() => {
                    setGone((all) => [...all, { row, index }]);
                  }}
                  onGone={() => {
                    setGone((all) => all.filter((each) => each.row.entry.id !== id));
                  }}
                />
              );
            })}
          </ul>
          {rows.length > SHOWN_ROWS && (
            <button type="button" className="button button-small soon-more" onClick={onAll}>
              すべて見る（ほか {rows.length - SHOWN_ROWS} 件）
            </button>
          )}
        </section>
      )}
      {/* 続けて「やった」にする行が、出たり消えたりする知らせでずれないように、枠の下に置く */}
      <UnsentDones entries={entries} unsent={state.unsent} />
      {refused.map((entry) => (
        <Refused
          key={entry.id}
          name={calledName(entry.product)}
          onClose={() => {
            forgive(keyOf(entry));
          }}
        />
      ))}
    </>
  );
}

/** 押したものは枠から消えるので、送れていないことを、ここで伝える */
function UnsentDones({
  entries,
  unsent,
}: {
  entries: readonly ProductEntry[];
  unsent: DoneRounds;
}) {
  const names = entries
    .filter((entry) => unsent[keyOf(entry)] !== undefined)
    .map(({ product }) => `「${calledName(product)}」`);
  return (
    <div role="status">
      {names.length > 0 && (
        <p className="note">
          {names.join('')}の{UNSENT_DONE}
        </p>
      )}
    </div>
  );
}

export function Refused({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <div role="alert" className="note stack">
      <p>「{name}」の「やった」は送れませんでした。</p>
      <button type="button" className="button button-small" onClick={onClose}>
        閉じる
      </button>
    </div>
  );
}

function Row({
  row: { entry, round },
  now,
  pane: { navigation, vaultNameOf, selected, delivery },
  isGone,
  onDone,
  onGone,
}: {
  row: TodayRow;
  now: number;
  pane: TopPaneProps;
  /** もう済んでいて、印を見せている */
  isGone: boolean;
  onDone: () => void;
  onGone: () => void;
}) {
  const { id, product, waiting } = entry;
  const vault = vaultNameOf(entry);
  const { complete } = useReminders();
  return (
    <li inert={isGone} className={isGone ? 'cheering' : undefined}>
      <navigation.SwipeDone
        disabled={isGone}
        onDone={(at) => {
          if (!guard.swipe(keyOf(entry), at)) return;
          onDone();
          complete(entry.vaultId, id, round);
        }}
      >
        <div className="soon-row">
          <navigation.Link to={productPath(id)} aria-current={id === selected ? 'page' : undefined}>
            <ProductImage product={product} width={46} />
            <span className="item-text">
              <strong>{calledName(product)}</strong>
              <span>{roundText(round, now)}</span>
              {vault !== undefined && <span>{vault}</span>}
              <WaitingMark waiting={waiting} delivery={delivery} />
            </span>
          </navigation.Link>
          <DoneButton
            entry={entry}
            round={round}
            isMain={round <= now}
            onDone={() => {
              navigation.cheer(null);
              onDone();
            }}
          />
        </div>
      </navigation.SwipeDone>
      {isGone && (
        <navigation.Cheer
          onEnd={() => {
            guard.shift(performance.now());
            onGone();
          }}
        />
      )}
    </li>
  );
}

const guard = createPressGuard();

/** 押すと、すぐに済みになる。つながっていなくても押せる */
export function DoneButton({
  entry,
  round,
  isMain,
  onDone,
}: {
  entry: ProductEntry;
  round: number;
  isMain: boolean;
  /** 済みにする直前に呼ぶ */
  onDone: (button: Element) => void;
}) {
  const { complete } = useReminders();
  const { id, vaultId, product } = entry;
  return (
    <button
      type="button"
      className={`button button-small${isMain ? ' button-main' : ''}`}
      aria-label={`「${calledName(product)}」をやった`}
      onClick={({ timeStamp, currentTarget }) => {
        if (!guard.press(keyOf(entry), timeStamp)) return;
        onDone(currentTarget);
        complete(vaultId, id, round);
      }}
    >
      やった
    </button>
  );
}
