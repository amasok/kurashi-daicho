import type { ComponentProps } from 'react';
import { goTo } from './use-path.ts';

/** アプリの中の場所へ移る。新しいタブで開く操作は、ブラウザに任せる */
export function Link({
  to,
  ...rest
}: { to: string } & Omit<ComponentProps<'a'>, 'href' | 'onClick'>) {
  return (
    <a
      {...rest}
      href={to}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        goTo(to, { link: event.currentTarget });
      }}
    />
  );
}
