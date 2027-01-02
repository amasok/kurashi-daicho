import {
  accepts,
  kindOf,
  KINDS,
  type LinkingKind,
  oneLine,
  toYen,
} from '@torisetsu/domain/library';
import { type ReactNode, useMemo } from 'react';
import { isDisposed, type LibraryState, type ProductEntry } from '../application/state.ts';
import { currentContracts } from '../application/target-links.ts';
import {
  type LinkedTarget,
  linkedTargets,
  type MonthlyAmounts,
  relatedOf,
  type RelatedSupply,
} from '../application/targets.ts';
import { Amount } from './amount.tsx';
import { Confirm } from './confirm.tsx';
import { calledName, dateText, daysLeftText, partingOf, problemTextFor } from './messages.ts';
import { type Navigation, newLinkedPath, productPath } from './navigation.ts';
import { Icon } from './pictures.tsx';
import { SectionHead, type SectionProps } from './sections.tsx';

// 契約と消耗品の「対象」と、対象の側の「関連する契約」「使う消耗品」(docs/contract-targets.md)

/** 開けない対象の文 */
export const LOST_TARGETS = {
  deleted: { title: '消した対象', note: '「消したもの」から戻すと、また出ます。' },
  missing: { title: '見つからない対象', note: '完全に消したか、別の保管庫へ移したものです。' },
  waiting: { title: 'まだ読み込めていない対象', note: '受け取り終わると、名前が出ます。' },
} as const satisfies Record<Exclude<LinkedTarget['status'], 'shown'>, unknown>;

/** 「車」。手放したものなら、そのことも */
export const targetNote = (entry: ProductEntry): string =>
  [KINDS[kindOf(entry.product)].name, ...(isDisposed(entry) ? ['手放した'] : [])].join('\u3000');

/** 押すと、その記録を開く行 */
const Row = ({
  entry,
  Link,
  lines,
}: {
  entry: ProductEntry;
  Link: Navigation['Link'];
  lines: readonly ReactNode[];
}) => (
  <li>
    <Link to={productPath(entry.id)}>
      <div>
        <strong>{calledName(entry.product)}</strong>
        {lines.map((line, index) => (
          <span key={index}>{line}</span>
        ))}
      </div>
      <Icon name="forward" size={20} />
    </Link>
  </li>
);

/** 契約と消耗品の対象。付いていなければ出さない。選び直すのは、編集の画面で行う */
export function Targets({
  library,
  navigation,
  state,
  entry,
  disabled,
  viewOnly,
}: SectionProps & { state: LibraryState }) {
  const { product } = entry;
  const kind = kindOf(product);
  if (!accepts(kind, 'targets') || !product.targets?.length) return null;
  const targets = linkedTargets(state, entry.vaultId, kind as LinkingKind, product.targets);
  return (
    <section className="section" aria-label="対象">
      <h2>対象</h2>
      <ul className="rows">
        {targets.map((each) =>
          each.status === 'shown' ? (
            <Row
              key={each.target.id}
              entry={each.entry}
              Link={navigation.Link}
              lines={[targetNote(each.entry)]}
            />
          ) : (
            <li key={each.target.id} className="lost-target">
              <div>
                <strong>{LOST_TARGETS[each.status].title}</strong>
                <span>{LOST_TARGETS[each.status].note}</span>
              </div>
              {each.status !== 'waiting' && !viewOnly && (
                <Confirm
                  label="外す"
                  name={`${LOST_TARGETS[each.status].title}を外す`}
                  question={`この対象を外しますか。${
                    each.status === 'deleted' ? '後で戻しても、つながりません。' : ''
                  }`}
                  answer="外す"
                  disabled={disabled}
                  problemText={problemTextFor(product)}
                  action={() => library.entries.removeTarget(entry.id, each.target.id)}
                />
              )}
            </li>
          ),
        )}
      </ul>
    </section>
  );
}

