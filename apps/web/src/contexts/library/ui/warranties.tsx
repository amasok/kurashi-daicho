import {
  type CalendarDate,
  daysBetween,
  deadlinesOf,
  documentsInUse,
  linkHost,
  linksOf,
  MAX_WARRANTY_TERMS_LENGTH,
  MAX_WARRANTY_TEXT_LENGTH,
  noticeDaysOf,
  oneLine,
  type Warranty,
  warrantyExpiry,
  type WarrantyGroup,
  warrantyGroups,
  warrantyLabel,
  warrantyOf,
  warrantyState,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import type { Library } from '../application/library.ts';
import { isUncheckedWarranty } from '../application/contact.ts';
import { toWarrantyNames, toWarrantyTerms } from '../application/product-input.ts';
import { isDisposed, type ProductEntry } from '../application/state.ts';
import { DocumentRows } from './documents.tsx';
import type { DatedDeadline } from './entry-sections.tsx';
import { Done, SectionHead, type SectionProps, usePanel } from './sections.tsx';
import { EntryPanel, TextField, useEntryForm } from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  dateText,
  daysLeftText,
  deadlineDetail,
  DOCUMENT_NAMES,
  monthsText,
  problemTextFor,
  WARRANTY_NAMES,
  warrantyTitle,
} from './messages.ts';
import { newDocumentPath } from './navigation.ts';
import { NoticePanel } from './notice.tsx';
import { Stamp } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { WarrantyChoice } from './warranty-choice.tsx';
import { ContactText, WARRANTY_TERMS } from './warranty-terms.tsx';

type Props = SectionProps & Pick<ScreenProps, 'state' | 'online'>;

/** 保証ごとの、名前・期限・対象になるもの・連絡先・書類。どれもない保証が 1 つだけなら出さない */
export function Warranties(props: Props) {
  const { library, entry, disabled, today } = props;
  const { product } = entry;
  const [section, panel, setPanel] = usePanel<'names' | 'papers'>();
  const [done, setDone] = useState<string | null>(null);
  const groups = warrantyGroups(product);
  if (groups.length === 0) return null;
  const unnamed = groups.flatMap(({ warranty }) =>
    warrantyLabel(warranty) === undefined ? [warranty] : [],
  );
  const asksNames = groups.length > 1 && unnamed.length > 0;
  const hasPapers = documentsInUse(product).length + linksOf(product).length > 0;
  const close = () => {
    setPanel(null);
  };
  const finish = (text: string) => {
    setPanel(null, { returns: false });
    setDone(text);
  };
  return (
    <section className="section" aria-label="保証">
      <SectionHead title="保証" />
      <Done text={done} />
      <div ref={section} className="stack">
        {!disabled && panel === null && asksNames && (
          <div className="note stack">
            <p>名前を付けると、どの保証の期限と書類かが分かります。</p>
            <button
              type="button"
              data-panel="names"
              className="button"
              onClick={() => {
                setPanel('names');
              }}
            >
              保証に名前を付ける
            </button>
          </div>
        )}
        {panel === 'names' && (
          <NamesPanel
            {...{ library, entry, today, disabled }}
            warranties={unnamed}
            onClose={close}
            onDone={() => {
              finish('保証に名前を付けました。');
            }}
          />
        )}
        {groups.map((group) => (
          <WarrantyCard key={group.warranty.id} {...props} group={group} />
        ))}
        {!disabled && panel === null && hasPapers && (
          <button
            type="button"
            data-panel="papers"
            className="button"
            onClick={() => {
              setPanel('papers');
            }}
          >
            入れてある書類を保証に分ける
          </button>
        )}
        {panel === 'papers' && (
          <PapersPanel
            {...{ library, entry, disabled }}
            onClose={close}
            onDone={() => {
              finish('書類を分けました。');
            }}
          />
        )}
      </div>
    </section>
  );
}

