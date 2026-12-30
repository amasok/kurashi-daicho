// 後から読む画面を、1 度だけ読み、読めなければ読み直せること
import { expect, it, vi } from 'vitest';
import { late } from '../src/contexts/library/ui/late-screen.tsx';

const Screen = () => null;

it('何度頼んでも 1 度だけ読み、読めたら知らせて、すぐに描ける', async () => {
  const read = vi.fn(() => Promise.resolve(Screen));
  const screen = late(read);
  const listener = vi.fn();
  screen.subscribe(listener);
  expect(screen.screen()).toBeNull();

  await Promise.all([screen.load(), screen.load()]);
  await screen.load();

  expect(read).toHaveBeenCalledOnce();
  expect(listener).toHaveBeenCalledOnce();
  expect(screen.screen()).toBe(Screen);
});

it('読めなければ断り、次に頼まれたときに、もう一度読む', async () => {
  const read = vi
    .fn<() => Promise<typeof Screen>>()
    .mockRejectedValueOnce(new Error('ない'))
    .mockResolvedValue(Screen);
  const screen = late(read);
  const listener = vi.fn();
  screen.subscribe(listener);

  await expect(screen.load()).rejects.toThrow('ない');
  expect(screen.screen()).toBeNull();
  expect(listener).not.toHaveBeenCalled();

  await screen.load();
  expect(screen.screen()).toBe(Screen);
});

it('離れた画面には知らせない', async () => {
  const screen = late(() => Promise.resolve(Screen));
  const listener = vi.fn();
  screen.subscribe(listener)();
  await screen.load();
  expect(listener).not.toHaveBeenCalled();
});
