import { useState } from 'react';
import type { HouseholdErrorCode } from '../application/ports.ts';
import type { Handover, Household, Member } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import { HANDOVER_PROBLEMS, namesText, timeText, vaultTitle } from './messages.ts';
import { BackBar, ConfirmButton, ConfirmedName, Heading, ProblemText } from './parts.tsx';

/** 保管庫の画面に出す、譲る頼みの知らせ */
export function HandoverNote({
  household: { handover, members, role },
  onOpen,
}: {
  household: Household;
  /** 頼まれた人を渡す */
  onOpen: (accountId: string) => void;
}) {
  if (!handover) return null;
  const { accountId, name, isAccepted } = handover;
  const isOwner = role === 'manager';
  const owner = members.find((member) => member.role === 'manager');
  const text = isOwner
    ? isAccepted
      ? `${namesText([name])}が引き受けました。まだ替わっていません。`
      : `${namesText([name])}に、オーナーを譲り受けてほしいと頼んでいます。`
    : isAccepted
      ? `オーナーを引き受けました。${namesText([owner?.name ?? null])}がもう一度確かめると替わります。`
      : `${namesText([owner?.name ?? null])}が、オーナーを譲り受けてほしいと頼んでいます。`;
  // こちらの番なら目立たせる
  const isWaiting = isOwner === isAccepted;
  return (
    <section className={isWaiting ? 'caution' : 'note stack'}>
      <p>{text}</p>
      <button
        type="button"
        className="button"
        onClick={() => {
          onOpen(accountId);
        }}
      >
        {isWaiting ? (isOwner ? 'オーナーを替える' : '頼みを見る') : 'いまの様子を見る'}
      </button>
    </section>
  );
}

