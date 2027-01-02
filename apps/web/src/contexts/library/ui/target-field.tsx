import { type ContractTarget, type LinkingKind, MAX_TARGETS } from '@torisetsu/domain/library';
import { useId, useState } from 'react';
import type { LibraryState } from '../application/state.ts';
import {
  type LinkedTarget,
  linkedTargets,
  searchChoices,
  targetChoices,
  toTarget,
} from '../application/targets.ts';
import { calledName } from './messages.ts';
import { Icon } from './pictures.tsx';
import { LOST_TARGETS, targetNote } from './related.tsx';

/** 1 度に並べる数。これより多ければ、名前で探してもらう */
const SHOWN_CHOICES = 30;
/** これより多ければ、探す欄を出す */
const FEW_CHOICES = 6;

const ABOUT: Record<LinkingKind, string> = {
  contract: 'どの製品・車・家・人の契約か。選ぶと、その記録からも開けます。',
  supply: 'どの製品・車・家に使うか。選ぶと、その記録からも開けます。',
};

/** 契約と消耗品の対象を、同じ保管庫の記録から選ぶ。保管庫を替えたら、`key` で作り直す */
export function TargetField({
  state,
  kind,
  vaultId,
  value,
  onChange,
}: {
  state: LibraryState;
  kind: LinkingKind;
  vaultId: string;
  value: readonly ContractTarget[];
  onChange: (targets: readonly ContractTarget[]) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const choices = targetChoices(state.entries, vaultId, kind);
  /** はじめから付いていたもの。外しても、選び直せるように残す */
  const [first] = useState(value);
  const known = [...first, ...value.filter(({ id }) => !first.some((each) => each.id === id))];
  const old = linkedTargets(state, vaultId, kind, known).filter(
    ({ target }) => !choices.some((choice) => choice.id === target.id),
  );
  if (choices.length === 0 && old.length === 0 && value.length === 0) return null;
  const isChosen = (targetId: string) => value.some((target) => target.id === targetId);
  const isFull = value.length >= MAX_TARGETS;
  const isSearching = query.trim() !== '';
  const found = isSearching ? searchChoices(choices, query) : choices;
  const shown = found.slice(0, SHOWN_CHOICES);
  const toggle = (target: ContractTarget) => {
    if (isChosen(target.id)) onChange(value.filter((each) => each.id !== target.id));
    else if (!isFull) onChange([...value, target]);
  };
  const box = (target: ContractTarget, name: string, note: string, isFixed = false) => (
    <li key={target.id}>
      <label className="check-row">
        <input
          type="checkbox"
          checked={isChosen(target.id)}
          disabled={isFixed || (isFull && !isChosen(target.id))}
          onChange={() => {
            toggle(target);
          }}
        />
        <span>
          {name}
          <span className="aside">{note}</span>
        </span>
      </label>
    </li>
  );
  const linked = linkedTargets(state, vaultId, kind, value);
  return (
    <fieldset className="share-names stack">
      <legend>対象</legend>
      <p className="aside">{ABOUT[kind]}</p>
      {!open && linked.length > 0 && (
        <ul className="rows" aria-label="選んだ対象">
          {linked.map((each) => (
            <li key={each.target.id}>
              <div>
                <strong>{titleOf(each)}</strong>
                <span>{noteOf(each)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open);
          setQuery('');
        }}
      >
        {open ? '選び終わった' : value.length > 0 ? '対象を変える' : '対象を選ぶ'}
      </button>
      <div id={id} className="stack" hidden={!open}>
        {open && (
          <>
            {choices.length > FEW_CHOICES && (
              <div className="find">
                <Icon name="search" />
                <input
                  type="search"
                  aria-label="対象を名前で探す"
                  placeholder="名前で探す"
                  autoComplete="off"
                  spellCheck={false}
                  enterKeyHint="search"
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                  }}
                  onKeyDown={(event) => {
                    // 探しているだけなので、登録しない
                    if (event.key === 'Enter') event.preventDefault();
                  }}
                />
              </div>
            )}
            <ul className="target-choices" aria-label="対象に選べるもの">
              {!isSearching &&
                old.map((each) =>
                  box(each.target, titleOf(each), noteOf(each), each.status === 'waiting'),
                )}
              {shown.map((entry) =>
                box(toTarget(entry), calledName(entry.product), targetNote(entry)),
              )}
            </ul>
            {found.length > shown.length && (
              <p className="aside">
                ほかに {found.length - shown.length} 件あります。名前で探してください。
              </p>
            )}
          </>
        )}
      </div>
      <p role="status" className="aside">
        {open &&
          (isSearching && found.length === 0
            ? '見つかりません。'
            : isFull
              ? `${String(value.length)} 件を選んでいます。これより多くは選べません。`
              : `${String(value.length)} 件を選んでいます（${String(MAX_TARGETS)} 件まで）。`)}
      </p>
    </fieldset>
  );
}

const titleOf = (each: LinkedTarget): string =>
  each.status === 'shown' ? calledName(each.entry.product) : LOST_TARGETS[each.status].title;
const noteOf = (each: LinkedTarget): string =>
  each.status === 'shown' ? targetNote(each.entry) : LOST_TARGETS[each.status].note;
