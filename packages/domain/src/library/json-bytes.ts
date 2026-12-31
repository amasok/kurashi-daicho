/**
 * JSON にしたときのバイト数。1 回の書き込みで何度も測るので、文字を 1 回なめるだけにする。
 * 対にならないサロゲートは、`JSON.stringify` が `\ud800` の形に直してある
 */
export function jsonBytes(value: unknown): number {
  const json = JSON.stringify(value);
  let bytes = 0;
  for (let index = 0; index < json.length; index += 1) {
    const code = json.charCodeAt(index);
    const isSurrogate = code >= 0xd800 && code <= 0xdfff;
    bytes += code < 0x80 ? 1 : code < 0x800 || isSurrogate ? 2 : 3;
  }
  return bytes;
}
