import { type CalendarDate, monthAfter, oneLine, type PlanTerm } from '@torisetsu/domain/library';
import { useMemo } from 'react';
import { holderChoice, listAssets } from '../application/assets.ts';
import { monthName } from '../application/plan-input.ts';
import { type PlanRow, planRows, planTotal, type Saving } from '../application/plan-list.ts';
import { shownVaultOf, vaultOf } from '../application/state.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { wrapperText } from './asset-fields.tsx';
import { ActiveConditions, type AssetSearch, useNarrowing } from './asset-filter.tsx';
import { HolderFilter } from './filters.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText, vaultName } from './messages.ts';
import { MONEY_PATH, type Navigation, planPath, PLANS_PATH, productPath } from './navigation.ts';
import { BackBar, Heading } from './parts.tsx';
import { Icon } from './pictures.tsx';

// 積立と再投資の設定の一覧 (docs/assets.md の「積立の一覧」)

const SPACE = '\u3000';

/** 「お金」の資産に置く入口。設定が 1 つもなければ、出さない */
export function PlanEntrance({
  rows,
  Link,
}: {
  rows: readonly PlanRow[];
  Link: Navigation['Link'];
}) {
  if (rows.length === 0) return null;
  const { now, coming, replaced } = planTotal(rows);
  const excluded = coming.count + replaced.count;
  const saving = rows.filter((row) => row.saving).length;
  const others = rows.length - saving;
  return (
    <ul className="rows">
      <li>
        <Link to={PLANS_PATH}>
          <div>
            <strong>積立の一覧</strong>
            <span>
              {[
                ...(saving > 0 ? [`積立 ${String(saving)} つ`] : []),
                ...(others > 0 ? [`再投資だけ ${String(others)} つ`] : []),
              ].join('、')}
            </span>
            {excluded > 0 && <span>積立のうち {excluded} つは、今月の合計に入れていません</span>}
          </div>
          {now.count > 0 && (
            <strong className="row-amount">
              <Amount value={now.amount} />
              <span>毎月の合計</span>
            </strong>
          )}
          <Icon name="forward" size={20} />
        </Link>
      </li>
    </ul>
  );
}

export function PlanListScreen({
  library,
  state,
  navigation,
  writable,
  today,
  search,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  today: CalendarDate;
  search: AssetSearch;
}) {
  const { entries, holders } = state;
  const vault = shownVaultOf(state);
  const vaultId = shownVaultOf(state)?.id;
  const hidden = useAmountsHidden();
  const { options, chosen } = useMemo(() => holderChoice({ entries, holders }), [entries, holders]);
  const narrowed = useNarrowing(library, state, search);
  const { keeps, isNarrowed } = narrowed;
  const rows = useMemo(() => {
    const listed = entries.filter((entry) => vaultId === undefined || entry.vaultId === vaultId);
    // 積立は投資信託の円だけなので、レートは要らない
    return planRows(listAssets(listed, chosen, today, hidden, [], keeps).rows, today);
  }, [entries, vaultId, chosen, today, hidden, keeps]);
  const saving = rows.filter((row) => row.saving);
  const others = rows.filter((row) => !row.saving);
  const canEdit = ({ entry }: PlanRow) =>
    writable && entry.locked === null && vaultOf(state, entry)?.canChange !== false;
  const row = (each: PlanRow) => {
    const { entry, lot } = each;
    return (
      <Row
        key={`${entry.id} ${lot.id}`}
        row={each}
        to={canEdit(each) ? planPath(entry.id, lot.id) : productPath(entry.id)}
        Link={navigation.Link}
      />
    );
  };
  return (
    <>
      <BackBar
        title={<Heading>積立の一覧</Heading>}
        onBack={() => {
          navigation.goBack(MONEY_PATH);
        }}
      />
      <main className="column screen dividends">
        {/* 受け取り終わるまでは、いる人も合計も分からない */}
        {state.complete ? (
          <>
            {vault && state.vaults.length > 1 && (
              <p className="aside">「{vaultName(vault)}」の保管庫の分だけです。</p>
            )}
            <HolderFilter
              options={options}
              chosen={chosen}
              onChoose={(next) => {
                library.prefer({ holders: next });
              }}
            />
            <ActiveConditions narrowed={narrowed} text="しぼった分だけで計算しています。" />
            {rows.length === 0 && (
              <p className="text">
                {isNarrowed
                  ? 'しぼった条件に当てはまる積立は、ありません。'
                  : chosen.length > 0
                    ? '選んだ人の積立は、ありません。'
                    : '積立は、まだありません。投資信託の持ち分の「積立・再投資」から決められます。'}
              </p>
            )}
            {saving.length > 0 && (
              <>
                <Total rows={saving} />
                <section className="section" aria-label="毎月の積立">
                  <h2>毎月の積立</h2>
                  <ul className="rows">{saving.map(row)}</ul>
                </section>
              </>
            )}
            {others.length > 0 && (
              <section className="section" aria-label="再投資だけ">
                <h2>再投資だけ</h2>
                <ul className="rows">{others.map(row)}</ul>
              </section>
            )}
            {rows.some((each) => each.waiting > 0 && canEdit(each)) && (
              <p className="aside">値段を待っている分は、「資産の更新」で入れられます。</p>
            )}
            {rows.length > 0 && (
              <p className="note">
                ここに出るのは、このアプリに入れた設定です。実際の注文はしません。
              </p>
            )}
          </>
        ) : (
          <p className="aside">受け取っています。</p>
        )}
      </main>
    </>
  );
}

