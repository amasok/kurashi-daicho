// 欧州中央銀行の参照レートを取りに行く。行き先は、この 1 つの決まった URL だけで、渡すものは何もない
import type { RateSource } from '../application/daily-rate.ts';

const DAILY = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';
/** 返事が終わるまで */
const TIMEOUT = 10_000;
/** ふだんは 2 KB ほど */
const MAX_BYTES = 16 * 1024;

export const ecbRates = (): RateSource => ({
  async daily() {
    try {
      const response = await fetch(DAILY, {
        // 転送は追わない。行き先が替わったら、人が確かめてから直す
        redirect: 'manual',
        cache: 'no-store',
        headers: { Accept: 'text/xml' },
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const body = response.body as ReadableStream<Uint8Array> | null;
      if (response.status !== 200 || !body) {
        await body?.cancel();
        return undefined;
      }
      return await readText(body);
    } catch {
      // つながらない、時間切れ、文字にならない、など
      return undefined;
    }
  },
});

/** 上限を超えたら、残りを受け取らずに切る。大きさの申告は信じない */
async function readText(body: ReadableStream<Uint8Array>): Promise<string | undefined> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let [text, bytes] = ['', 0];
  for await (const chunk of body) {
    bytes += chunk.length;
    // 途中で抜けると、残りは捨てられる
    if (bytes > MAX_BYTES) return undefined;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}
