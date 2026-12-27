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

export const DISPOSED_PATH = '/disposed';
export const DELETED_PATH = '/settings/deleted';
export const EXPORT_PATH = '/settings/export';
export const UNSENT_PATH = '/unsent';
export const overlapPath = (id: string): string => `/products/${id}/overlap`;
export const newDocumentPath = (id: string): string => `/products/${id}/documents/new`;
export const documentPath = (id: string, documentId: string): string =>
  `/products/${id}/documents/${documentId}`;
export const linkPath = (id: string, linkId: string): string => `/products/${id}/links/${linkId}`;
export const picturePath = (id: string): string => `/products/${id}/picture`;
export const productPath = (id: string): string => `/products/${id}`;

export type Route =
  | {
      readonly screen:
        'list' | 'search' | 'disposed' | 'deadlines' | 'deleted' | 'export' | 'unsent' | 'new';
    }
  | {
      readonly screen: 'product' | 'edit' | 'overlap' | 'picture' | 'new-document';
      readonly id: string;
    }
  | { readonly screen: 'document'; readonly id: string; readonly documentId: string }
  | { readonly screen: 'link'; readonly id: string; readonly linkId: string };

const ROUTES: Partial<Record<string, Route>> = {
  '/': { screen: 'list' },
  '/search': { screen: 'search' },
  [DISPOSED_PATH]: { screen: 'disposed' },
  '/deadlines': { screen: 'deadlines' },
  '/products/new': { screen: 'new' },
  [DELETED_PATH]: { screen: 'deleted' },
  [EXPORT_PATH]: { screen: 'export' },
  [UNSENT_PATH]: { screen: 'unsent' },
};

/** 製品の画面でなければ null */
export function routeOf(path: string): Route | null {
  const [, id, part = 'product'] =
    /^\/products\/([0-9a-f-]{36})(?:\/(edit|overlap|picture))?$/.exec(path) ?? [];
  if (id !== undefined) {
    return { screen: part as 'product' | 'edit' | 'overlap' | 'picture', id };
  }
  const [, owner, documentId] =
    /^\/products\/([0-9a-f-]{36})\/documents\/(new|[0-9a-f-]{36})$/.exec(path) ?? [];
  if (owner !== undefined && documentId !== undefined) {
    return documentId === 'new'
      ? { screen: 'new-document', id: owner }
      : { screen: 'document', id: owner, documentId };
  }
  const [, pasted, linkId] =
    /^\/products\/([0-9a-f-]{36})\/links\/([0-9a-f-]{36})$/.exec(path) ?? [];
  if (pasted !== undefined && linkId !== undefined) return { screen: 'link', id: pasted, linkId };
  return ROUTES[path] ?? null;
}

/** 読み直すと、入力や撮った写真が消える画面か */
export const isForm = (path: string): boolean =>
  ['new', 'edit', 'new-document', 'picture', 'link'].includes(routeOf(path)?.screen ?? '');