/** 今月の時点で動いている積立の合計。入れていないものと、これから変わるものは、数を添える */
function Total({ rows }: { rows: readonly PlanRow[] }) {
  const { now, byWrapper, coming, replaced, changing, ending } = planTotal(rows);
  return (
    <>
      <dl className="totals asset-totals">
        <div>
          <dt>毎月の積立の合計</dt>
          <dd>
            <Amount value={now.amount} />
            <span>今月の時点で動いている {now.count} つ</span>
          </dd>
        </div>
      </dl>
      {byWrapper.length > 1 && (
        <ul className="asset-groups" aria-label="口座の区分ごとの額">
          {byWrapper.map(({ wrapper, amount }) => (
            <li key={wrapper ?? ''}>
              <div className="breakdown-row">
                <strong>{wrapper === undefined ? '区分なし' : wrapperText(wrapper)}</strong>{' '}
                <span className="whole">
                  <strong>
                    <Amount value={amount} />
                  </strong>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {coming.count > 0 && (
        <p className="aside">
          これから始まる積立が {coming.count} つ（毎月 <Amount value={coming.amount} />
          ）あり、合計に入れていません。
        </p>
      )}
      {replaced.count > 0 && (
        <p className="aside">
          今月の分が済んで、これから新しい設定になる積立が {replaced.count} つ（毎月{' '}
          <Amount value={replaced.amount} />
          ）あります。今月の額は残っていないので、合計に入れていません。
        </p>
      )}
      {changing > 0 && (
        <p className="aside">
          これから設定が変わる積立が {changing} つあります。合計は、今月の額です。
        </p>
      )}
      {ending > 0 && (
        <p className="aside">
          やめる月が決まっている積立が {ending} つあります。その月の分が済むまでは、合計に入れます。
        </p>
      )}
    </>
  );
}

function Row({ row, to, Link }: { row: PlanRow; to: string; Link: Navigation['Link'] }) {
  const { entry, lot, saving, reinvesting, waiting } = row;
  const place = [
    lot.holder && oneLine(lot.holder),
    lot.account && oneLine(lot.account),
    lot.wrapper && wrapperText(lot.wrapper),
  ].filter(Boolean);
  return (
    <li>
      <Link to={to}>
        <div>
          <strong>{calledName(entry.product)}</strong>
          {place.length > 0 && <span>{place.join(SPACE)}</span>}
          {saving && <SavingLines saving={saving} />}
          {reinvesting && (
            <span>
              分配金は{reinvesting.from !== undefined && `${monthName(reinvesting.from)}の分から`}
              再投資。
              {reinvesting.nextOn === undefined ? (
                '決算日がまだです'
              ) : (
                <>
                  次の決算日は <span className="whole">{dateText(reinvesting.nextOn)}</span>
                </>
              )}
              {reinvesting.until !== undefined && `（${monthName(reinvesting.until)}の分まで）`}
            </span>
          )}
          {waiting > 0 && <span>値段を待っている分が {waiting} つ</span>}
        </div>
        {saving && (
          <strong className="row-amount">
            <Amount value={saving.shown.amount} />
            <span>{saving.now ? '毎月' : 'これから'}</span>
          </strong>
        )}
        <Icon name="forward" size={20} />
      </Link>
    </li>
  );
}

/** 次の設定へ続くなら、終わりの月は書かない */
const endText = ({ until }: PlanTerm, next: PlanTerm | undefined): string =>
  until === undefined || (next && monthAfter(until, 1) === next.from)
    ? ''
    : `${monthName(until)}の分まで`;

function SavingLines({ saving: { now, later, shown, isReplaced, nextOn } }: { saving: Saving }) {
  const changes = now ? later : later.slice(1);
  const span = [now ? '' : `${monthName(shown.from)}の分から`, endText(shown, changes[0])].join('');
  return (
    <>
      <span>
        毎月 {shown.day} 日{span && <span className="whole">（{span}）</span>}
      </span>
      {/* 合計の下に書いた数が、どれのことか分かるように */}
      {isReplaced && <span>今月の分は済んでいます</span>}
      {nextOn !== undefined && (
        <span>
          次の約定は <span className="whole">{dateText(nextOn)}</span>
        </span>
      )}
      {changes.map((term, index) => (
        <span key={term.from}>
          {monthName(term.from)}の分から{endText(term, changes[index + 1])}、毎月 {term.day} 日に{' '}
          <Amount value={term.amount} />
        </span>
      ))}
    </>
  );
}
