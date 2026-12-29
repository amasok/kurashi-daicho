import type { PushView } from '../../reminder/index.ts';
import { type RememberedDevice, StorageError, type StoredDevices } from '../application/ports.ts';

// 端末の鍵の DB の形と、読むだけの部品。画面 (device-store.ts) と、通知を受けた
// Service Worker (app/push/) の両方が使う。書くものは、ここに置かない

export const DATABASE = 'torisetsu';
export const DEVICES = 'devices';
export const FLAGS = 'flags';
export const LOGOUT_PENDING = 'logout-pending';
export const IDLE_LOCK = 'idle-lock';
/** リマインダーの様子 (docs/stage-8.md)。1 つ前の画面は、この行を読まずに残す */
export const PUSH_VIEW = 'push-view';
/** 画面のロック。1 つ前の画面は、この行を読まずに残す */
export const APP_LOCK = 'app-lock';
/** 端末に置く形の版。知らない版は、消さずに更新を促す (docs/release.md) */
export const FORMAT = 1;

export type Slot = 'current' | 'candidate';
export type IdleLock = NonNullable<StoredDevices['idleLock']>;

export interface DeviceRow {
  readonly format: typeof FORMAT;
  readonly device: RememberedDevice;
}

export interface PushViewRow {
  readonly format: typeof FORMAT;
  readonly view: PushView;
}

export async function readDevice(
  devices: IDBObjectStore,
  slot: Slot,
): Promise<RememberedDevice | null> {
  const row = (await done(devices.get(slot))) as DeviceRow | { format: unknown } | undefined;
  if (row === undefined) return null;
  if (row.format !== FORMAT) throw new StorageError('outdated');
  // 1 人が 1 つだけに入れたころの `household` は、機能を出す前のもの。読まずに、次に書くときに消す
  const device = (row as DeviceRow).device as RememberedDevice & { household?: unknown };
  delete device.household;
  return device;
}

/** 1 つ前の画面は、この印を知らない。読まずに残すので、形の版は上げなくてよい */
export async function readIdleLock(flags: IDBObjectStore): Promise<IdleLock | null> {
  return ((await done(flags.get(IDLE_LOCK))) as IdleLock | undefined) ?? null;
}

/** @returns その人のものでなければ null */
export async function readPushView(
  flags: IDBObjectStore,
  accountId: string,
): Promise<PushView | null> {
  const row = (await done(flags.get(PUSH_VIEW))) as PushViewRow | { format: unknown } | undefined;
  if (row === undefined) return null;
  if (row.format !== FORMAT) throw new StorageError('outdated');
  const { view } = row as PushViewRow;
  return view.accountId === accountId ? view : null;
}

export function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(new StorageError('storage'));
    };
  });
}
