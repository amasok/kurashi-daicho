import { oneLine } from '@torisetsu/domain/library';
import { type ListItem, sortVaults } from '../application/lists.ts';
import type { HolderChoice } from '../application/assets.ts';
import type { Holder } from '../application/ports.ts';
import { type LibraryState, shownVaultOf } from '../application/state.ts';
import { vaultName } from './messages.ts';

/** 絞り込みの印。1 つだけを選ぶ */
export function Filter<T extends string>({
  label,
  options,
  chosen,
  onChoose,
}: {
  label: string;
  options: readonly (readonly [value: T | null, text: string])[];
  chosen: T | null;
  onChoose: (value: T | null) => void;
}) {
  return (
    <div className="filter" role="group" aria-label={label}>
      {options.map(([value, text]) => (
        <button
          key={value ?? ''}
          type="button"
          aria-pressed={value === chosen}
          onClick={() => {
            onChoose(value);
          }}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** 保管庫の切り替え。1 つしかなければ出さない */
export function VaultFilter({
  state,
  items,
  onChoose,
}: {
  state: Pick<LibraryState, 'vaults' | 'shownVault'>;
  /** 使っているもの。多い保管庫から並べる */
  items: readonly ListItem[];
  onChoose: (vaultId: string | null) => void;
}) {
  if (state.vaults.length < 2) return null;
  return (
    <Filter
      label="保管庫"
      options={[
        [null, 'すべて'],
        ...sortVaults(state.vaults, items, vaultName).map(
          (vault) => [vault.id, vaultName(vault)] as const,
        ),
      ]}
      chosen={shownVaultOf(state)?.id ?? null}
      onChoose={onChoose}
    />
  );
}

export const holderName = (holder: Holder): string =>
  holder === null ? '持ち主なし' : oneLine(holder);

/** 資産の「だれの分」。いくつでも選べる。`holderChoice` の結果を渡し、選んだものは `prefer` で残す */
export function HolderFilter({
  options,
  chosen,
  onChoose,
}: HolderChoice & { onChoose: (holders: readonly Holder[]) => void }) {
  if (options.length === 0) return null;
  return (
    <fieldset className="chips holder-filter">
      <legend>だれの分（いくつでも選べます）</legend>
      <label>
        <input
          type="checkbox"
          checked={chosen.length === 0}
          onChange={() => {
            onChoose([]);
          }}
        />
        <span>みんな</span>
      </label>
      {options.map((option) => (
        <label key={option ?? ''}>
          <input
            type="checkbox"
            checked={chosen.includes(option)}
            onChange={({ target }) => {
              onChoose(
                target.checked ? [...chosen, option] : chosen.filter((each) => each !== option),
              );
            }}
          />
          <span>{holderName(option)}</span>
        </label>
      ))}
    </fieldset>
  );
}
