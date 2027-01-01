import type { Households } from '../application/household.ts';
import type { JobKind, Sending } from '../application/state.ts';
import { Heading, ProblemText } from './parts.tsx';

const TITLES: Record<JobKind, { readonly sending: string; readonly unknown: string }> = {
  create: { sending: '保管庫を作っています', unknown: '保管庫を作れたか' },
  invite: { sending: '招待を作っています', unknown: '招待を作れたか' },
  'invite-by-name': { sending: '招いています', unknown: '招けたか' },
  accept: { sending: '参加しています', unknown: '参加できたか' },
  join: { sending: '申し込んでいます', unknown: '申し込めたか' },
  approve: { sending: '参加を認めています', unknown: '参加を認めたか' },
  rotate: { sending: '鍵を入れ替えています', unknown: '鍵を入れ替えたか' },
  raise: { sending: 'できることを変えています', unknown: 'できることを変えたか' },
  'allow-agents': {
    sending: 'エージェントの設定を変えています',
    unknown: 'エージェントの設定を変えたか',
  },
  'take-over': { sending: 'オーナーを引き受けています', unknown: '引き受けたか' },
  'hand-over': { sending: 'オーナーを替えています', unknown: 'オーナーを替えたか' },
  'choose-successor': {
    sending: 'あとを頼む人を変えています',
    unknown: 'あとを頼む人を変えたか',
  },
  'offer-takeover': { sending: '引き継ぎを申し出ています', unknown: '申し出たか' },
  'complete-takeover': { sending: 'オーナーを引き継いでいます', unknown: 'オーナーになったか' },
  disband: { sending: '保管庫をなくしています', unknown: '保管庫をなくしたか' },
};

/** 送ってから、結果が分かるまで */
export function SendingScreen({
  households,
  sending: { kind, step, problem },
  onGiveUp,
}: {
  households: Households;
  sending: Sending;
  onGiveUp: () => void;
}) {
  if (step === 'sending') {
    return (
      <main className="column screen">
        <Heading>{TITLES[kind].sending}</Heading>
        <p className="text">返事を待っています。この画面を閉じないでください。</p>
      </main>
    );
  }
  return (
    <main className="column screen">
      <Heading>
        {TITLES[kind].unknown}
        <br />
        確かめられません
      </Heading>
      <p className="text">
        送った後に、返事が届きませんでした。この画面を閉じずに、もう一度確かめてください。2
        重に送ることはありません。
      </p>
      <div className="stack push-down">
        <ProblemText problem={problem} />
        <button
          type="button"
          className="button button-main"
          onClick={() => {
            void households.retry();
          }}
        >
          もう一度確かめる
        </button>
        <button type="button" className="button button-text" onClick={onGiveUp}>
          確かめずにやめる
        </button>
      </div>
    </main>
  );
}
