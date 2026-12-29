// 控えの DB が、遅れて答える・失敗する・何度も開けない場合。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { libraryStore } from '../src/contexts/library/infrastructure/library-store.ts';

interface OpenRequest {
  result: { close: () => void; transaction: () => never };
  onsuccess?: () => void;
  onerror?: () => void;
}

const requests: OpenRequest[] = [];
const close = vi.fn();
const transaction = vi.fn<() => never>(() => {
  throw new Error('transaction');
});

beforeEach(() => {
  vi.useFakeTimers();
  requests.length = 0;
  close.mockClear();
  transaction.mockClear();
  vi.stubGlobal('indexedDB', {
    open: () => {
      const request: OpenRequest = { result: { close, transaction } };
      requests.push(request);
      return request;
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settledOf = (promise: Promise<unknown>) => {
  const result: { message?: string } = {};
  promise.catch((error: unknown) => {
    result.message = (error as Error).message;
  });
  return result;
};

it('15 秒の直前に開けば、やめずに使い、時間切れの後も閉じない', async () => {
  const result = settledOf(libraryStore().retain([]));
  await vi.advanceTimersByTimeAsync(14_999);
  expect(result.message).toBeUndefined();
  requests[0]?.onsuccess?.();
  await vi.advanceTimersByTimeAsync(1);
  expect(transaction).toHaveBeenCalledOnce();
  expect(result.message).toBe('transaction');
  expect(vi.getTimerCount()).toBe(0);
});

it('失敗が返れば、時間切れを残さない', async () => {
  const result = settledOf(libraryStore().retain([]));
  requests[0]?.onerror?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(result.message).toBe('cannot open');
  expect(vi.getTimerCount()).toBe(0);
});

it('1 回やめた後でも、次はもう一度開きに行き、前の答えは使わない', async () => {
  const store = libraryStore();
  const first = settledOf(store.retain([]));
  await vi.advanceTimersByTimeAsync(15_000);
  expect(first.message).toBe('cannot open');

  const second = settledOf(store.retain([]));
  await vi.advanceTimersByTimeAsync(0);
  expect(requests).toHaveLength(2);
  requests[0]?.onsuccess?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(close).toHaveBeenCalledOnce();
  expect(transaction).not.toHaveBeenCalled();
  expect(second.message).toBeUndefined();

  requests[1]?.onsuccess?.();
  await vi.advanceTimersByTimeAsync(0);
  expect(transaction).toHaveBeenCalledOnce();
});
