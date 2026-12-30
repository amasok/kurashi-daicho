import { describe, expect, it } from 'vitest';
import { leftOpenNote } from '../src/contexts/identity/infrastructure/tabs.ts';

const KEY = 'torisetsu-app-lock-left';
const LEFT = { accountId: 'dare-ka', at: 1_000 };

function fakeBrowser(type: string | null, text: string | null = JSON.stringify(LEFT)) {
  const items = new Map(text === null ? [] : [[KEY, text]]);
  const browser = {
    sessionStorage: {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    },
    performance: { getEntriesByType: () => (type === null ? [] : [{ type }]) },
  } as unknown as Window & typeof globalThis;
  return { items, note: leftOpenNote(browser) };
}

describe('読み直しの前に開いていたことの控え', () => {
  it('読み直しなら、1 度だけ返す', () => {
    const { note } = fakeBrowser('reload', null);
    note.keep(LEFT);
    expect(note.take()).toEqual(LEFT);
    expect(note.take()).toBeNull();
  });

  it.each(['navigate', 'back_forward', 'prerender', null])(
    '読み直しでなければ (%s)、返さずに消す',
    (type) => {
      const { items, note } = fakeBrowser(type);
      expect(note.take()).toBeNull();
      expect(items.size).toBe(0);
    },
  );

  it.each(['', '{', 'null', '1', '{"accountId":1,"at":2}', '{"accountId":"dare-ka"}'])(
    '読めない控え (%s) は使わない',
    (text) => {
      expect(fakeBrowser('reload', text).note.take()).toBeNull();
    },
  );

  it('使えなくても投げない', () => {
    const note = leftOpenNote({
      get sessionStorage(): Storage {
        throw new Error('SecurityError');
      },
    } as unknown as Window & typeof globalThis);
    expect(note.take()).toBeNull();
    note.keep(LEFT);
  });
});