function WarrantyCard({
  library,
  state,
  online,
  navigation,
  entry,
  today,
  disabled,
  viewOnly,
  group: { warranty, documents, links },
}: Props & { group: WarrantyGroup }) {
  const { Link } = navigation;
  const [card, panel, setPanel] = usePanel<'name' | 'notice'>();
  const title = warrantyTitle(warranty);
  const isLabelled = warrantyLabel(warranty) !== undefined;
  const { name, maker, model, covers, contact } = warranty;
  const expiresOn = warrantyExpiry(warranty, entry.product.purchasedOn);
  /** まだ終わっていない期限。手放したものは、知らせない */
  const deadline = isDisposed(entry)
    ? undefined
    : deadlinesOf(entry.product).find(
        (each): each is DatedDeadline =>
          each.item === 'warranty' && each.id === warranty.id && each.dueOn >= today,
      );
  // 名前がなければ、メーカーと型番は見出しに出ている
  const facts = [
    isLabelled && WARRANTY_NAMES[warranty.type],
    name !== undefined && [maker, model].filter(Boolean).join(' '),
  ].filter(Boolean);
  const close = () => {
    setPanel(null);
  };
  return (
    <div ref={card} className="deadline warranty-card" role="group" aria-label={title}>
      <div className="deadline-head">
        <div>
          <h3>{title}</h3>
          {facts.length > 0 && <p className="aside">{oneLine(facts.join(' / '))}</p>}
          <p className={expiresOn ? 'deadline-date' : 'aside'}>
            {expiresOn
              ? `${dateText(expiresOn)} まで`
              : `${monthsText(warranty.months ?? 0)}。購入日を入れると、期限が出ます。`}
          </p>
          {deadline && (
            <p className="aside">
              {daysLeftText(daysBetween(today, deadline.dueOn))}。
              {deadlineDetail(deadline, noticeDaysOf(entry.product, deadline))}
            </p>
          )}
        </div>
        {expiresOn && !isDisposed(entry) && (
          <Stamp state={warrantyState(expiresOn, today)} size="small" />
        )}
      </div>
      {(covers !== undefined || contact !== undefined) && (
        <dl className="figures figures-written">
          {covers !== undefined && (
            <div>
              <dt>{WARRANTY_TERMS.covers.label}</dt>
              <dd className="written">{oneLine(covers)}</dd>
            </div>
          )}
          {contact !== undefined && (
            <div>
              <dt>{WARRANTY_TERMS.contact.label}</dt>
              <dd>
                <ContactText
                  text={contact}
                  unchecked={isUncheckedWarranty(entry.product, warranty.id)}
                />
              </dd>
            </div>
          )}
        </dl>
      )}
      {documents.length + links.length > 0 && (
        <ul className="rows">
          <DocumentRows {...{ state, online, Link, entry, disabled, documents, links }} />
        </ul>
      )}
      {!disabled && panel === null && (
        <div className="deadline-actions">
          <Link
            to={newDocumentPath(entry.id, warranty.id)}
            className="button button-small"
            aria-label={`${title}の書類を足す`}
          >
            <Icon name="add" size={20} />
            書類を足す
          </Link>
          {deadline && !viewOnly && (
            <button
              type="button"
              data-panel="notice"
              className="button button-small"
              aria-label={`${title}のお知らせ`}
              onClick={() => {
                setPanel('notice');
              }}
            >
              <Icon name="bell" size={20} />
              お知らせ
            </button>
          )}
          <button
            type="button"
            data-panel="name"
            className="button button-small"
            aria-label={`${title}の名前や連絡先を直す`}
            onClick={() => {
              setPanel('name');
            }}
          >
            名前や連絡先を直す
          </button>
        </div>
      )}
      {panel === 'notice' && deadline && (
        <NoticePanel
          key={JSON.stringify(warranty)}
          {...{ library, entry, deadline, disabled }}
          seen={warranty}
          onClose={close}
        />
      )}
      {panel === 'name' && (
        <NamePanel
          key={JSON.stringify(warranty)}
          {...{ library, entry, disabled, warranty, title }}
          onClose={close}
        />
      )}
    </div>
  );
}

