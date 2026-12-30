import { oneLine } from '@torisetsu/domain/library';

export function DoneButton({
  name,
  disabled,
  isMain,
  onOpen,
}: {
  /** 「うちの車のオイル交換」 */
  name: string;
  disabled: boolean;
  /** 目安の近いものだけを、目立たせる */
  isMain: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-panel="done"
      className={`button button-small${isMain ? ' button-main' : ''}`}
      aria-label={`${name}をやった`}
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onOpen();
      }}
    >
      やった
    </button>
  );
}

export function BoughtButton({
  name,
  disabled,
  onOpen,
}: {
  name: string;
  disabled: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      data-panel="bought"
      className="button button-main button-small"
      aria-label={`${oneLine(name)}を買った`}
      aria-disabled={disabled}
      onClick={() => {
        if (!disabled) onOpen();
      }}
    >
      買った
    </button>
  );
}
