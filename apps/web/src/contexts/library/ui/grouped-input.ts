import {
  type ChangeEvent,
  type CompositionEvent,
  type KeyboardEvent,
  useRef,
  useState,
} from 'react';
import { group, regroup, ungroup } from './number-text.ts';

interface Moment {
  readonly text: string;
  readonly caret: number;
}
const endOf = (text: string): Moment => ({ text, caret: text.length });

/**
 * 数の欄に、打っている途中もカンマを付ける。`onChange` へは、カンマのない値を渡す。
 * 押したキーは Android で分からないことがあるので、入力の前と後の文字を比べて決める
 */
export function useGroupedInput(value: string, onChange: (value: string) => void) {
  /** 変換中の文字。書き換えると変換が壊れるので、そのまま出す */
  const [composed, setComposed] = useState<string | null>(null);
  const isComposing = useRef(false);
  const shown = composed ?? group(value);
  /**
   * 元に戻すための控え。欄を書き換えると、ブラウザの控えとずれて、戻したときに古い数字が混ざる。
   * `now` が欄に出ているものと違えば、ほかで変わったので捨てる
   */
  const history = useRef<{ past: Moment[]; now: Moment; future: Moment[] }>(null);
  const historyOf = (text: string) => {
    if (history.current?.now.text !== text) {
      history.current = { past: [], now: endOf(text), future: [] };
    }
    return history.current;
  };

  const put = (input: HTMLInputElement, { text, caret }: Moment) => {
    if (input.value !== text) {
      // React に任せると、カーソルが末尾へ飛ぶ。値が変わらないときは描き直しもないので、ここで置く
      input.value = text;
      if (input.ownerDocument.activeElement === input) input.setSelectionRange(caret, caret);
    }
    const next = ungroup(text);
    if (next !== value) onChange(next);
  };

  /** @param before 打つ前に欄に出ていた文字 */
  const settle = (input: HTMLInputElement, before: string, how?: string) => {
    const caret = input.selectionStart ?? input.value.length;
    const now = regroup({ text: input.value, caret, ...(how !== undefined && { how }) }, before);
    const kept = historyOf(before);
    if (now.text !== before) {
      history.current = { past: [...kept.past, kept.now], now, future: [] };
    }
    put(input, now);
  };

  const travel = (input: HTMLInputElement, direction: 'undo' | 'redo') => {
    const { past, now, future } = historyOf(shown);
    const to = direction === 'undo' ? past.at(-1) : future[0];
    if (to) {
      history.current =
        direction === 'undo'
          ? { past: past.slice(0, -1), now: to, future: [now, ...future] }
          : { past: [...past, now], now: to, future: future.slice(1) };
    }
    put(input, to ?? now);
  };

  return {
    value: shown,
    onCompositionStart: () => {
      isComposing.current = true;
      historyOf(shown);
      setComposed(shown);
    },
    onCompositionEnd: ({ currentTarget }: CompositionEvent<HTMLInputElement>) => {
      isComposing.current = false;
      setComposed(null);
      settle(currentTarget, history.current?.now.text ?? '', 'insertCompositionText');
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      const key = event.key.toLowerCase();
      if (isComposing.current || event.altKey || !(event.ctrlKey || event.metaKey)) return;
      if (key !== 'z' && !(key === 'y' && event.ctrlKey)) return;
      event.preventDefault();
      travel(event.currentTarget, key === 'y' || event.shiftKey ? 'redo' : 'undo');
    },
    onChange: ({ target, nativeEvent }: ChangeEvent<HTMLInputElement>) => {
      const how = nativeEvent instanceof InputEvent ? nativeEvent.inputType : undefined;
      if (isComposing.current) {
        setComposed(target.value);
        const next = ungroup(target.value);
        if (next !== value) onChange(next);
      } else if (how === 'historyUndo' || how === 'historyRedo') {
        // メニューや、端末を振って戻すとき
        travel(target, how === 'historyUndo' ? 'undo' : 'redo');
      } else {
        settle(target, shown, how);
      }
    },
  };
}
