import type { StoredDevices } from './ports.ts';

/** 「使わないときは鍵を閉じる」までの長さ */
const IDLE_LIMIT = 24 * 60 * 60_000;

/** 使わないまま時間がたった。時計が戻っていたときも、使っていた長さは分からない */
export const isIdleTooLong = (idleLock: StoredDevices['idleLock'], now: number): boolean =>
  idleLock !== null && Math.abs(now - idleLock.lastUsedAt) >= IDLE_LIMIT;
