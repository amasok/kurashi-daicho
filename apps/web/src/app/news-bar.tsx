import { useSyncExternalStore } from 'react';
import { Icon } from '../contexts/identity/ui/pictures.tsx';
import { focusHeading } from './focus-heading.ts';
import { Link } from './link.tsx';
import type { News } from './news.ts';
import { NEWS_PATH } from './settings-paths.ts';

/** 新しい版になった後、1 度だけ出す知らせ。画面を開いたことは、開いた先が覚える */
export function NewsBar({ news }: { news: News }) {
  const unseen = useSyncExternalStore(news.subscribe, news.isUnseen);
  if (!unseen) return null;
  return (
    <section className="connection news-bar" aria-label="新しい版の知らせ">
      <p>新しい版になりました</p>
      <Link to={NEWS_PATH}>新しくなったこと</Link>
      <button
        type="button"
        className="bar-close"
        aria-label="新しい版の知らせを閉じる"
        onClick={() => {
          news.see();
          focusHeading();
        }}
      >
        <Icon name="close" />
      </button>
    </section>
  );
}
