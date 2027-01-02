import {
  type AgentMark,
  type Conflict,
  currencyOf,
  keepsBalance,
  deleterOf,
  editorOf,
  isEqual,
  isOtherCoinUnit,
  kindOf,
  type Side,
  uncheckedItems,
} from '@torisetsu/domain/library';
import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Chosen } from '../application/editor.ts';
import type { Overlap, ProductEntry, WriteProblem } from '../application/state.ts';
import { useAmountsHidden } from './amount.tsx';
import { ProductImage } from './jpeg.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { useTargetName } from './target-name.ts';
import {
  agentName,
  calledName,
  dateTimeText,
  itemName,
  overlapProblemText,
  showsAmount,
  sideText,
} from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading, ProblemText, useAction, useShown } from './parts.tsx';
import { Missing } from './missing.tsx';

const REASONS: Record<Overlap['origin'], string> = {
  device: 'つながっていない間に、ほかの端末でも同じ所を直していました。',
  server: 'サーバーの内容が、この端末で知っていたものと違います。',
  screen: '入力している間に、ほかの画面か端末でも同じ所を直していました。',
};
const THEIRS: Record<Overlap['origin'], string> = {
  device: 'ほかの端末',
  server: 'サーバー',
  screen: 'ほかの画面か端末',
};

/** 長くなるので、小さな字で、改行も出すもの */
const WRITTEN: readonly Conflict['item'][] = [
  'note',
  'warranty',
  'document',
  'link',
  'siteUrl',
  'deadline',
  'payment',
  'history',
  'cancellation',
  'disposal',
  'purchase',
  'stock',
  'care',
  'careLog',
  'asset',
  'lot',
  'trade',
  'stockSplit',
  'dividend',
  'dividendLog',
  'benefit',
  'fuel',
  'vehicle',
  'vehicleNumbers',
];

/** 送信待ちの重なり。選び終わるまで、自分の変更は消さない */
export function OverlapScreen({
  library,
  state,
  navigation,
  entry,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation'> & { entry: ProductEntry | null }) {
  const shown = useShown();
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry) return <Missing state={state} entry={null} navigation={navigation} onBack={back} />;
  const { id, waiting } = entry;
  if (waiting?.step !== 'choose') {
    return (
      <>
        <BackBar onBack={back} />
        <main className="column screen">
          <Heading>いまは、選ぶものはありません</Heading>
        </main>
      </>
    );
  }
  return (
    <OverlapPicker
      // 選んでいる間に相手がまた変わったら、はじめから選び直してもらう
      key={waiting.seen}
      overlap={waiting}
      onBack={back}
      onChoose={async ({ choices, seen }) => {
        const problem = await library.choose(id, seen, choices);
        if (!problem && shown()) back();
        return problem;
      }}
    />
  );
}

