import type { ReminderProblem } from '../application/state.ts';

export const PROBLEMS: Record<ReminderProblem, string> = {
  unreachable: 'つながりませんでした。もう一度試してください。',
  'too-many-requests': '続けて試したので、少し待ってから、もう一度試してください。',
  unauthenticated: 'ログインが切れています。ログインしてから、もう一度試してください。',
  'daily-limit': '今日は、これ以上変えられません。明日、もう一度試してください。',
  closed: 'いまは、お知らせを使えません。',
  'read-only': 'このアカウントか端末では、お知らせを使えません。',
  outdated: '変えられませんでした。アプリを開き直してから、もう一度試してください。',
  'signals-off': 'いまは、リマインダーを使えません。',
  rejected: '変えられませんでした。アプリを新しくしてから、もう一度試してください。',
  trouble: '変えられませんでした。少し待って、もう一度試してください。',
  dismissed: '通知を許可すると、知らせを受け取れます。もう一度押して、許可を選んでください。',
  'unknown-service': 'このブラウザでは、まだ知らせを送れません。',
  'not-subscribed':
    'ブラウザが、通知を始められませんでした。つながりを確かめて、もう一度試してください。',
  'not-kept': 'この端末に覚えられないので、始められません。端末の空きを確かめてください。',
};