/** 製品・車・家・人に付いている、契約と消耗品 */
export function Related({
  entries,
  entry,
  navigation: { Link },
  today,
  disabled,
}: SectionProps & { entries: readonly ProductEntry[] }) {
  const { kinds, contracts, ended, supplies } = useMemo(
    () => relatedOf(entries, entry, today),
    [entries, entry, today],
  );
  const canAdd = !disabled && !isDisposed(entry);
  const add = (kind: LinkingKind, text: string) =>
    canAdd && (
      <Link to={newLinkedPath(entry.id, kind)} className="section-action">
        {text}
      </Link>
    );
  return (
    <>
      {kinds.includes('contract') && (contracts.length + ended.length > 0 || canAdd) && (
        <section className="section" aria-label="関連する契約">
          <SectionHead title="関連する契約">{add('contract', '契約を足す')}</SectionHead>
          {contracts.length > 0 ? (
            <ul className="rows">
              {contracts.map(({ entry: contract, monthly, deadline, others }) => (
                <Row
                  key={contract.id}
                  entry={contract}
                  Link={Link}
                  lines={[
                    ...monthlyLines(monthly, others),
                    ...(deadline
                      ? [`${oneLine(deadline.name)}\u3000${dateText(deadline.dueOn)}`]
                      : []),
                  ]}
                />
              ))}
            </ul>
          ) : (
            <p className="aside">
              {ended.length > 0 ? '続いている契約はありません。' : 'まだありません。'}
            </p>
          )}
          {ended.length > 0 && (
            <section aria-label="解約した契約">
              <h3>解約した契約</h3>
              <ul className="rows">
                {ended.map((contract) => (
                  <Row
                    key={contract.id}
                    entry={contract}
                    Link={Link}
                    lines={[endedText(contract)]}
                  />
                ))}
              </ul>
            </section>
          )}
        </section>
      )}
      {kinds.includes('supply') && (supplies.length > 0 || canAdd) && (
        <section className="section" aria-label="使う消耗品">
          <SectionHead title="使う消耗品">{add('supply', '消耗品を足す')}</SectionHead>
          {supplies.length > 0 ? (
            <ul className="rows">
              {supplies.map(({ entry: supply, outlook }) => (
                <Row key={supply.id} entry={supply} Link={Link} lines={[outlookLine(outlook)]} />
              ))}
            </ul>
          ) : (
            <p className="aside">まだありません。</p>
          )}
        </section>
      )}
    </>
  );
}

const endedText = ({ product }: ProductEntry): string =>
  product.disposedOn === undefined
    ? ''
    : `${dateText(product.disposedOn)}${partingOf(product).done}`;

/** 複数の対象の契約は、額を割らずに、合わせた額だと書く */
function monthlyLines({ jpy, usd }: MonthlyAmounts, others: number): ReactNode[] {
  const shared = others > 0 ? `ほか ${String(others)} 件と合わせて` : '';
  if (jpy === undefined && usd === undefined) return shared ? [`${shared}の契約`] : [];
  return [
    <>
      {shared && `${shared} `}
      <span className="whole">
        月あたり {jpy !== undefined && <Amount value={toYen(jpy)} />}
        {jpy !== undefined && usd !== undefined && ' と '}
        {usd !== undefined && <Amount value={Math.round(usd * 100) / 100} currency="usd" />}
      </span>
    </>,
  ];
}

function outlookLine(outlook: RelatedSupply['outlook']): string {
  if (!outlook || outlook.status === 'too-few') return '買う目安は、まだ出ていません';
  return outlook.status === 'lapsed'
    ? '買わなくなった？'
    : `次の目安\u3000${dateText(outlook.dueOn)}（${daysLeftText(outlook.daysLeft)}）`;
}

/** 手放す前に知らせる、続いている契約。解約はしない */
export function StillRunning({
  entries,
  target,
  Link,
}: {
  entries: readonly ProductEntry[];
  target: ProductEntry;
  Link: Navigation['Link'];
}) {
  const contracts = currentContracts(entries, target);
  if (contracts.length === 0) return null;
  return (
    <div className="note" role="group" aria-label="続いている契約">
      <p>
        <strong>続いている契約が {contracts.length} 件あります。</strong>
        手放しても、解約にはなりません。
      </p>
      <ul className="still-running">
        {contracts.map((contract) => (
          <li key={contract.id}>
            <Link to={productPath(contract.id)}>{calledName(contract.product)}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
