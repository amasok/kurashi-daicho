import { expect, it } from 'vitest';
import { isPushEndpoint, MAX_ENDPOINT_LENGTH } from './endpoint.ts';

it.each([
  'https://web.push.apple.com/QExampleToken',
  'https://a.b.push.apple.com/QExampleToken',
  'https://fcm.googleapis.com/fcm/send/example:APA91b_example-token',
  'https://updates.push.services.mozilla.com/wpush/v2/gAAAAAexample',
  'https://wns2-example.notify.windows.com/w/?token=BQYAAA%2bexample%3d%3d',
])('通知のサービスの宛先は使える: %s', (endpoint) => {
  expect(isPushEndpoint(endpoint)).toBe(true);
});

it.each([
  ['空', ''],
  ['URL でない', 'fcm.googleapis.com/fcm/send/a'],
  ['http', 'http://fcm.googleapis.com/a'],
  ['ほかの方式', 'ftp://fcm.googleapis.com/a'],
  ['似せたホスト (後ろに付ける)', 'https://web.push.apple.com.example/a'],
  ['似せたホスト (後ろに付ける)', 'https://push.apple.com.example/a'],
  ['似せたホスト (区切りがない)', 'https://evilpush.apple.com/a'],
  ['似せたホスト (区切りがない)', 'https://a.evilpush.apple.com/a'],
  ['似せたホスト (区切りがない)', 'https://evilfcm.googleapis.com/a'],
  ['下の名前は許さない', 'https://a.fcm.googleapis.com/a'],
  ['同じ会社のほかのホスト', 'https://storage.googleapis.com/a'],
  ['前の名前がない', 'https://push.apple.com/a'],
  ['前の名前が空', 'https://.push.apple.com/a'],
  ['間の名前が空', 'https://a..push.apple.com/a'],
  ['終わりの点', 'https://fcm.googleapis.com./a'],
  ['ポート', 'https://fcm.googleapis.com:8443/a'],
  ['ポート', 'https://web.push.apple.com:8443/a'],
  ['省かれるポート', 'https://fcm.googleapis.com:443/a'],
  ['ユーザー名', 'https://user@fcm.googleapis.com/a'],
  ['パスワード', 'https://user:pass@fcm.googleapis.com/a'],
  ['空のユーザー名', 'https://@fcm.googleapis.com/a'],
  ['ユーザー名に見せたホスト', 'https://fcm.googleapis.com@example.com/a'],
  ['逆向きの線', 'https://example.com\\.push.apple.com/a'],
  ['道に見せたホスト', 'https://example.com/.push.apple.com'],
  ['問い合わせに見せたホスト', 'https://example.com?.push.apple.com'],
  ['ハッシュ', 'https://fcm.googleapis.com/a#b'],
  ['空のハッシュ', 'https://fcm.googleapis.com/a#'],
  ['IP アドレス', 'https://127.0.0.1/a'],
  ['10 進の IP アドレス', 'https://2130706433/a'],
  ['IPv6', 'https://[::1]/a'],
  ['クラウドの内側', 'https://169.254.169.254/latest/meta-data'],
  ['内側の名前', 'https://localhost/a'],
  ['前後の空白', ' https://fcm.googleapis.com/a'],
  ['途中の改行', 'https://fcm.googleapis.com/a\n'],
  ['そろっていない形', 'https://FCM.googleapis.com/a'],
  ['似た文字', 'https://fcm.googleapis.cоm/a'],
])('断る (%s): %s', (_, endpoint) => {
  expect(isPushEndpoint(endpoint)).toBe(false);
});

it('長さは、上限まで', () => {
  const start = 'https://fcm.googleapis.com/';
  const longest = start + 'a'.repeat(MAX_ENDPOINT_LENGTH - start.length);
  expect(isPushEndpoint(longest)).toBe(true);
  expect(isPushEndpoint(`${longest}a`)).toBe(false);
});
