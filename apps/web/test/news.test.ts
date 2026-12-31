import { describe, expect, it, vi } from 'vitest';
import { type NewsBrowser, watchNews } from '../src/app/news.ts';
import { compareVersions, parseVersion, type Version } from '../src/app/versions.ts';

const KEY = 'torisetsu-news-seen';

/** @param seen 端末に覚えてあるもの */
function device(seen?: string, { readable = true, writable = true } = {}) {
  const values = new Map(seen === undefined ? [] : [[KEY, seen]]);
  const browser = Object.assign(new EventTarget(), {
    localStorage: {
      getItem: (key: string) => {
        if (!readable) throw new DOMException('断られた', 'SecurityError');
        return values.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        if (!writable) throw new DOMException('いっぱい', 'QuotaExceededError');
        values.set(key, value);
      },
    },
  });
  return {
    browser,
    open: (version: string) => watchNews(version, browser as unknown as NewsBrowser),
    seen: () => values.get(KEY),
  };
}

describe('知らせを出すか', () => {
  it.each([
    ['前の版を見た', 'v0.8.0', 'v0.9.0', true],
    ['9 の次の 10', 'v0.9.0', 'v0.10.0', true],
    ['直しだけの版', 'v0.9.0', 'v0.9.1', true],
    ['同じ版を見た', 'v0.9.0', 'v0.9.0', false],
    ['前の版に戻した', 'v0.10.0', 'v0.9.0', false],
    ['この仕組みがなかったころから使っている', undefined, 'v0.9.0', true],
    ['空の値', '', 'v0.9.0', true],
    ['壊れた値', '{"v":NaN', 'v0.9.0', true],
    ['開発環境', 'v0.8.0', '0123456789ab', false],
    ['手元の build', undefined, 'dev', false],
  ])('%s', (_name, seen, version, unseen) => {
    expect(device(seen).open(version).isUnseen()).toBe(unseen);
  });

  it('閉じると覚え、次に開いても出さない', () => {
    const { open, seen } = device('v0.8.0');
    const news = open('v0.9.0');
    const listener = vi.fn();
    news.subscribe(listener);
    news.see();
    expect(news.isUnseen()).toBe(false);
    expect(listener).toHaveBeenCalledOnce();
    expect(seen()).toBe('v0.9.0');
    expect(open('v0.9.0').isUnseen()).toBe(false);
  });

  it('はじめて使う端末では出さず、次の版からは出す', () => {
    const { open } = device();
    const news = open('v0.9.0');
    news.begin();
    expect(news.isUnseen()).toBe(false);
    expect(open('v0.10.0').isUnseen()).toBe(true);
  });

  it('ログアウトしている間に版が上がっても、前に見た版を覚えている', () => {
    const { open, seen } = device('v0.8.0');
    const news = open('v0.9.0');
    news.begin();
    expect(news.isUnseen()).toBe(true);
    expect(seen()).toBe('v0.8.0');
  });

  it('前の版のまま開いているタブで閉じても、新しい版を見たことは消えない', () => {
    const { open, seen } = device('v0.8.0');
    const old = open('v0.9.0');
    open('v0.10.0').see();
    old.see();
    expect(seen()).toBe('v0.10.0');
  });

  it('ほかのタブで見たら、開いたままの画面からも消える', () => {
    const { browser, open } = device('v0.8.0');
    const news = open('v0.9.0');
    open('v0.9.0').see();
    expect(news.isUnseen()).toBe(true);
    browser.dispatchEvent(new Event('storage'));
    expect(news.isUnseen()).toBe(false);
  });

  it('開発環境では、何も覚えない', () => {
    const { open, seen } = device();
    const news = open('dev');
    news.begin();
    news.see();
    expect(seen()).toBeUndefined();
  });

  it('端末から読めなければ出さず、書けなければ開いている間だけ消す', () => {
    const closed = device(undefined, { readable: false }).open('v0.9.0');
    closed.begin();
    closed.see();
    expect(closed.isUnseen()).toBe(false);
    const full = device('v0.8.0', { writable: false }).open('v0.9.0');
    expect(full.isUnseen()).toBe(true);
    full.see();
    expect(full.isUnseen()).toBe(false);
  });
});

it.each(['0.9.0', 'v0.9', 'v0.09.0', 'v0.9.0-rc.1', ' v0.9.0', 'v0.9.0\n', 'v0.9.9999999', ''])(
  '「%s」は、版として読まない',
  (text) => {
    expect(parseVersion(text)).toBeNull();
  },
);

it('版は、文字でなく数で比べる', () => {
  const sorted = ['v1.0.0', 'v0.10.0', 'v0.9.1', 'v0.9.0'].map((v) => parseVersion(v) as Version);
  expect([...sorted].reverse().sort((a, b) => compareVersions(b, a))).toEqual(sorted);
});
