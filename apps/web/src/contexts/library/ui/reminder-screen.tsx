import { useState } from 'react';
import { comingRound, nextNoticeAt } from '../../reminder/index.ts';
import { doableRound, isTo, keyOf, signalOf } from '../application/reminders.ts';
import { isToNobody } from '../application/schedule-input.ts';
import { isUnchecked, type ProductEntry, vaultOf, waitsForChoice } from '../application/state.ts';
import { AgentNote } from './agent-note.tsx';
import { Confirm } from './confirm.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  againText,
  agentDeed,
  calledName,
  isSending,
  ITEM_NAMES,
  LOCKED,
  peopleText,
  problemTextFor,
  roundText,
  scheduleText,
  viewOnlyText,
  waitingText,
} from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading, ProblemText, useAction, useShown } from './parts.tsx';
import { DoneButton, Refused, UNSENT_DONE, useNow, useReminders } from './reminders.tsx';
import { VaultFacts } from './vault.tsx';
import { WaitingNote } from './waiting.tsx';

const DRIFTS = {
  stopped: 'お知らせが止まっています',
  outdated: '前の時刻で知らせています',
};

/** 1 つのリマインダー */
export function ReminderScreen({
  library,
  state,
  navigation,
  writable,
  delivery,
  entry,
  onBack,
  onGone,
  onRemoved,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable' | 'delivery'> & {
  entry: ProductEntry;
  onBack: () => void;
  onGone: () => void;
  onRemoved: (entry: ProductEntry) => void;
}) {
  const shown = useShown();
  const now = useNow();
  const reminders = useReminders();
  const { enabled, done, unsent, refused, drifts } = reminders.state;
  const [checked, setChecked] = useState(false);
  const { id, product, locked, waiting } = entry;
  const { note, schedule } = product;
  const vault = vaultOf(state, entry);
  const viewOnly = vault?.canChange === false;
  const canEdit = writable && !viewOnly && locked === null;
  const key = keyOf(entry);
  const signal = signalOf(entry);
  const through = done[key] ?? null;
  const isMine = signal !== undefined && isTo(signal, reminders.accountId);
  const round = enabled && (isMine || !viewOnly) ? doableRound(entry, done, now) : undefined;
  const nextAt = signal && nextNoticeAt(signal, through, now);
  const drift = canEdit && waiting === null ? drifts.get(key) : undefined;
  const isNobody = signal !== undefined && isToNobody(signal, vault?.people ?? []);
  return (
    <>
      <BackBar onBack={onBack}>
        {!viewOnly && enabled && (
          <button
            type="button"
            className="bar-action"
            aria-disabled={!canEdit}
            onClick={() => {
              if (canEdit) navigation.goTo(`${productPath(id)}/edit`);
            }}
          >
            直す
          </button>
        )}
      </BackBar>
      <main className="column screen product">
        <div className="product-title">
          <div>
            <Heading>{calledName(product)}</Heading>
            {product.agent?.action === 'added' && (viewOnly || !isUnchecked(entry)) && (
              <p>{agentDeed(product.agent)}</p>
            )}
            {vault && <VaultFacts entry={entry} vault={vault} />}
          </div>
        </div>
        <div role="status">{checked && <p className="note">確かめました。</p>}</div>
        {viewOnly && <p className="note">{viewOnlyText(vault)}</p>}
        {locked && <p className="note">{LOCKED[locked]}</p>}
        {!enabled && (
          <p className="note">いまは、リマインダーを使えません。知らせも止まっています。</p>
        )}
        {waiting?.step === 'send' && (
          <p role="status" className="waiting">
            {isSending(waiting, delivery) && <span className="spinner" aria-hidden="true" />}
            {waitingText(waiting, delivery)}
          </p>
        )}
        <WaitingNote
          library={library}
          entry={entry}
          viewOnly={viewOnly}
          Link={navigation.Link}
          onGone={() => {
            if (shown()) onGone();
          }}
        />
        {!viewOnly && !waitsForChoice(entry) && (
          <AgentNote
            library={library}
            entry={entry}
            disabled={!canEdit}
            onDone={() => {
              setChecked(true);
            }}
          />
        )}
        {refused.has(key) && (
          <Refused
            name={calledName(product)}
            onClose={() => {
              reminders.forgive(key);
            }}
          />
        )}
        {drift && <Stopped library={library} entry={entry} title={DRIFTS[drift]} />}
        <section className="section" aria-label="知らせること">
          <dl className="facts reminder-facts">
            {schedule && (
              <div className="wide">
                <dt>いつ</dt>
                <dd>{scheduleText(schedule)}</dd>
              </div>
            )}
            {schedule && vault && (
              <div className="wide">
                <dt>だれに</dt>
                <dd>{peopleText(schedule.to, vault, reminders.accountId)}</dd>
              </div>
            )}
            {schedule && (
              <div className="wide">
                <dt>知らせ直す</dt>
                <dd>{againText(schedule.again)}</dd>
              </div>
            )}
            {enabled && signal && !drift && (
              <div className="wide">
                <dt>次に知らせる日時</dt>
                <dd>{nextAt === undefined ? 'もうありません' : roundText(nextAt, now)}</dd>
              </div>
            )}
          </dl>
          {schedule && !signal && (
            <p className="aside">
              新しい版のアプリで決めた時刻です。ここでは、くわしく出せません。
            </p>
          )}
          <div role="status">
            {unsent[key] !== undefined && <p className="note">{UNSENT_DONE}</p>}
          </div>
          {round !== undefined && (
            <div className="reminder-done">
              <p>
                {round <= now
                  ? `${roundText(round, now)} の分が、まだです。`
                  : `${roundText(round, now)} の分`}
              </p>
              <DoneButton
                entry={entry}
                round={round}
                isMain={round <= now}
                onDone={(button) => {
                  navigation.cheer(button.closest('.reminder-done'));
                }}
              />
            </div>
          )}
          {enabled && signal && (nextAt !== undefined || comingRound(signal, through, now)) && (
            <>
              {isNobody && (
                <p className="note">
                  知らせる相手が、もうこの保管庫にいません。
                  {!viewOnly && '「直す」で選び直してください。'}
                </p>
              )}
              {isMine && reminders.delivers === 'off' && (
                <p className="note reminder-note">
                  この端末には、まだ届きません。{reminders.settings}
                </p>
              )}
              <p className="aside">届くのは、知らせを受け取る設定にした端末だけです。</p>
            </>
          )}
        </section>
        {note !== undefined && (
          <section className="section">
            <h2>{ITEM_NAMES.note}</h2>
            <p className="text written">{note}</p>
          </section>
        )}
        {!viewOnly && (
          <div className="stack push-down">
            <Confirm
              label="このリマインダーを消す"
              question={`このリマインダーを消しますか。${
                waiting ? 'まだ送っていない編集は捨てます。' : ''
              }30 日の間は、設定の「消したもの」から戻せます。`}
              answer="消す"
              disabled={!canEdit}
              action={async () => {
                const problem = await library.remove(entry);
                if (!problem && shown()) onRemoved(entry);
                return problem;
              }}
            />
          </div>
        )}
      </main>
    </>
  );
}

/** サーバーの合図が、記録と違う。機能が切だった間や、前の版で直したものが、ここで直る */
function Stopped({
  library,
  entry,
  title,
}: Pick<ScreenProps, 'library'> & { entry: ProductEntry; title: string }) {
  const [busy, problem, run] = useAction();
  return (
    <section className="note stack" aria-label="お知らせの様子">
      <p>
        <strong>{title}</strong>
      </p>
      <ProblemText problem={problem} text={problemTextFor(entry.product)} />
      <button
        type="button"
        className="button"
        aria-disabled={busy}
        onClick={() => {
          run(() => library.signalAgain(entry));
        }}
      >
        もう一度知らせる
      </button>
    </section>
  );
}
