import type { ReactNode } from 'react';
import type { Household, HouseholdState } from '../application/state.ts';
import type { ScreenProps } from './household-screens.tsx';
import { dateText, namesText, offerText } from './messages.ts';
import { ConfirmButton } from './parts.tsx';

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

/** サーバーを前の時点に戻したので、前のオーナーに戻っている。本人に確かめてもらう */
export function ReturnedOwner({
  households,
  blocked,
  household: { id, members, returned },
}: ScreenProps & { household: Household }) {
  if (!returned) return null;
  if (members.some(({ isSelf, accountId }) => isSelf && accountId === returned.accountId)) {
    return (
      <section className="caution stack">
        <p>
          データを前に戻したため、あなたがオーナーに戻った、と届いています。データを戻したことを運営者に確かめ、ほかの端末で、あなたがメンバーを確かめ直したなら、続けてください。心当たりがなければ、押さないでください。
        </p>
        <ConfirmButton
          label="確かめたので、続ける"
          name="データを戻したことを確かめたので、続ける"
          question="データを戻したことを運営者に確かめ、ほかの端末で、メンバーを確かめ直しましたか。確かめずに続けると、にせのオーナーから鍵を受け取るおそれがあります。"
          confirm="続ける"
          disabled={blocked !== null}
          action={() => households.trustReturned(id, returned.accountId)}
        />
      </section>
    );
  }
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

/** 保管庫の画面に出す、あとを頼む人と、引き継ぎの申し出の様子 (docs/takeover.md) */
export function SuccessorSection({
  household: { role, members, successor, offer },
  enabled,
  onChoose,
  onTakeOver,
}: {
  household: Household;
  /** 新しく選ぶことと、申し出ることができるか */
  enabled: boolean;
  onChoose: () => void;
  onTakeOver: () => void;
}) {
  const owner = members.find((member) => member.role === 'manager');
  const who = namesText([successor?.name ?? null]);
  if (role === 'manager') {
    // まだ 1 人なら、頼める人がいない
    if (!successor && (members.length === 1 || !enabled)) return null;
    return (
      <Section>
        {successor && offer?.step === 'cancelled' && (
          <p className="note">
            {who}
            の引き継ぎの申し出は、あなたが開いたので取りやめになりました。任せるときは「オーナーを譲る」、任せないときは「あとを頼む人」を変えてください。
          </p>
        )}
        <p>あとを頼む人：{successor ? who : '選んでいません'}</p>
        <button
          type="button"
          className="button"
          aria-label={successor ? 'あとを頼む人を変える' : 'あとを頼む人を選ぶ'}
          onClick={onChoose}
        >
          {successor ? '変える' : '選ぶ'}
        </button>
      </Section>
    );
  }
  if (!successor) {
    if (owner) return null;
    return (
      <Section>
        <p>
          あとを頼む人が選ばれていなかったので、オーナーを引き継げません。続けて管理するには、新しい保管庫を作って、中のものを移してください。
        </p>
      </Section>
    );
  }
  const date = offer?.at == null ? '' : dateText(offer.at);
  if (!successor.isSelf) {
    return (
      <Section>
        <p>あとを頼む人：{who}</p>
        {(offer?.step === 'notifying' || offer?.step === 'waiting' || offer?.step === 'ready') && (
          <p className="note">
            {who}が、オーナーの引き継ぎを申し出ています。
            {offer.step === 'waiting' && `${date}から、オーナーになれます。`}
            {offer.step === 'ready' && 'いまは、オーナーになれます。'}
          </p>
        )}
      </Section>
    );
  }
  if (offer?.step === 'ready') {
    return (
      <Section isUrgent>
        <p>オーナーになれます。{date}までに、オーナーになるかどうかを決めてください。</p>
        {!enabled && <p>いまは、引き継ぎを進められません。</p>}
        {enabled && (
          <button type="button" className="button" onClick={onTakeOver}>
            オーナーになる
          </button>
        )}
      </Section>
    );
  }
  const isWaiting = offer?.step === 'notifying' || offer?.step === 'waiting';
  return (
    <Section>
      {offer && !isWaiting && <p className="note">{offerText(offer)}</p>}
      <p>
        {offer?.step === 'notifying'
          ? '引き継ぎを申し出ました。オーナーに、知らせのメールを送っています。'
          : offer?.step === 'waiting'
            ? `引き継ぎを申し出ました。${date}から、オーナーになれます。`
            : owner
              ? `オーナーの${namesText([owner.name])}が、あなたを、あとを頼む人に選んでいます。オーナーが使えなくなったら、引き継ぎを申し出てください。`
              : 'いなくなったオーナーが、あなたを、あとを頼む人に選んでいました。引き継ぎを申し出てください。'}
      </p>
      {enabled && (
        <button type="button" className="button" onClick={onTakeOver}>
          {isWaiting || (offer?.step === 'cancelled' && offer.at !== null)
            ? 'いまの様子を見る'
            : '引き継ぎを申し出る'}
        </button>
      )}
    </Section>
  );
}

function Section({ isUrgent = false, children }: { isUrgent?: boolean; children: ReactNode }) {
  return (
    <section className={isUrgent ? 'caution stack' : 'stack'}>
      <h2 className="subheading">オーナーの引き継ぎ</h2>
      {children}
    </section>
  );
}

/** 自分がオーナーだった保管庫を、引き継がれた。「知らせ」が残っている間だけ出す */
export function TakenOverNote({
  household: { id, takenOverBy },
  notices,
}: {
  household: Household;
  notices: HouseholdState['notices'];
}) {
  const isRecent =
    notices?.household === id && notices.found.some(({ kind }) => kind === 'taken-over');
  if (takenOverBy === null || !isRecent) return null;
  return (
    <p className="note">
      {namesText([takenOverBy])}
      が、オーナーを引き継ぎました。あなたは「編集できる」人として、今までどおり使えます。
    </p>
  );
}
