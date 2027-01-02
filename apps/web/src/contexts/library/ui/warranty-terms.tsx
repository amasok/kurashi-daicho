import { oneLine } from '@torisetsu/domain/library';
import { contactHref } from '../application/contact.ts';
import { Icon } from './pictures.tsx';

/** 保証の、対象になるものと連絡先の欄 */
export const WARRANTY_TERMS = {
  covers: { label: '対象になるもの', placeholder: '例：部品と出張費。消耗部品は除く' },
  contact: { label: '連絡先', placeholder: '電話番号か URL か、窓口の名前' },
} as const;

/**
 * 連絡先を、文字のまま出す。はっきり分かる電話番号と https の URL だけを、押せるようにする
 * @param unchecked エージェントが入れて、まだ人が確かめていない。押せるようにしない
 */
export function ContactText({ text, unchecked }: { text: string; unchecked: boolean }) {
  const href = contactHref(text);
  if (href === undefined) return <span className="written">{oneLine(text)}</span>;
  if (unchecked) {
    return (
      <>
        <span className="written">{text}</span>
        <span className="aside">確かめると、押して開けるようになります。</span>
      </>
    );
  }
  const isPhone = href.startsWith('tel:');
  return (
    <a
      href={href}
      className="site-link"
      {...(!isPhone && { target: '_blank', rel: 'noopener noreferrer' })}
    >
      {!isPhone && <Icon name="link" size={20} />}
      <span>{text}</span>
      <span className="visually-hidden">{isPhone ? '電話をかけます' : '新しいタブで開きます'}</span>
    </a>
  );
}
