import { describe, expect, it } from 'vitest';
import { isPushEndpoint, MAX_ENDPOINT_LENGTH } from './endpoint.ts';

const HOST = 'web.push.apple.com';

/** この型は、ブラウザと Workers のどちらにもある分だけ */
declare const URL: new (
  text: string,
) => Record<'href' | 'protocol' | 'hostname' | 'port' | 'username' | 'password' | 'hash', string>;

describe('読み方の違いを突く URL', () => {
  it.each([
    ['全角の点', 'https://web．push.apple.com/a'],
    ['句点', 'https://web。push.apple.com/a'],
    ['全角の文字', 'https://ｗeb.push.apple.com/a'],
    ['全角のスラッシュ', 'https://example.com／.push.apple.com/a'],
    ['全角の @', 'https://fcm.googleapis.com＠example.com/a'],
    ['符号化した点', 'https://web%2epush.apple.com/a'],
    ['符号化した区切り', 'https://example.com%2f.push.apple.com/a'],
    ['符号化した NUL', 'https://127.0.0.1%00.push.apple.com/a'],
    ['符号化した文字', 'https://%66cm.googleapis.com/a'],
    ['見えないハイフン', 'https://fcm.google\u00adapis.com/a'],
    ['幅のない空白', 'https://fcm.google\u200bapis.com/a'],
    ['NUL', `https://127.0.0.1\0.${HOST}/a`],
    ['タブ', 'https://fcm.google\tapis.com/a'],
    ['改行で方式を分ける', `ht\ntps://${HOST}/a`],
    ['道の改行', `https://${HOST}/a\r\nHost: example.com`],
    ['道の空白', `https://${HOST}/a b`],
    ['道の日本語', `https://${HOST}/あ`],
    ['道の逆向きの線', `https://${HOST}\\a`],
    ['道をさかのぼる', `https://${HOST}/a/../b`],
    ['スラッシュがない', `https:${HOST}/a`],
    ['スラッシュが多い', `https:///${HOST}/a`],
    ['道がない', `https://${HOST}`],
    ['@ が 2 つ', `https://a@b@${HOST}/a`],
    ['空のポート', `https://${HOST}:/a`],
    ['0 を足したポート', `https://${HOST}:0443/a`],
    ['似た文字の punycode', 'https://fcm.xn--googleapis-com/a'],
    ['16 進の IP', 'https://0x7f000001/a'],
    ['IPv4 を含む IPv6', 'https://[::ffff:127.0.0.1]/a'],
    ['大文字の方式', `HTTPS://${HOST}/a`],
    ['後ろの空白', `https://${HOST}/a `],
    ['前の BOM', `\ufeffhttps://${HOST}/a`],
  ])('断る (%s)', (_, endpoint) => {
    expect(isPushEndpoint(endpoint)).toBe(false);
  });

  it('とても長い入力は、読まずに断る', () => {
    for (const piece of ['a', 'a.', '%', ' ', 'あ']) {
      expect(isPushEndpoint(`https://${piece.repeat(5_000_000)}.${HOST}/a`)).toBe(false);
    }
    const host = 'a.'.repeat(400);
    expect(isPushEndpoint(`https://${host}${HOST}/a`)).toBe(true);
    expect(isPushEndpoint(`https://${HOST}/${'a'.repeat(MAX_ENDPOINT_LENGTH)}`)).toBe(false);
  });

  it('でたらめに混ぜても、通ったものは決まったホストにしか届かない', () => {
    const pieces = [
      ...['https:', '//', '/', '\\', '@', ':', '.', '?', '#', '%', '%2f', '%00', '[', ']'],
      ...['443', ' ', '\t', '\n', '．', '。', 'xn--', '127.0.0.1', 'localhost', 'example.com'],
      ...['push.apple.com', 'fcm.googleapis.com', 'notify.windows.com', 'a', '-', '_', '..'],
    ];
    let state = 1;
    const next = () => {
      state = (state * 48_271) % 2_147_483_647;
      return pieces[state % pieces.length] ?? '';
    };
    let accepted = 0;
    for (let round = 0; round < 60_000; round += 1) {
      const middle = Array.from({ length: (round % 5) + 1 }, next).join('');
      const text = [
        `https://${middle}.push.apple.com/a`,
        `https://fcm.googleapis.com${middle}`,
        `https://${middle}/a`,
      ][round % 3] as string;
      if (!isPushEndpoint(text)) continue;
      accepted += 1;
      const url = new URL(text);
      expect([url.href, url.protocol, url.port, url.username, url.password, url.hash]).toEqual([
        ...[text, 'https:', '', '', '', ''],
      ]);
      expect(url.hostname).toMatch(
        /^(?:fcm\.googleapis\.com|(?:[a-z0-9_-]+\.)+(?:push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))$/,
      );
    }
    // 1 つも通らなければ、何も確かめていない
    expect(accepted).toBeGreaterThan(100);
  });
});
