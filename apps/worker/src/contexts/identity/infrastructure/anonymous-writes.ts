import { countingPeriods } from '@torisetsu/domain/identity';
import { drizzle } from 'drizzle-orm/d1';
import type {
  AnonymousWrite,
  AnonymousWriteLimits,
  AnonymousWrites,
} from '../application/ports.ts';
import { countSend } from './email-sends.ts';

/** 数は email_sends に置く。アドレスの HMAC や、送った数の名前とは重ならない */
const SCOPES: Record<AnonymousWrite, string> = {
  'email-code': 'anonymous:email-code',
  challenge: 'anonymous:challenge',
};

export function anonymousWrites(d1: D1Database, limits: AnonymousWriteLimits): AnonymousWrites {
  const db = drizzle(d1);
  return {
    reserve(write, now) {
      const { day } = countingPeriods(now);
      const total = { scope: SCOPES[write], period: day, limit: limits[write] };
      return countSend(db, [total], [total]);
    },
  };
}
