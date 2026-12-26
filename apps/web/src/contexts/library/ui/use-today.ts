import { type CalendarDate, parseCalendarDate } from '@torisetsu/domain/library';
import { useSyncExternalStore } from 'react';

const CHECK_INTERVAL = 60_000;

/** 端末の今日の日付。開いたまま日が変わったら、出し直す */
export const useToday = (): CalendarDate => useSyncExternalStore(subscribe, today);

function subscribe(listener: () => void): () => void {
  const timer = setInterval(listener, CHECK_INTERVAL);
  document.addEventListener('visibilitychange', listener);
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', listener);
  };
}

function today(): CalendarDate {
  const now = new Date();
  const pad = (value: number, length: number) => String(value).padStart(length, '0');
  const text = [pad(now.getFullYear(), 4), pad(now.getMonth() + 1, 2), pad(now.getDate(), 2)];
  const date = parseCalendarDate(text.join('-'));
  // 端末の時計が、暦の範囲 (1900〜2999 年) から大きく外れている
  return date ?? ('1900-01-01' as CalendarDate);
}
