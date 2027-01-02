import { deletedDocuments, type Product, withoutExpired } from '@torisetsu/domain/library';
import { useMemo, useState } from 'react';
import type { Library } from '../application/library.ts';
import {
  canMove,
  type LibraryState,
  type ProductEntry,
  type VaultChoice,
  writableVaults,
} from '../application/state.ts';
import { cutLinks } from '../application/target-links.ts';
import { usePanel } from './sections.tsx';
import { EntryPanel, Radios, useEntryForm } from './fields.tsx';
import {
  arrivedText,
  calledName,
  moveProblemText,
  movedText,
  seenAfterText,
  unseenAfterText,
  vaultChoiceText,
  vaultName,
} from './messages.ts';

/** はじめから名前を出す数 */
const SHOWN_NAMES = 3;

const MISTAKES = { vault: 'いまとは違う保管庫を選んでください。' };

/** 「車」「家」ほか 2 件 */
const namesOf = (entries: readonly ProductEntry[]): string => {
  const rest = entries.length - SHOWN_NAMES;
  const names = entries.slice(0, SHOWN_NAMES).map(({ product }) => `「${calledName(product)}」`);
  return `${names.join('')}${rest > 0 ? `ほか ${String(rest)} 件` : ''}`;
};

/** 移すと切れる、契約と消耗品のひも付け */
function CutNote({
  state,
  entries,
  to,
}: {
  state: LibraryState;
  entries: readonly ProductEntry[];
  to: VaultChoice;
}) {
  const { targets, unnamed, waiting, contracts, supplies } = useMemo(
    () => cutLinks(state, entries, to.id),
    [state, entries, to.id],
  );
  const left = [
    contracts.length > 0 && (['契約', `続いている契約${namesOf(contracts)}`] as const),
    supplies.length > 0 && (['消耗品', `使っている消耗品${namesOf(supplies)}`] as const),
  ].filter((each) => each !== false);
  return (
    <>
      {targets.length > 0 && (
        <p>
          対象の{namesOf(targets)}
          とのひも付けは外れます。先に対象を同じ保管庫へ移すと、付いたまま移せます。
        </p>
      )}
      {unnamed > 0 && <p>消したか見つからない対象 {unnamed} 件とのひも付けも外れます。</p>}
      {waiting > 0 && (
        <p>
          まだ読み込めていない対象 {waiting}{' '}
          件とのひも付けも外れます。受け取り終わってから移すと、付いたまま移せることがあります。
        </p>
      )}
      {left.map(([kind, text]) => (
        <p key={kind}>
          {text}は移らず、ひも付けが切れます。{kind}も後から同じ保管庫へ移せば、つながります。
        </p>
      ))}
    </>
  );
}

/** 移すと、だれが見られなくなり、だれが見られるようになるか */
function Audience({
  state,
  from,
  to,
  entries,
}: {
  state: LibraryState;
  from: readonly VaultChoice[];
  to: VaultChoice;
  entries: readonly ProductEntry[];
}) {
  const hasDeleted = entries.some(
    ({ product, expired }) =>
      deletedDocuments(withoutExpired(product as Product, expired)).length > 0,
  );
  return (
    <div className="note" role="status">
      {from.some(({ isPersonal }) => !isPersonal) && <p>{unseenAfterText(from)}</p>}
      <p>{seenAfterText(to)}</p>
      {!to.isPersonal && hasDeleted && (
        <p>消したばかりの書類も一緒に移るので、戻せる間は、この人たちにも見えます。</p>
      )}
      <CutNote state={state} entries={entries} to={to} />
    </div>
  );
}

function Destinations({
  vaults,
  value,
  field,
  onChange,
}: {
  vaults: readonly VaultChoice[];
  value: string;
  field: ReturnType<ReturnType<typeof useEntryForm>['field']>;
  onChange: (id: string) => void;
}) {
  return (
    <Radios
      {...field}
      legend="移す先"
      value={value}
      options={vaults.map((vault) => [vault.id, vaultChoiceText(vault)] as const)}
      onChange={onChange}
    />
  );
}

interface Props {
  readonly library: Library;
  readonly state: LibraryState;
  readonly entry: ProductEntry;
  readonly vault: VaultChoice;
  readonly disabled: boolean;
  readonly onMoved: (text: string) => void;
}

