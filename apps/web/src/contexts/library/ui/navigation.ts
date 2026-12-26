import type { ComponentType, ReactNode } from 'react';

/** 画面の移り方。app/ が決めて渡す */
export interface Navigation {
  readonly Link: ComponentType<{
    to: string;
    className?: string;
    'aria-label'?: string;
    'aria-current'?: 'page' | undefined;
    children: ReactNode;
  }>;
  readonly goTo: (path: string, options?: { replace?: boolean }) => void;
  /** 1 つ前の画面に戻る。アプリの外から直接来たときは、`fallback` へ */
  readonly goBack: (fallback: string) => void;
}

export const DELETED_PATH = '/settings/deleted';
export const productPath = (id: string): string => `/products/${id}`;

export type Route =
  | { readonly screen: 'list' | 'search' | 'deadlines' | 'deleted' | 'new' }
  | { readonly screen: 'product' | 'edit'; readonly id: string };

const ROUTES: Partial<Record<string, Route>> = {
  '/': { screen: 'list' },
  '/search': { screen: 'search' },
  '/deadlines': { screen: 'deadlines' },
  '/products/new': { screen: 'new' },
  [DELETED_PATH]: { screen: 'deleted' },
};

/** 製品の画面でなければ null */
export function routeOf(path: string): Route | null {
  const [, id, edit] = /^\/products\/([0-9a-f-]{36})(\/edit)?$/.exec(path) ?? [];
  if (id !== undefined) return { screen: edit === undefined ? 'product' : 'edit', id };
  return ROUTES[path] ?? null;
}

/** 読み直すと、入力が消える画面か */
export const isForm = (path: string): boolean =>
  ['new', 'edit'].includes(routeOf(path)?.screen ?? '');
