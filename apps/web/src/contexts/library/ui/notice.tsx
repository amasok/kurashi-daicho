import {
  type Deadline,
  isEqual,
  type ListedDeadline,
  NOTICE_CHOICES,
  NOTICE_WHEN_CHOSEN,
  noticeDaysOf,
  oneLine,
  type Warranty,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import { noticeToKeep } from '../application/entry-input.ts';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import { EntryPanel, Radios, useEntryForm } from './fields.tsx';
import { NOTICE_NOT_YET, noticeDayText, problemTextFor } from './messages.ts';

/** 何日前に知らせるか */
export function NoticeChoice({
  days,
  onChange,
}: {
  days: readonly number[];
  onChange: (days: readonly number[]) => void;
}) {
  // ほかの画面で入れた、並びにない日も、消さずに見せる
  const [choices] = useState(() =>
    [...new Set<number>([...NOTICE_CHOICES, ...days])].sort((a, b) => b - a),
  );
  const notifies = days.length > 0;
  return (
    <>
      <Radios
        legend="期限の前に知らせますか"
        value={notifies ? 'yes' : 'no'}
        options={[
          ['no', '知らせない'],
          ['yes', '知らせる'],
        ]}
        onChange={(value) => {
          if ((value === 'yes') !== notifies) onChange(value === 'yes' ? NOTICE_WHEN_CHOSEN : []);
        }}
      />
      {notifies && (
        <fieldset className="chips">
          <legend>お知らせする日</legend>
          {choices.map((day) => (
            <label key={day}>
              <input
                type="checkbox"
                checked={days.includes(day)}
                onChange={() => {
                  onChange(
                    days.includes(day) ? days.filter((other) => other !== day) : [...days, day],
                  );
                }}
              />
              {noticeDayText(day)}
            </label>
          ))}
        </fieldset>
      )}
      <p className="aside">{NOTICE_NOT_YET}</p>
    </>
  );
}

/** 詳細の画面で、知らせる日だけを変える */
export function NoticePanel({
  library,
  entry: { id, product },
  deadline,
  seen,
  disabled,
  onClose,
}: {
  library: Library;
  entry: ProductEntry;
  deadline: ListedDeadline;
  seen: Deadline | Warranty;
  disabled: boolean;
  onClose: () => void;
}) {
  const [days, setDays] = useState(() => noticeDaysOf(product, deadline));
  const form = useEntryForm({
    mistakes: {},
    check: () => null,
    disabled,
    problemText: problemTextFor(product),
    save: async () => {
      const notice = noticeToKeep(product, deadline, days);
      const problem = isEqual(notice, seen.notice)
        ? null
        : await library.entries.setNotice(id, deadline.item, seen, notice);
      if (!problem) onClose();
      return problem;
    },
  });
  return (
    <EntryPanel
      label={`${oneLine(deadline.name)}のお知らせ`}
      form={form}
      disabled={disabled}
      answer="保存する"
      intro={`「${oneLine(deadline.name)}」を、いつ知らせるかを選びます。`}
      onClose={onClose}
    >
      <NoticeChoice days={days} onChange={setDays} />
    </EntryPanel>
  );
}
