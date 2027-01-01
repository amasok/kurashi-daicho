import type { ReactNode } from 'react';
import type { Route, Routes, ScreenName } from './navigation.ts';

/** 画面の名前ごとの、描くもの。塊ごとに、この形の表を持つ */
export type Drawings<Name extends ScreenName, Given> = {
  readonly [Each in Name]: (route: Routes[Each], given: Given) => ReactNode;
};

/** 画面の名前から選んで描く。描く途中の例外を ScreenBoundary が受けられるように、部品にする */
export function Drawn<Name extends ScreenName, Given>({
  drawings,
  route,
  given,
}: {
  drawings: Drawings<Name, Given>;
  route: Routes[Name];
  given: Given;
}): ReactNode {
  // 名前と、道から読んだものの組は、`Routes` が決めている
  const drawing = drawings[route.screen] as (route: Routes[Name], given: Given) => ReactNode;
  return drawing(route, given);
}

export const isIn = <Name extends ScreenName>(
  drawings: { readonly [Each in Name]: unknown },
  route: Route,
): route is Routes[Name] => Object.hasOwn(drawings, route.screen);
