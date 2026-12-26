import type { NewDevice } from '@torisetsu/contract/identity';

/** 端末の種類。人の名前や、細かい機種と版は送らない */
export function deviceLabel({
  userAgent,
  maxTouchPoints,
}: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): NewDevice['label'] {
  if (userAgent.includes('iPhone')) return 'iphone';
  if (userAgent.includes('iPad')) return 'ipad';
  if (userAgent.includes('Android')) return 'android';
  // iPad の Safari は、Mac と名乗る
  if (userAgent.includes('Macintosh')) return maxTouchPoints > 1 ? 'ipad' : 'mac';
  if (userAgent.includes('Windows')) return 'windows';
  if (userAgent.includes('CrOS')) return 'chromeos';
  if (userAgent.includes('Linux')) return 'linux';
  return 'other';
}

/** 空きが減ったときに、端末の鍵を消されにくくする。断られても使える */
export function keepStorage(): void {
  // 古いブラウザには storage がない
  const storage = navigator.storage as StorageManager | undefined;
  storage?.persist().catch(() => undefined);
}