/** 重なった所を 1 つずつ見せて、残すほうを選んでもらう */
export function OverlapPicker({
  overlap,
  onBack,
  onChoose,
}: {
  overlap: Overlap;
  onBack: () => void;
  onChoose: (chosen: Chosen) => Promise<WriteProblem | null>;
}) {
  const { origin, mine, theirs, seen } = overlap;
  // 消すと決まれば、ほかは聞かなくてよい
  const conflicts = [...overlap.conflicts].sort(
    (a, b) => Number(b.item === 'deletion') - Number(a.item === 'deletion'),
  );
  const [index, setIndex] = useState(0);
  const [choices, setChoices] = useState<Chosen['choices']>({});
  const [side, setSide] = useState<Side>('mine');
  const [busy, problem, run] = useAction();
  /** 隠したままでは、どちらを残すか決められない。ここだけで見られるようにする */
  const [revealed, setRevealed] = useState(false);
  const hidesAmounts = useAmountsHidden() && !revealed;
  const targetName = useTargetName();
  const name = useId();
  const form = useRef<HTMLFormElement>(null);
  const conflict = conflicts[index];
  if (!conflict) return null;
  const agent = agentOf(conflict, theirs);
  /** どちらも同じ「•••円」に見えるので、見るまで選ばせない */
  const isUnseen = hidesAmounts && showsAmount(conflict);

  const submit = () => {
    if (isUnseen) return;
    const chosen = { ...choices, [conflict.key]: side };
    const removes = conflict.item === 'deletion' && conflict.deletedBy === side;
    if (!removes && index + 1 < conflicts.length) {
      setChoices(chosen);
      setSide('mine');
      setIndex(index + 1);
    } else {
      run(() => onChoose({ choices: chosen, seen }));
    }
  };
  return (
    <>
      <BackBar title="変更が重なりました" onBack={onBack} />
      <main className="column screen">
        <Heading key={conflict.key} className="heading overlap-heading">
          {conflict.item === 'deletion' ? (
            <>
              {calledName(mine)}を
              <br />
              残しますか、消しますか
            </>
          ) : (
            <>
              {calledName(mine)}の「{itemName(conflict.item, kindOf(mine))}」は
              <br />
              どちらが正しいですか
            </>
          )}
        </Heading>
        <p className="text">{reasonOf(conflict, origin, agent)}</p>
        <form
          ref={form}
          className="stack grow"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <fieldset className="options">
            <legend>残すほう</legend>
            {(['mine', 'theirs'] as const).map((option) => {
              const { deletedAt, editedAt } = option === 'mine' ? mine : theirs;
              const place =
                option === 'mine' ? 'この端末' : agent ? agentName(agent) : THEIRS[origin];
              const at =
                conflict.item === 'deletion'
                  ? (deletedAt ?? editedAt)
                  : option === 'theirs' && agent
                    ? agent.at
                    : editedAt;
              return (
                <label key={option} className="option">
                  <input
                    type="radio"
                    name={name}
                    value={option}
                    checked={side === option}
                    onChange={() => {
                      setSide(option);
                    }}
                  />
                  {conflict.item === 'picture' && (
                    <ProductImage product={option === 'mine' ? mine : theirs} width={76} />
                  )}
                  <span>
                    <strong className={WRITTEN.includes(conflict.item) ? 'written' : undefined}>
                      {sideText(
                        conflict,
                        option,
                        option === 'mine' ? mine : theirs,
                        option === 'mine' ? theirs : mine,
                        hidesAmounts,
                        targetName,
                      )}
                    </strong>
                    <span>
                      {origin === 'screen' && option === 'mine' ? 'いまの入力' : place}、
                      {dateTimeText(at)}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          {conflict.item === 'asset' &&
            currencyOf(conflict.mine) !== currencyOf(conflict.theirs) && (
              <p className="note">
                {keepsBalance(conflict.mine)
                  ? '円とドルが違います。選ばなかったほうの通貨で入れた残高と分配金は消えます。'
                  : '円とドルが違います。選ばなかったほうの通貨で入れた額は消えます。数は残ります。'}
              </p>
            )}
          {conflict.item === 'asset' && isOtherCoinUnit(conflict.mine, conflict.theirs) && (
            <p className="note">
              数の持ち方が違います。選ばなかったほうの持ち分・売買・値段は消えます。
            </p>
          )}
          {isUnseen && (
            <>
              <p className="aside">金額を隠しています。見てから、残すほうを選んでください。</p>
              <button
                type="button"
                className="button"
                onClick={() => {
                  // このボタンは消えるので、フォーカスを選ぶ所へ移す。先に見せて、金額を読み上げさせる
                  flushSync(() => {
                    setRevealed(true);
                  });
                  form.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
                }}
              >
                選ぶ間だけ金額を見る
              </button>
            </>
          )}
          <div className="stack push-down">
            <ProblemText problem={problem} text={overlapProblemText(mine)} />
            {conflicts.length > 1 && (
              <p className="aside centered">
                {conflicts.length} つのうち {index + 1} つ目
              </p>
            )}
            <button
              type="submit"
              className="button button-main"
              aria-busy={busy}
              aria-disabled={busy || isUnseen}
            >
              これを残す
            </button>
          </div>
        </form>
      </main>
    </>
  );
}

/** 相手の値を入れたか、製品を消したエージェント。人が確かめたか、人がしたことなら undefined */
function agentOf(conflict: Conflict, theirs: Overlap['theirs']): AgentMark | undefined {
  if (conflict.item === 'deletion') {
    return conflict.deletedBy === 'theirs' ? deleterOf(theirs) : editorOf(theirs);
  }
  if (uncheckedItems(theirs).includes(conflict.key)) return theirs.agent;
  // 会社のことと配当性向には、印が付かない
  const isRoutine =
    conflict.item === 'asset' &&
    (['profile', 'payoutRatio'] as const).some(
      (name) => !isEqual(conflict.mine?.[name], conflict.theirs?.[name]),
    );
  return isRoutine ? editorOf(theirs) : undefined;
}

function reasonOf(
  conflict: Conflict,
  origin: Overlap['origin'],
  agent: AgentMark | undefined,
): string {
  if (agent && origin !== 'server' && conflict.item !== 'deletion') {
    const when = origin === 'device' ? 'つながっていない間' : '入力している間';
    return `${when}に、${agentName(agent)} も同じ所を直していました。`;
  }
  if (conflict.item !== 'deletion') return REASONS[origin];
  const { deletedBy } = conflict;
  if (origin === 'server') {
    return deletedBy === 'mine'
      ? 'この端末では消してありますが、サーバーには残っています。'
      : 'サーバーでは消してありますが、この端末には残っています。';
  }
  const other = agent ? `${agentName(agent)} が` : `${THEIRS[origin]}で`;
  return deletedBy === 'mine'
    ? `この端末で消しましたが、${other}直していました。`
    : `${other}消していました。消すほうを選ぶと、まだ送っていない変更は捨てます。`;
}
