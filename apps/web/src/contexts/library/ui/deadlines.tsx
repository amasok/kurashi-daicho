import type { CalendarDate } from '@torisetsu/domain/library';
import type { ReactNode } from 'react';
import { type Deadline, listDeadlines } from '../application/lists.ts';
import type { ProductEntry } from '../application/state.ts';
import { ProductImage } from './jpeg.tsx';
import { Soon } from './list.tsx';
import { dateText, productTitle, WARRANTY_NAMES } from './messages.ts';
import { type Navigation, productPath } from './navigation.ts';
import { Heading } from './parts.tsx';
import { Icon } from './pictures.tsx';

/** 保証の期限の一覧 */
export function DeadlinesScreen({
  entries,
  today,
  navigation: { Link },
  bars,
}: {
  entries: readonly ProductEntry[];
  today: CalendarDate;
  navigation: Navigation;
  bars: ReactNode;
}) {
  const { soon, withinYear, later } = listDeadlines(entries, today);
  const none = soon.length + withinYear.length + later.length === 0;
  return (
    <main className="column">
      <header className="title-header">
        <Heading>期限</Heading>
      </header>
      {bars}
      {soon.length > 0 && (
        <section aria-label="もうすぐ">
          {soon.map(({ entry, id, state }) => (
            <Link key={`${entry.id} ${id}`} to={productPath(entry.id)} className="soon">
              <Soon item={{ entry, warranty: state }} />
            </Link>
          ))}
        </section>
      )}
      <div className="list">
        <Section title="1 年以内" deadlines={withinYear} Link={Link} />
        <Section title="そのあと" deadlines={later} Link={Link} />
        {none && <p className="text">これから切れる保証はありません。</p>}
      </div>
    </main>
  );
}

function Section({
  title,
  deadlines,
  Link,
}: {
  title: string;
  deadlines: readonly Deadline[];
  Link: Navigation['Link'];
}) {
  if (deadlines.length === 0) return null;
  return (
    <section>
      <h2>{title}</h2>
      <ul className="items">
        {deadlines.map(({ entry, id, type, state }) => (
          <li key={`${entry.id} ${id}`}>
            <Link to={productPath(entry.id)}>
              <ProductImage product={entry.product} width={58} />
              <span className="item-text">
                <strong>{productTitle(entry.product)}</strong>
                <span>
                  あと {state.daysLeft} 日{type === 'extended' && ` / ${WARRANTY_NAMES[type]}`}
                </span>
                <span data-phase={state.phase}>{dateText(state.expiresOn)}まで</span>
              </span>
              <Icon name="forward" size={20} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
