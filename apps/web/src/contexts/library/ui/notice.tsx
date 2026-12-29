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
import { createContext, type ReactNode, use, useState } from 'react';
import { noticeToKeep } from '../application/entry-input.ts';
import type { Library } from '../application/library.ts';
import type { ProductEntry } from '../application/state.ts';
import { EntryPanel, Radios, useEntryForm } from './fields.tsx';
import { type Delivers, NOTICE_TEXTS, noticeDayText, problemTextFor } from './messages.ts';

const Delivery = createContext<{
  readonly delivers: Delivers;
  /** 共有の保管庫の ID */
  readonly sharedVaults: readonly string[];
  /** 設定の「お知らせ」への道 */
  readonly settings: ReactNode;
}>({ delivers: 'unavailable', sharedVaults: [], settings: null });

/** この下の画面で、知らせが届くかどうか。app/ が渡す */
export const NoticeDeliveryProvider = Delivery.Provider;

/**
 * 知らせる日を選ぶところの説明
 * @param linked 設定へ移っても、失う入力がない
 */
export function NoticeNote({
  vaultId,
  linked = false,
}: {
  vaultId: string | undefined;
  linked?: boolean;
}) {
  const { delivers, sharedVaults, settings } = use(Delivery);
  const isShared = vaultId !== undefined && sharedVaults.includes(vaultId);
  return (
    <p className="aside">
      {NOTICE_TEXTS[delivers]}
      {isShared && '選んだ日は、この保管庫の全員に効きます。'}
      {linked && delivers === 'off' && settings}
    </p>
  );
}

/** 何日前に知らせるか */
export function NoticeChoice({
  legend = '期限の前に知らせますか',
  chosen = NOTICE_WHEN_CHOSEN,
  days,
  vaultId,
  linked = false,
  onChange,
}: {
  legend?: string;
  /** 「知らせる」を選んだときの日 */
  chosen?: readonly number[];
  days: readonly number[];
  vaultId: string | undefined;
  /** 設定へ移っても、失う入力がない */
  linked?: boolean;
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
        legend={legend}
        value={notifies ? 'yes' : 'no'}
        options={[
          ['no', '知らせない'],
          ['yes', '知らせる'],
        ]}
        onChange={(value) => {
          if ((value === 'yes') !== notifies) onChange(value === 'yes' ? chosen : []);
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
      <NoticeNote vaultId={vaultId} linked={linked} />
    </>
  );
}

/** 詳細の画面で、知らせる日だけを変える */
export function NoticePanel({
  library,
  entry: { id, vaultId, product },
  deadline,
  seen,
  disabled,
  onClose,
}: {
  library: Library;
  entry: ProductEntry;
  deadline: ListedDeadline & { readonly item: 'deadline' | 'warranty' };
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
      <NoticeChoice days={days} vaultId={vaultId} linked onChange={setDays} />
    </EntryPanel>
  );
}
