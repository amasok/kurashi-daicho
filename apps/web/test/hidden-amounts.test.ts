// 金額を隠す設定。端末に覚え、開いた時から効く
import { expect, it, vi } from 'vitest';
import { type AmountsBrowser, watchHiddenAmounts } from '../src/app/hidden-amounts.ts';

function device({ broken = false, full = false } = {}) {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new DOMException('いっぱい', 'QuotaExceededError');
      values.set(key, value);
    },
    removeItem: (key: string) => void values.delete(key),
  } as Storage;
  /** 1 つのタブ。どのタブも、同じ端末の控えを見る */
  const open = () => {
    const tab = new EventTarget();
    Object.defineProperty(tab, 'localStorage', {
      get: () => {
        if (broken) throw new DOMException('断られた', 'SecurityError');
        return storage;
      },
    });
    return { tab, amounts: watchHiddenAmounts(tab as unknown as AmountsBrowser) };
  };
  return { open, values };
}

it('はじめは隠さず、選んだことを端末に覚え、開いた時から隠す', () => {
  const { open, values } = device();
  const { amounts } = open();
  expect(amounts.state()).toEqual({ hidden: false, kept: true });
  const listener = vi.fn();
  amounts.subscribe(listener);
  amounts.hide(true);
  expect(listener).toHaveBeenCalledOnce();
  expect(open().amounts.state()).toEqual({ hidden: true, kept: true });
  amounts.hide(false);
  expect(values.size).toBe(0);
  expect(open().amounts.state().hidden).toBe(false);
});

it.each(['storage', 'pageshow'])('ほかのタブで変えたら、開いたままの画面も合わせる: %s', (type) => {
  const { open } = device();
  const [first, second] = [open(), open()];
  first.amounts.hide(true);
  expect(second.amounts.state().hidden).toBe(false);
  second.tab.dispatchEvent(new Event(type));
  expect(second.amounts.state().hidden).toBe(true);
});

it.each([{ broken: true }, { full: true }])('覚えられなくても、開いている間は隠す: %o', (how) => {
  const { tab, amounts } = device(how).open();
  amounts.hide(true);
  expect(amounts.state()).toEqual({ hidden: true, kept: false });
  tab.dispatchEvent(new Event('pageshow'));
  expect(amounts.state().hidden).toBe(true);
});
