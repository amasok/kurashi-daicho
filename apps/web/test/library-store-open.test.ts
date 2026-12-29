import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { libraryStore } from '../src/contexts/library/infrastructure/library-store.ts';

interface OpenRequest {
  result: { close: () => void; transaction: () => never };
  onsuccess?: () => void;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('DB が開かなければ、待つのをやめる。後から開いたら、触らずに閉じる', async () => {
  const close = vi.fn();
  const transaction = vi.fn<() => never>();
  const request: OpenRequest = { result: { close, transaction } };
  vi.stubGlobal('indexedDB', { open: () => request });

  const retaining = expect(libraryStore().retain([])).rejects.toThrow('cannot open');
  await vi.advanceTimersByTimeAsync(15_000);
  await retaining;
  expect(close).not.toHaveBeenCalled();

  request.onsuccess?.();
  expect(close).toHaveBeenCalledOnce();
  expect(transaction).not.toHaveBeenCalled();
});
