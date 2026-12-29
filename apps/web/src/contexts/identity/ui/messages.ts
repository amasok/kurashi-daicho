import type { EntryNotice, KeyChangeNotice, Problem } from '../application/state.ts';

/** 失敗の文。入力した値や、復旧キーは入れない */
export const PROBLEMS: Record<Problem, string> = {
  unreachable: 'つながりませんでした。電波を確かめて、もう一度押してください。',
  'too-many-requests': '短い間に何度も試したので、少し止めています。1 分ほど待ってください。',
  'daily-limit':
    '今日は、受け付けられる数に達しました。日本時間の朝 9 時を過ぎてから、もう一度試してください。',
  closed: 'いまは使えません。',
  unauthenticated: '時間が切れました。もう一度ログインしてください。',
  forbidden: 'いまの状態ではできません。もう一度ログインしてください。',
  'code-rejected':
    'コードが違うか、もう使えなくなっています。いちばん新しいメールのコードを確かめるか、送り直してください。',
  'proof-rejected': '開けませんでした。もう一度ログインしてください。',
  'passkey-rejected':
    'このパスキーではログインできませんでした。メールのコードでログインしてください。',
  'passkey-cancelled': 'パスキーを使いませんでした。もう一度押すか、ほかの方法で進んでください。',
  'passkey-exists': 'ここには、もうパスキーがあります。そのまま使えます。',
  'passkey-failed': 'この端末では、パスキーを使えませんでした。ほかの方法で進んでください。',
  'passkey-no-keys': 'このパスキーでは鍵を開けません。復旧キーで開いてください。',
  'passkey-not-added': 'パスキーを追加できませんでした。もう一度作ってください。',
  'passkey-limit':
    'パスキーは、これ以上足せません。使わないものを消してから、もう一度足してください。',
  'key-not-changed': '変えられませんでした。設定に戻って、いまの状態を確かめてください。',
  'already-registered': 'このアドレスは、もう登録されています。',
  'reset-refused': 'いまは作り直せません。申し込みの様子を確かめてください。',
  'already-listed': 'このアドレスの人は、もう使えます。',
  'people-full': '人数の上限に達しているので、足せません。',
  'person-in-use': 'もう使っているので、外せません。',
  'not-waiting': 'この人は、もう「待っている人」にいません。',
  trouble: 'うまくいきませんでした。少し待って、もう一度押してください。',
  outdated: 'この画面が古いので進めません。アプリを新しくしてください。',
  storage:
    'この端末に鍵を置けませんでした。「この端末を覚える」を外すか、空き容量を増やしてください。',
  'invalid-email': 'メールアドレスの形を確かめてください。',
  'same-email': 'いまと同じメールアドレスです。',
  'invalid-code': '6 桁の数字を入れてください。',
  'ending-mismatch': '控えた復旧キーと合いません。最後の 4 文字を確かめてください。',
  'recovery-key-typo': '打ち間違いがあります。32 文字を 1 つずつ確かめてください。',
  'recovery-key-wrong':
    'この復旧キーでは開けません。別のメールアドレスのものか、古いものでないか確かめてください。',
  'cannot-erase': 'この端末の鍵を消せず、ログアウトできませんでした。もう一度押してください。',
  'keys-not-erased':
    'この端末の鍵を消せませんでした。つながったときに、この画面をもう一度開いてください。',
};

/** 設定に戻ったときの知らせ */
export const KEY_CHANGE_NOTICES: Record<KeyChangeNotice, string> = {
  'passkey-removed': 'パスキーを消しました。',
  'device-removed': '端末を外しました。',
  'other-sessions-ended':
    'ほかの端末をすべてログアウトしました。つないでいたエージェントがあれば、それも止めました。',
  'account-restored':
    'メールアドレスをこのアカウントに戻しました。次からは、メールのコードでこのアカウントに入れます。',
  'email-changed':
    'メールアドレスを変えました。次からは、新しいアドレスでログインしてください。前のアドレスにも知らせました。',
  'person-added':
    '足しました。相手には知らせていません。まだ登録していない人には、下の「送る文をコピー」で写して、送ってください。',
  'person-approved':
    '使えるようにしました。本人にメールで知らせます。送れなかったときは、下の「足した人」に出ます。',
  'withdrawal-cancelled':
    '退会を取り消しました。製品と書類は、そのまま残っています。ほかの端末では、もう一度ログインして鍵を開いてください。エージェントは、つなぎ直してください。',
  'recovery-key-abandoned':
    '作り直しをやめました。いま見せた復旧キーは使えません。ほかの端末で作り直していなければ、前の復旧キーがそのまま使えます。',
  'reset-abandoned':
    '作り直しをやめました。いま見せた復旧キーは使えません。前のアカウントは、そのまま残っています。',
  'recovery-key-uncertain':
    '復旧キーを作り直せたかどうかを、まだ確かめていません。新しいものも前のものも捨てないでください。',
};

const DEVICE_LABELS: Partial<Record<string, string>> = {
  iphone: 'iPhone',
  ipad: 'iPad',
  android: 'Android の端末',
  mac: 'Mac',
  windows: 'Windows の PC',
  linux: 'Linux の PC',
  chromeos: 'Chromebook',
  external: 'ほかの端末かセキュリティキー',
};

/** 知らない種類は「そのほかの端末」にする。新しい版が足した種類があるかもしれない */
export const deviceName = (label: string) => DEVICE_LABELS[label] ?? 'そのほかの端末';

export const NOTICES: Record<EntryNotice, string> = {
  'signed-out': 'ログアウトしました。この端末の鍵は消しました。',
  'signed-out-here':
    'この端末の鍵を消しました。サーバー側のログアウトは、このアプリを開いていてつながったときに送ります。',
  'device-removed':
    'この端末は、ほかの端末から外されたか、アカウントを退会しました。この端末の鍵は消しました。',
  'keys-lost': 'この端末に置いた鍵がなくなっていました。もう一度ログインして、鍵を開いてください。',
  'idle-locked':
    'しばらく使わなかったので、この端末の鍵を消しました。もう一度ログインして、鍵を開いてください。',
  'session-expired':
    '時間が切れたか、ほかのタブでログインしました。この画面を閉じずに、同じメールアドレスでもう一度始めてください。控えた復旧キーは、まだ捨てないでください。',
  unfinished:
    '前の操作が済んだかどうかを、まだ確かめられていません。同じメールアドレスで、もう一度ログインしてください。復旧キーは捨てないでください。',
  withdrawn:
    '退会しました。この端末の鍵は消しました。取り消せる日と取り消し方は、メールで知らせます。',
  'withdrawal-uncertain':
    '退会を送りましたが、応答が届きませんでした。この端末の鍵は消しました。済んでいれば、知らせのメールが届きます。届かなければ、もう一度ログインして確かめてください。',
};

/** 今年なら、年を省く */
const thisYear = (date: Date) => date.getFullYear() === new Date().getFullYear();

export function dateOf(time: number): string {
  const date = new Date(time);
  return date.toLocaleDateString('ja-JP', {
    ...(!thisYear(date) && { year: 'numeric' }),
    month: 'long',
    day: 'numeric',
  });
}

export function dateTimeOf(time: number): string {
  const date = new Date(time);
  return `${dateOf(time)} ${date.toLocaleTimeString('ja-JP', { hour: 'numeric', minute: '2-digit' })}`;
}