/** 別の保管庫へ移す。移す先がなければ出さない */
export function Move(props: Props) {
  const [card, panel, setPanel] = usePanel<'move'>();
  const { state, entry, vault, disabled } = props;
  if (!writableVaults(state.vaults).some(({ id }) => id !== vault.id)) return null;
  if (!canMove(entry, vault)) {
    return <p className="aside">別の保管庫へ移せるのは、入れた人とオーナーだけです。</p>;
  }
  return (
    <div ref={card}>
      {panel === null ? (
        <button
          type="button"
          data-panel="move"
          className="button button-text"
          aria-disabled={disabled}
          onClick={() => {
            if (!disabled) setPanel('move');
          }}
        >
          別の保管庫へ移す
        </button>
      ) : (
        <MovePanel
          {...props}
          onClose={() => {
            setPanel(null);
          }}
        />
      )}
    </div>
  );
}

function MovePanel({
  library,
  state,
  entry,
  vault,
  disabled,
  onMoved,
  onClose,
}: Props & { onClose: () => void }) {
  const [chosen, setChosen] = useState(vault.id);
  const vaults = writableVaults(state.vaults);
  const to = vaults.find(({ id }) => id === chosen && id !== vault.id);
  const form = useEntryForm({
    mistakes: MISTAKES,
    disabled,
    problemText: moveProblemText,
    check: () => (to ? null : 'vault'),
    save: async () => {
      if (!to) return 'destination-unavailable';
      const problem = await library.move(entry, to.id);
      if (!problem) onMoved(arrivedText(to));
      return problem;
    },
  });
  return (
    <EntryPanel
      label="別の保管庫へ移す"
      form={form}
      disabled={disabled}
      answer="移す"
      intro={`移すと、見られる人が変わります。いまは「${vaultName(vault)}」に入っています。`}
      onClose={onClose}
    >
      <Destinations
        vaults={vaults}
        value={chosen}
        field={form.field('vault')}
        onChange={setChosen}
      />
      {to && <Audience state={state} from={[vault]} to={to} entries={[entry]} />}
    </EntryPanel>
  );
}

/** 一覧で選んだものを、まとめて移す */
export function MoveChosen({
  library,
  state,
  entries,
  chosen,
  onChoose,
  disabled,
  onMoved,
  onClose,
}: {
  library: Library;
  state: LibraryState;
  entries: readonly ProductEntry[];
  /** 移す先の保管庫の ID。まだ選んでいなければ空 */
  chosen: string;
  onChoose: (id: string) => void;
  disabled: boolean;
  /** 1 つでも移せたか、残りがある */
  onMoved: (text: string, left: readonly string[]) => void;
  onClose: () => void;
}) {
  const vaults = writableVaults(state.vaults);
  /** 移している間は、移し終わったものが一覧から消えていく */
  const [running, setRunning] = useState<{ done: number; all: number } | null>(null);
  const to = vaults.find(({ id }) => id === chosen);
  const moving = entries.filter(({ vaultId }) => vaultId !== chosen);
  const form = useEntryForm({
    mistakes: {
      vault: '移す先を選んでください。',
      entries: '移すものを、一覧から選んでください。',
    },
    disabled,
    problemText: moveProblemText,
    check: () => (!to ? 'vault' : moving.length === 0 ? 'entries' : null),
    save: async () => {
      if (!to) return 'destination-unavailable';
      setRunning({ done: 0, all: moving.length });
      const result = await library
        .moveAll(moving, to.id, (done) => {
          setRunning({ done, all: moving.length });
        })
        .finally(() => {
          setRunning(null);
        });
      if (result.moved === 0) return result.problem;
      onMoved(movedText(result, to), result.left);
      return null;
    },
  });
  const from = state.vaults.filter(({ id }) => moving.some(({ vaultId }) => vaultId === id));
  const count = running?.all ?? moving.length;
  return (
    <EntryPanel
      label="まとめて移す"
      form={form}
      disabled={disabled}
      answer={count > 0 ? `${String(count)} 件を移す` : '移す'}
      intro="移すものを、下の一覧から選んでください。移すと、見られる人が変わります。"
      onClose={onClose}
    >
      <Destinations
        vaults={vaults}
        value={chosen}
        field={form.field('vault')}
        onChange={onChoose}
      />
      {to && !running && moving.length > 0 && (
        <Audience state={state} from={from} to={to} entries={moving} />
      )}
      <p role="status" className="aside">
        {running
          ? `${String(running.all)} 件のうち ${String(running.done)} 件を移しました。`
          : `${String(entries.length)} 件を選んでいます。`}
      </p>
    </EntryPanel>
  );
}
