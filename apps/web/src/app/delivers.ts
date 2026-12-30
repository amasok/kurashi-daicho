import type { Delivers } from '../contexts/library/ui/messages.ts';
import type { ReminderState } from '../contexts/reminder/index.ts';

/** 知らせる日を選ぶところに、何と書くか */
export function delivers({ status, on, broken }: ReminderState): Delivers {
  if (status === 'unavailable') return 'unavailable';
  if (on) return broken ? 'off' : 'on';
  return status === 'ready' ? 'off' : 'unknown';
}
