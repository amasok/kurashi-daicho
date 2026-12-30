// サーバーに登録した道が、契約の表 (packages/contract/src/routes) と同じこと
import { ALL_ROUTES, type Route } from '@torisetsu/contract/routes';
import { expect, it } from 'vitest';
import { createApp } from '../src/app/create-app.ts';

const app = createApp();
const nameOf = ({ method, pattern }: Route) => `${method} ${pattern}`;

it('表にある道だけを、表のメソッドで登録している', () => {
  const registered = app.routes
    // どのメソッドでも通るものは、道の前に置く確かめ
    .filter(({ method, path }) => method !== 'ALL' && path !== '/mcp')
    .map(({ method, path }) => `${method} ${path}`);
  expect([...new Set(registered)].toSorted()).toEqual(ALL_ROUTES.map(nameOf).toSorted());
});

// 道の一覧が同じでも、順番が変わると、`/members/me` が `/members/:member` に取られる
it('どの道も、先に登録したほかの道に取られない', () => {
  const reachedBy = (route: Route) => {
    const path = route.pattern.replace(/:[a-z]+/g, 'x');
    const [found] = app.router.match(route.method, path);
    const [first] = found.map(([[, reached]]) => reached).filter(({ method }) => method !== 'ALL');
    return first && `${first.method} ${first.path}`;
  };
  expect(ALL_ROUTES.map(reachedBy)).toEqual(ALL_ROUTES.map(nameOf));
});
