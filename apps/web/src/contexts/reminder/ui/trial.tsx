import { useState } from 'react';
import type { Reminder } from '../application/reminder.ts';

const ANSWERS = {
  asking: '確かめています',
  accepted: '5 秒ほど後に知らせます。いまのうちに、画面を閉じるかロックして、待ってください。',
  refused: '試せませんでした。アプリを開き直してください。',
};

/** 試しの通知と、音やポップアップが出ないときに見るところ */
export function Trial({ reminder, isApple }: { reminder: Reminder; isApple: boolean }) {
  const [answer, setAnswer] = useState<keyof typeof ANSWERS | null>(null);
  const isAsking = answer === 'asking';
  const guides = [<AndroidGuide key="android" />, <IphoneGuide key="iphone" />];
  return (
    <>
      <button
        type="button"
        className="button"
        aria-disabled={isAsking}
        onClick={() => {
          if (isAsking) return;
          setAnswer('asking');
          void reminder.tryNotice().then((isAccepted) => {
            setAnswer(isAccepted ? 'accepted' : 'refused');
          });
        }}
      >
        試しに知らせる
      </button>
      <div role="status">{answer && <p className="note">{ANSWERS[answer]}</p>}</div>
      <details className="more-fields notice-help">
        <summary>音やポップアップが出ないとき</summary>
        {isApple ? guides.reverse() : guides}
        <p className="aside">機種によって、名前や場所が違うことがあります。</p>
      </details>
    </>
  );
}

const AndroidGuide = () => (
  <>
    <h3>Android</h3>
    <ol>
      <li>
        Galaxy
        では、先に、端末の「設定」→「通知」→「詳細設定」で、「各アプリの通知カテゴリを管理」を入にします。
      </li>
      <li>
        端末の「設定」→「通知」で、このアプリの「通知カテゴリ」を開き、「アラート」と「ポップアップで表示」を選びます。
      </li>
      <li>マナーモードとおやすみモードが切で、通知の音量が上がっているかを見ます。</li>
    </ol>
  </>
);

const IphoneGuide = () => (
  <>
    <h3>iPhone</h3>
    <ol>
      <li>「設定」→「通知」で、このアプリを開き、「サウンド」と「バナー」を入にします。</li>
      <li>集中モードと消音が切になっているかを見ます。</li>
    </ol>
  </>
);