interface PanelProps {
  library: Library;
  entry: ProductEntry;
  disabled: boolean;
  onClose: () => void;
}

/** 1 つの保証の、名前・メーカー・型番と、対象になるもの・連絡先だけを変える。期限は入れ直さない */
function NamePanel({
  library,
  entry: { id, product },
  disabled,
  warranty,
  title,
  onClose,
}: PanelProps & { warranty: Warranty; title: string }) {
  const [names, setNames] = useState(() => ({
    name: warranty.name ?? '',
    maker: warranty.maker ?? '',
    model: warranty.model ?? '',
    covers: warranty.covers ?? '',
    contact: warranty.contact ?? '',
  }));
  const form = useEntryForm({
    mistakes: {},
    check: () => null,
    disabled,
    problemText: problemTextFor(product),
    save: async () => {
      const problem = await library.entries.nameWarranties(id, [
        { seen: warranty, names: { ...toWarrantyNames(names), ...toWarrantyTerms(names) } },
      ]);
      if (!problem) onClose();
      return problem;
    },
  });
  return (
    <EntryPanel
      label={`${title}の名前や連絡先`}
      form={form}
      disabled={disabled}
      answer="保存する"
      intro="どの機材の保証かが分かる名前と、困ったときの連絡先を残せます。期限は変わりません。"
      onClose={onClose}
    >
      {(
        [
          ['name', '保証の名前', '例：パネル', MAX_WARRANTY_TEXT_LENGTH],
          ['maker', 'メーカー', undefined, MAX_WARRANTY_TEXT_LENGTH],
          ['model', '型番', undefined, MAX_WARRANTY_TEXT_LENGTH],
          ...(['covers', 'contact'] as const).map(
            (name) =>
              [
                name,
                WARRANTY_TERMS[name].label,
                WARRANTY_TERMS[name].placeholder,
                MAX_WARRANTY_TERMS_LENGTH,
              ] as const,
          ),
        ] as const
      ).map(([field, label, placeholder, maxLength]) => (
        <TextField
          key={field}
          {...form.field(field)}
          label={label}
          placeholder={placeholder}
          maxLength={maxLength}
          value={names[field]}
          onChange={(text) => {
            setNames((before) => ({ ...before, [field]: text }));
          }}
        />
      ))}
    </EntryPanel>
  );
}

/** 名前のない保証に、期限を見ながら、まとめて名前を付ける */
function NamesPanel({
  library,
  entry: { id, product },
  today,
  disabled,
  warranties,
  onClose,
  onDone,
}: PanelProps & {
  today: CalendarDate;
  warranties: readonly Warranty[];
  onDone: () => void;
}) {
  // 入れている間に、ほかで名前が付いても、欄を消さない
  const [ids] = useState(() => new Set(warranties.map((warranty) => warranty.id)));
  const shown = product.warranties.filter((warranty) => ids.has(warranty.id));
  const [seen, setSeen] = useState(shown);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const form = useEntryForm({
    mistakes: {},
    check: () => null,
    disabled,
    problemText: problemTextFor(product),
    save: async () => {
      const named = shown.flatMap((warranty) => {
        const name = names.get(warranty.id)?.trim();
        const { maker, model } = warranty;
        return name
          ? [
              {
                seen: seen.find(({ id }) => id === warranty.id) ?? warranty,
                names: { name, ...(maker && { maker }), ...(model && { model }) },
              },
            ]
          : [];
      });
      const problem = named.length > 0 ? await library.entries.nameWarranties(id, named) : null;
      // いまの内容は、欄の見出しに出ている。打ったものを残して、もう一度押せるようにする
      if (problem === 'changed') setSeen(shown);
      if (problem) return problem;
      if (named.length > 0) onDone();
      else onClose();
      return null;
    },
  });
  return (
    <EntryPanel
      label="保証の名前"
      form={form}
      disabled={disabled}
      answer="保存する"
      intro="分かるものだけ、名前を付けてください。空の欄は、いままでどおりです。"
      onClose={onClose}
    >
      {shown.map((warranty, index) => {
        const expiresOn = warrantyExpiry(warranty, product.purchasedOn);
        const isOver = expiresOn !== undefined && expiresOn < today;
        const term = expiresOn
          ? `${dateText(expiresOn)} ${isOver ? 'に終了' : 'まで'}`
          : monthsText(warranty.months ?? 0);
        return (
          <TextField
            key={warranty.id}
            {...form.field(`name ${String(index)}`)}
            label={`${warrantyTitle(warranty)}（${term}）`}
            placeholder="例：パネル"
            maxLength={MAX_WARRANTY_TEXT_LENGTH}
            value={names.get(warranty.id) ?? ''}
            onChange={(text) => {
              setNames((before) => new Map(before).set(warranty.id, text));
            }}
          />
        );
      })}
    </EntryPanel>
  );
}

