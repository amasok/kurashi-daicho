/** 通知のサービスに送り主を示す鍵の組 (VAPID) を作る。形は docs/stage-7.md の「VAPID」 */
export async function createPushKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  if (d === undefined) throw new Error('鍵を作れませんでした');
  return { publicKey: Buffer.from(raw).toString('base64url'), privateKey: d };
}
