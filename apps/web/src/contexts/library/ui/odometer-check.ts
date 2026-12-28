import { MAX_ODOMETER, type OdometerReading } from '@torisetsu/domain/library';
import { useState } from 'react';
import { distanceText } from '../application/care-input.ts';
import { dateText } from './messages.ts';

export const ODOMETER_MISTAKE = `走行距離は、「45210」のように ${MAX_ODOMETER.toLocaleString('ja-JP')} までの数字で入れてください。`;

/**
 * つじつまの合わない走行距離を、1 度だけ確かめる。止めずに、同じ値でもう一度押せば続けられる
 * @param values 確かめる値。変わったら、また確かめる
 */
export function useOdometerCheck(values: readonly string[], answer: string) {
  const [asked, setAsked] = useState<{ readonly for: string; readonly other: string } | null>(null);
  const key = JSON.stringify(values);
  const isAsked = asked?.for === key;
  const keepAnswer = `このまま${answer}`;
  return {
    /** 押すボタンの文 */
    answer: isAsked ? keepAnswer : answer,
    /** 欄の下に出す文。確かめているのでなければ null */
    text:
      asked &&
      asked.other +
        (isAsked
          ? `打ちまちがいでなければ、「${keepAnswer}」を押してください。`
          : '直した値で、もう一度確かめます。'),
    /** 欄の名前か、確かめることがなければ null を返す */
    check: (mistake: string | null, find: () => OdometerReading | undefined): string | null => {
      const other = mistake === null && !isAsked ? find() : undefined;
      if (other) {
        setAsked({
          for: key,
          other: `${dateText(other.on)}の記録（${distanceText(other.odometer)}）と、つじつまが合いません。`,
        });
        return 'odometer';
      }
      if (mistake !== null) setAsked(null);
      return mistake;
    },
  };
}
