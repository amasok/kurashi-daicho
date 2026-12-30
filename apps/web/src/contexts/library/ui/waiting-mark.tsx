import type { ProductEntry } from '../application/state.ts';
import { type Delivery, isSending, waitingText } from './messages.ts';

/** 行に出す、まだ送っていない印 */
export function WaitingMark({
  waiting,
  delivery,
}: {
  waiting: ProductEntry['waiting'];
  delivery: Delivery;
}) {
  return (
    waiting && (
      <span className="waiting">
        {isSending(waiting, delivery) && <span className="spinner" aria-hidden="true" />}
        {waitingText(waiting, delivery)}
      </span>
    )
  );
}
