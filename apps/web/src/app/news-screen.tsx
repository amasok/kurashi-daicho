import { useEffect } from 'react';
import { BackBar, Heading } from '../contexts/identity/ui/parts.tsx';
import type { News } from './news.ts';
import { RELEASE_NOTES, type ReleaseNote } from './release-notes.ts';
import { shownNotes } from './shown-notes.ts';

/** 版ごとの「新しくなったこと」。通信せず、アプリの中のデータだけを出す */
export function NewsScreen({ news, onBack }: { news: News; onBack: () => void }) {
  useEffect(() => {
    news.see();
  }, [news]);
  return (
    <>
      <BackBar title={<Heading>新しくなったこと</Heading>} onBack={onBack} />
      <main className="column screen news">
        {shownNotes(RELEASE_NOTES, __APP_VERSION__).map((note, index) => (
          <Release key={note.version} note={note} open={index === 0} />
        ))}
      </main>
    </>
  );
}

function Release({
  note: { version, date, added, fixed, notes },
  open,
}: {
  note: ReleaseNote;
  open: boolean;
}) {
  return (
    <details open={open}>
      <summary>
        <h2>{version}</h2>{' '}
        {date === null ? (
          <span className="news-mark">次の版</span>
        ) : (
          <time dateTime={date}>{dateText(date)}</time>
        )}{' '}
        {version === __APP_VERSION__ && <span className="news-mark">いまの版</span>}
      </summary>
      <Items name="できるようになったこと" items={added} />
      <Items name="直したこと" items={fixed} />
      <Items name="知っておいてほしいこと" items={notes} />
    </details>
  );
}

function Items({ name, items = [] }: { name: string; items?: readonly string[] | undefined }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3>{name}</h3>
      <ul className="text">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </>
  );
}

const dateText = (date: string): string => {
  const [year, month, day] = date.split('-').map(Number);
  return `${String(year)}年${String(month)}月${String(day)}日`;
};