/** もう入れてある書類とリンクを、1 つずつ開かずに、続けて保証に結び付けるか外す */
function PapersPanel({
  library,
  entry: { id, product },
  disabled,
  onClose,
  onDone,
}: PanelProps & { onDone: () => void }) {
  const papers = [
    ...documentsInUse(product).filter((document) => document.id !== product.picture?.documentId),
    ...linksOf(product),
  ].map((item) => {
    const { type, name } = item;
    return {
      id: item.id,
      from: warrantyOf(product, item)?.id,
      // 同じ種類が並ぶので、リンクは行き先も書く
      label: [
        name === DOCUMENT_NAMES[type] ? name : `${DOCUMENT_NAMES[type]} ${oneLine(name)}`,
        'url' in item && `リンク ${linkHost(item.url) ?? ''}`,
      ]
        .filter(Boolean)
        .join(' / '),
    };
  });
  /** 同じ見出しが並ぶときは、上から何番目かで見分ける */
  const labelOf = (paper: (typeof papers)[number]): string => {
    const same = papers.filter(({ label }) => label === paper.label);
    return same.length > 1
      ? `${paper.label}（${String(same.indexOf(paper) + 1)} つ目）`
      : paper.label;
  };
  const isThere = (warrantyId: string | undefined) =>
    warrantyId === undefined || product.warranties.some((warranty) => warranty.id === warrantyId);
  /** 触ったものだけの、選んだ保証 */
  const [touched, setTouched] = useState<ReadonlyMap<string, string | undefined>>(new Map());
  const chosenOf = ({ id: paperId, from }: (typeof papers)[number]): string | undefined => {
    const to = touched.get(paperId);
    // 選んだ後に、ほかで消えた保証には結び付けない
    return touched.has(paperId) && isThere(to) ? to : from;
  };
  const shown = new Map(papers.map((paper) => [paper.id, paper.from]));
  const [seen, setSeen] = useState(shown);
  const form = useEntryForm({
    mistakes: {},
    check: () => null,
    disabled,
    problemText: problemTextFor(product),
    save: async () => {
      const moves = papers
        .filter((paper) => chosenOf(paper) !== paper.from)
        .map((paper) => ({
          id: paper.id,
          from: seen.has(paper.id) ? seen.get(paper.id) : paper.from,
          to: chosenOf(paper),
        }));
      const problem = moves.length > 0 ? await library.entries.linkWarranties(id, moves) : null;
      if (problem === 'changed') setSeen(shown);
      if (problem) return problem;
      if (moves.length > 0) onDone();
      else onClose();
      return null;
    },
  });
  return (
    <EntryPanel
      label="書類を保証に分ける"
      form={form}
      disabled={disabled}
      answer="保存する"
      intro="どの保証の書類かを選びます。「決めない」にすると、「書類」にまとめて出します。"
      onClose={onClose}
    >
      {papers.map((paper) => (
        <WarrantyChoice
          key={paper.id}
          product={product}
          label={labelOf(paper)}
          chosen={chosenOf(paper)}
          onChoose={(warrantyId) => {
            setTouched((before) => new Map(before).set(paper.id, warrantyId));
          }}
        />
      ))}
    </EntryPanel>
  );
}
