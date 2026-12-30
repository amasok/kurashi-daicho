import { describe, expect, it } from 'vitest';
import { keepMoneyChoice, loadMoneyChoice } from '../src/contexts/library/ui/money-choice.ts';

const FIRST = { view: null, way: 'type', mapsCash: true };

function tab(kept?: string) {
  const values = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => kept ?? values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  } as unknown as Storage;
  return { sessionStorage };
}

describe('「お金」で選んだもの', () => {
  it('同じタブで読み直しても残る', () => {
    const browser = tab();
    expect(loadMoneyChoice(browser)).toEqual(FIRST);
    keepMoneyChoice({ view: 'assets', way: 'account', mapsCash: false }, browser);
    expect(loadMoneyChoice(browser)).toEqual({ view: 'assets', way: 'account', mapsCash: false });
  });

  it.each([
    '{',
    'null',
    '3',
    '[]',
    '{"view":"other","way":"toString"}',
    '{"view":1,"way":null,"mapsCash":"no"}',
  ])('壊れているか知らない値 (%s) なら、はじめの選び方にする', (kept) => {
    expect(loadMoneyChoice(tab(kept))).toEqual(FIRST);
  });

  it('控えを使えないブラウザでも止まらない', () => {
    const browser = {
      get sessionStorage(): Storage {
        throw new DOMException('denied', 'SecurityError');
      },
    };
    expect(loadMoneyChoice(browser)).toEqual(FIRST);
    expect(() => {
      keepMoneyChoice({ view: 'assets', way: 'type', mapsCash: true }, browser);
    }).not.toThrow();
  });
});
