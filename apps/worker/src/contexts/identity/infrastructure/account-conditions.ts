import { DETACHED_LIFETIME } from '@torisetsu/domain/identity';
import { and, gt, isNull, ne, or, type SQL } from 'drizzle-orm';
import { accounts } from './schema.ts';

/** 使えるアカウント。無効にしたものと、切り離して残す日数を過ぎたものは使えない */
export function usable(now: number): SQL {
  return and(isNull(accounts.disabledAt), kept(now)) as SQL;
}

/** 切り離していないか、切り離してから残しておく間。これを過ぎたものは cleanup.ts が消す */
export function kept(now: number): SQL {
  return or(isNull(accounts.detachedAt), gt(accounts.detachedAt, now - DETACHED_LIFETIME)) as SQL;
}

/** 変えてよいアカウント。付け戻しで切り離したものは、見ることと書き出すことだけができる */
export function writable(): SQL {
  return or(isNull(accounts.detachedBy), ne(accounts.detachedBy, 'restore')) as SQL;
}