/** オーナーが、譲る相手に頼み、引き受けてもらったら替える */
export function HandOverScreen({
  household,
  member,
  onEnded,
  ...props
}: ScreenProps & { household: Household; member: Member; onEnded: () => void }) {
  const { households, state, blocked, busy, onBack, onSubmit } = props;
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<HouseholdErrorCode | null>(null);
  const { handover } = household;
  const asked = handover?.accountId === member.accountId ? handover : null;
  const who = namesText([member.name]);
  const disabled = busy || saving || blocked !== null;
  const ask = async () => {
    if (disabled) return;
    setSaving(true);
    setProblem(null);
    const found = await households.askHandover(household.id, member.accountId);
    setSaving(false);
    setProblem(found);
  };
  return (
    <>
      <BackBar title={<Heading>オーナーを譲る</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">
          {vaultTitle(household)}のオーナーを、{who}に譲ります。
          <ConfirmedName member={member} members={household.members} />
        </p>
        <ul className="points">
          <li>{who}が引き受けた後、あなたがもう一度確かめると替わります</li>
          <li>あなたは「編集できる」人として残ります</li>
          <li>招待は作り直しになります</li>
        </ul>
        <div role="status">
          {asked && (
            <p className="note">
              {asked.isAccepted
                ? `${who}が引き受けました。`
                : `${who}の返事を待っています。まだ何も替わっていません。`}
              <br />
              期限：{timeText(asked.expiresAt)}
            </p>
          )}
        </div>
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          <ProblemText problem={problem ?? state.problem} texts={HANDOVER_PROBLEMS} />
          {asked?.isAccepted && (
            <button
              type="button"
              className="button button-main"
              aria-disabled={disabled}
              onClick={() => {
                if (disabled) return;
                households.prepare({});
                onSubmit({
                  ...{ kind: 'hand-over', household: household.id },
                  ...{ member: member.accountId, request: asked.id },
                });
              }}
            >
              オーナーを替える
            </button>
          )}
          {asked ? (
            <EndHandover
              {...props}
              household={household}
              handover={asked}
              label="頼みを取り消す"
              question="この頼みは消えます。オーナーは、あなたのままです。"
              confirm="取り消す"
              onEnded={onEnded}
            />
          ) : handover ? (
            <p className="note">
              いまは、{namesText([handover.name])}
              に頼んでいます。先に、その頼みを取り消してください。
            </p>
          ) : member.role !== 'edit' ? (
            <p className="note">
              「見るだけ」の人には譲れません。先に「編集できる」にしてください。
            </p>
          ) : (
            <button
              type="button"
              className="button button-main"
              aria-disabled={disabled}
              onClick={() => void ask()}
            >
              {who}に頼む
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

/** 頼まれた人が、引き受けるか断る */
export function TakeOverScreen({
  household,
  handover,
  onEnded,
  ...props
}: ScreenProps & { household: Household; handover: Handover; onEnded: () => void }) {
  const { households, state, blocked, busy, onBack, onSubmit } = props;
  const owner = household.members.find(({ role }) => role === 'manager');
  const who = namesText([owner?.name ?? null]);
  const disabled = busy || blocked !== null;
  return (
    <>
      <BackBar title={<Heading>オーナーを譲り受ける</Heading>} onBack={onBack} />
      <main className="column screen">
        <p className="text">
          {vaultTitle(household)}の{who}が、オーナーを譲り受けてほしいと頼んでいます。
          {owner && <ConfirmedName member={owner} members={household.members} />}
        </p>
        <h2 className="subheading">オーナーになると</h2>
        <ul className="points">
          <li>人を招く・外す、できることを変える、保管庫をなくすことができます</li>
          <li>抜けた人が入れたものは、あなたの容量に数えます</li>
          <li>抜けるときは、先にだれかに譲ります</li>
          {household.agentAccess && (
            <li>
              エージェントには、
              {household.agentPeople ? '種類「人」も含めて' : '種類「人」を除いて'}
              使わせています。あなたのエージェントも使えるようになります。設定は、あとから変えられます
            </li>
          )}
        </ul>
        <p className="aside">期限：{timeText(handover.expiresAt)}</p>
        <div role="status">
          {handover.isAccepted && (
            <p className="note">引き受けました。{who}がもう一度確かめると替わります。</p>
          )}
        </div>
        <div className="stack push-down">
          {blocked && <p className="note">{blocked}</p>}
          <ProblemText problem={state.problem} />
          {!handover.isAccepted && (
            <button
              type="button"
              className="button button-main"
              aria-disabled={disabled}
              onClick={() => {
                if (disabled) return;
                households.prepare({});
                onSubmit({ kind: 'take-over', household: household.id, request: handover.id });
              }}
            >
              引き受ける
            </button>
          )}
          <EndHandover
            {...props}
            household={household}
            handover={handover}
            label={handover.isAccepted ? '引き受けるのをやめる' : '断る'}
            question={`この頼みは消えます。オーナーは、${who}のままです。`}
            confirm={handover.isAccepted ? 'やめる' : '断る'}
            onEnded={onEnded}
          />
        </div>
      </main>
    </>
  );
}

/** 頼みを消す。オーナーは取り消し、頼まれた人は断る */
function EndHandover({
  households,
  blocked,
  household,
  handover,
  label,
  question,
  confirm,
  onEnded,
}: ScreenProps & {
  household: Household;
  handover: Handover;
  label: string;
  question: string;
  confirm: string;
  onEnded: () => void;
}) {
  return (
    <ConfirmButton
      {...{ label, question, confirm }}
      name={label}
      disabled={blocked !== null}
      action={async () => {
        const problem = await households.cancelHandover(household.id, handover.id);
        // 先に替わっていたら、理由を保管庫の画面に出す
        if (!problem || problem === 'handed-over') onEnded();
        return problem;
      }}
    />
  );
}

/** サーバーを前の時点に戻したので、前のオーナーに戻っている。本人に確かめてもらう */
export function ReturnedOwner({
  households,
  blocked,
  household: { id, returned },
}: ScreenProps & { household: Household }) {
  if (!returned) return null;
  // 名札より、確かめたときの名前のほうが確か。この人に、会うか電話で確かめてもらう
  const name = returned.confirmedName ?? returned.name;
  const who = name === null ? '前のオーナー' : namesText([name]);
  return (
    <section className="caution stack">
      <p>
        データを前に戻したため、オーナーが{who}
        に戻りました。本人に、会うか電話で確かめてから続けてください。この人がもう保管庫を抜けているなら、押さないでください。
      </p>
      <ConfirmButton
        label="確かめたので、続ける"
        name={`${who}に確かめたので、続ける`}
        question={`${who}本人に、会うか電話で確かめましたか。確かめずに続けると、にせの鍵を受け取るおそれがあります。`}
        confirm="続ける"
        disabled={blocked !== null}
        action={() => households.trustReturned(id, returned.accountId)}
      />
    </section>
  );
}
