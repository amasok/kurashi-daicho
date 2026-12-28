import { parseHouseholdName } from '@torisetsu/domain/household';
import { useState } from 'react';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { Household, HouseholdState, Invited, Received } from '../application/state.ts';
import { AgentNotice } from './agent-settings.tsx';
import type { ScreenProps } from './household-screens.tsx';
import {
  dateText,
  ownName,
  RECEIVED_PROBLEMS,
  ROLE_NAMES,
  timeText,
  UNKNOWN_NAME,
  UNKNOWN_VAULT,
  vaultTitle,
} from './messages.ts';
import { BackBar, ConfirmButton, Heading, NameField, ProblemText } from './parts.tsx';

/** 届いた名前の招待。だれから何に招かれたかは、鍵を開くと見える */
export function ReceivedScreen({
  invite,
  ...props
}: ScreenProps & {
  /** 開く前の招待。もうなければ undefined */
  invite: Extract<HouseholdState['list'], object>['received'][number] | undefined;
}) {
  const { households, state, blocked, busy, onBack, onSubmit } = props;
  const { received, problem } = state;
  return (
    <>
      <BackBar title={<Heading>届いた招待</Heading>} onBack={onBack} />
      <main className="column screen">
        {received ? (
          <AcceptForm {...props} received={received} />
        ) : !invite ? (
          <>
            <ProblemText problem={problem} texts={RECEIVED_PROBLEMS} />
            <p className="text">
              この招待は、もうありません。受けたか断ったか、取り消されたか、期限が切れています。
            </p>
          </>
        ) : (
          <>
            <p className="text">だれから、どの保管庫に招かれたかは、鍵を開くと確かめられます。</p>
            <p className="aside">期限：{timeText(invite.expiresAt)}</p>
            <div className="stack push-down">
              {blocked && <p className="note">{blocked}</p>}
              <ProblemText problem={problem} texts={RECEIVED_PROBLEMS} />
              <button
                type="button"
                className="button button-main"
                aria-busy={busy}
                aria-disabled={busy || blocked !== null}
                onClick={() => {
                  if (busy || blocked) return;
                  households.prepare({});
                  onSubmit({ kind: 'open-invite', household: invite.household });
                }}
              >
                招待を開く
              </button>
              <Decline {...props} household={invite.household} />
            </div>
          </>
        )}
      </main>
    </>
  );
}

function AcceptForm({
  received: { household, name: home, manager, role, members, expiresAt, agentAccess },
  ...props
}: ScreenProps & { received: Received }) {
  const { households, state, blocked } = props;
  const [name, setName] = useState(() => ownName(state));
  const [checked, setChecked] = useState(false);
  const parsed = parseHouseholdName(name);
  return (
    <form
      className="stack grow"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setChecked(true);
        if (parsed && !blocked) void households.accept(parsed);
      }}
    >
      <dl className="facts">
        <div>
          <dt>保管庫</dt>
          <dd>{home ?? UNKNOWN_VAULT}</dd>
        </div>
        <div>
          <dt>招いた人</dt>
          <dd>{manager ?? UNKNOWN_NAME}</dd>
        </div>
        <div>
          <dt>できること</dt>
          <dd>{ROLE_NAMES[role]}</dd>
        </div>
        <div>
          <dt>いまの人数</dt>
          <dd>{members} 人</dd>
        </div>
        <div>
          <dt>期限</dt>
          <dd>{dateText(expiresAt)}</dd>
        </div>
      </dl>
      <p className="text">受けると、すぐに中のものが見えます。</p>
      <AgentNotice agentAccess={agentAccess} />
      <NameField
        label="あなたの名前"
        note="この保管庫の人に見せる名前です。"
        value={name}
        invalid={checked && !parsed}
        onChange={setName}
      />
      <div className="stack push-down">
        {blocked && <p className="note">{blocked}</p>}
        <button type="submit" className="button button-main" aria-disabled={blocked !== null}>
          受ける
        </button>
        <Decline {...props} household={household} />
      </div>
    </form>
  );
}

function Decline({ households, blocked, onBack, household }: ScreenProps & { household: string }) {
  return (
    <ConfirmButton
      label="断る"
      name="招待を断る"
      question="この招待は消えます。後から入るには、もう一度招いてもらいます。"
      confirm="断る"
      disabled={blocked !== null}
      action={async () => {
        const problem = await households.decline(household);
        if (!problem) onBack();
        return problem;
      }}
    />
  );
}

/** 名前で招いて、まだ受けていない人。取り消せる。オーナーだけが開ける */
export function InvitedScreen({
  households,
  blocked,
  onBack,
  household,
  invited: { id, accountId, name, role, expiresAt },
  onReplaceKey,
  onMissed,
}: ScreenProps & {
  household: Household;
  invited: Invited;
  /** 取り消した後、鍵を入れ替える画面へ移る */
  onReplaceKey: () => void;
  /** 招待がもうない。理由を、保管庫の画面に出す */
  onMissed: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<HouseholdErrorCode | null>(null);
  const disabled = saving || blocked !== null;
  const cancel = async (replaceKey: boolean) => {
    if (disabled) return;
    setSaving(true);
    setProblem(null);
    const found = await households.uninvite(household.id, { id, accountId }, replaceKey);
    setSaving(false);
    setProblem(found);
    if (!found) (replaceKey ? onReplaceKey : onBack)();
    else if (found === 'accepted-first' || found === 'not-found') onMissed();
  };
  return (
    <>
      <BackBar title={<Heading>{name ?? UNKNOWN_NAME}</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">{vaultTitle(household)}に招いています。本人が受けると見えます。</p>
        <dl className="facts">
          <div>
            <dt>できること</dt>
            <dd>{ROLE_NAMES[role]}</dd>
          </div>
          <div>
            <dt>期限</dt>
            <dd>{timeText(expiresAt)}</dd>
          </div>
        </dl>
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          <ProblemText problem={problem} />
          {asking ? (
            <>
              <p className="caution">まちがえた人を招いたときは、鍵も入れ替えてください。</p>
              <button
                type="button"
                className="button button-stop"
                aria-disabled={disabled}
                onClick={() => void cancel(false)}
              >
                招待だけを取り消す
              </button>
              <button
                type="button"
                className="button button-stop"
                aria-disabled={disabled}
                onClick={() => void cancel(true)}
              >
                取り消して、鍵を入れ替える
              </button>
              <button
                type="button"
                className="button"
                aria-disabled={saving}
                onClick={() => {
                  if (!saving) setAsking(false);
                }}
              >
                やめる
              </button>
            </>
          ) : (
            <button
              type="button"
              className="button button-stop"
              aria-disabled={disabled}
              onClick={() => {
                if (!disabled) setAsking(true);
              }}
            >
              招待を取り消す
            </button>
          )}
          <span role="status" className="visually-hidden">
            {saving && '処理しています'}
          </span>
        </div>
      </main>
    </>
  );
}
