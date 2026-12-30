// 道の値に、区切りや点が入ったとき。`urlOf` で作った URL が、ブラウザでまとめられた後に、
// 別の道に届かないこと。値はどれも架空のもの
import { ALL_ROUTES, type Route, type Url, urlOf } from '@torisetsu/contract/routes';
import { getPath } from 'hono/utils/url';
import { expect, it } from 'vitest';
import { createApp } from '../src/app/create-app.ts';

const app = createApp();
const nameOf = ({ method, pattern }: Route) => `${method} ${pattern}`;
const build = urlOf as (route: Route, values: Record<string, string>) => Url<Route['method']>;

const HOSTILE = [
  '',
  '.',
  '..',
  '%2e',
  '%2E%2E',
  '/',
  '../..',
  '..\\..',
  '?',
  '#',
  '%',
  '%2F',
  'a?b=1#c',
  '\t..',
];

/** ブラウザが送る道と、サーバーで最初に受けるもの */
function reachedBy(route: Route, url: string): string | undefined {
  const request = new Request(new URL(url, 'https://example.com'));
  const [found] = app.router.match(route.method, getPath(request));
  const [first] = found.map(([[, reached]]) => reached).filter(({ method }) => method !== 'ALL');
  return first && `${first.method} ${first.path}`;
}

const parameterized = ALL_ROUTES.filter(({ pattern }) => pattern.includes(':'));

it.each(HOSTILE)('道の値が %j でも、同じ道に届くか、どの道にも届かない', (value) => {
  const strayed = parameterized.flatMap((route) => {
    const names = [...route.pattern.matchAll(/:([a-z]+)/g)].map((match) => match[1] ?? '');
    // 1 つだけを差し替えるのと、すべてを差し替えるのと
    return [...names.map((name) => [name]), names].flatMap((hostile) => {
      const values = Object.fromEntries(
        names.map((name) => [name, hostile.includes(name) ? value : 'x']),
      );
      const url = build(route, values);
      const reached = reachedBy(route, url);
      return reached === undefined || reached === nameOf(route)
        ? []
        : [`${nameOf(route)} -> ${url} -> ${reached}`];
    });
  });
  expect(strayed).toEqual([]);
});

it('どの道も、名前のところがすべて値に替わる', () => {
  for (const route of parameterized) {
    const names = [...route.pattern.matchAll(/:(\w+)/g)].map((match) => match[1] ?? '');
    const url = build(route, Object.fromEntries(names.map((name) => [name, 'x'])));
    expect(url).not.toContain(':');
  }
});
