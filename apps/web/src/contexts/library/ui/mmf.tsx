import { dividendLogOf, dividendTotal, mmfCost } from '@torisetsu/domain/library';
import { rateOn } from '@torisetsu/domain/rates';
import { currencyIn, pricedUnitText } from '../application/asset-input.ts';
import { listAssets } from '../application/assets.ts';
import { receivedYen } from '../application/dividend-year.ts';
import { dividendRows } from '../application/dividends.ts';
import { rateText as yearlyRateText } from '../application/price.ts';
import { isDisposed } from '../application/state.ts';
import { Amount, Dollars, useAmountsHidden } from './amount.tsx';
import { canChange, rateText } from './asset.tsx';
import { ReceivedYen } from './dividends.tsx';
import { dateText } from './messages.ts';
import { dividendPath, editPath } from './navigation.ts';
import { useRatesFor } from './rates.tsx';
import { HistoryRow, SectionHead, type SectionProps } from './sections.tsx';

// MMF の詳細のうち、残高のほか (docs/assets.md の「MMF」)

/** 円での取得額との差と、分配金 */
export function Mmf(props: SectionProps) {
  const { entry, today, navigation } = props;
  const { product } = entry;
  const { asset, dividendLog = [] } = product;
  const { rates, isReady } = useRatesFor([entry]);
  const hidden = useAmountsHidden();
  if (!isReady) return null;
  const canEdit = canChange(props);
  const isGone = isDisposed(entry);
  const list = listAssets([entry], [], today, false, rates);
  const { gain, cost } = list.total;
  const [row] = dividendRows(list);
  const income = !isGone && row && row.lots.length > 0 ? row : undefined;
  const paid = mmfCost(product, today, (on) => rateOn(rates, on)?.sen);
  const currency = currencyIn(asset);
  return (
    <>
      {!isGone && (asset?.paid !== undefined || canEdit) && (
        <section className="section" aria-label="取得額との差">
          <SectionHead title="取得額との差">
            {canEdit && (
              <navigation.Link to={editPath(entry.id)} className="section-action">
                払った額を直す
              </navigation.Link>
            )}
          </SectionHead>
          {gain && cost !== undefined && (
            <dl className="figures">
              <div>
                <dt>差（円）</dt>
                <dd>
                  <strong>
                    <Amount value={gain.amount} isSigned />
                  </strong>
                  {/* 割合からも、額が分かる */}
                  {gain.rate !== undefined && !hidden && <span> {rateText(gain.rate)}</span>}
                </dd>
              </div>
              <div>
                <dt>取得額（円）</dt>
                <dd>
                  <strong>
                    <Amount value={cost} />
                  </strong>
                </dd>
              </div>
            </dl>
          )}
          <p className="aside">
            {paid.state === 'none'
              ? '円で払った額を入れると、為替も入れた差と、税金の目安が出ます。'
              : paid.state === 'moved'
                ? '払った額を入れた後に、残高が分配金の記録とは違う額だけ変わったので、差を出していません。いまの残高の分の額に直すか、抜けている分配金を足してください。'
                : paid.state === 'rate'
                  ? `${dateText(paid.on)}のレートが分からないので、差を出していません。`
                  : gain
                    ? '再投資された分配金は、入った日のレートで円にして、取得額に足しています。'
                    : 'いまのドル円のレートか残高が分からないので、差を出していません。'}
          </p>
        </section>
      )}
      {(canEdit || income !== undefined || dividendLog.length > 0) && (
        <section className="section" aria-label="分配金">
          <SectionHead title="分配金">
            {canEdit && (
              <navigation.Link to={dividendPath(entry.id)} className="section-action">
                分配金を足す
              </navigation.Link>
            )}
          </SectionHead>
          {!isGone && asset?.yieldRate !== undefined && (
            <dl className="figures">
              <div>
                <dt>年の利回り</dt>
                <dd>
                  <strong>{yearlyRateText(asset.yieldRate)}%</strong>
                </dd>
              </div>
              {income && (
                <div>
                  <dt>これから 1 年の見込み（税引き後の目安）</dt>
                  <dd>
                    <strong>
                      <Amount value={dividendTotal(income.lots.map((lot) => lot.dividend)).net} />
                    </strong>
                    {income.dollars !== undefined && (
                      <span>
                        {' '}
                        税を引く前 <Dollars cents={income.dollars} />
                      </span>
                    )}
                  </dd>
                </div>
              )}
            </dl>
          )}
          {!isGone && asset?.yieldRate === undefined && (
            <p className="aside">「編集」で年の利回りを入れると、毎月の見込みが出ます。</p>
          )}
          {dividendLog.length > 0 && (
            <details className="more-fields">
              <summary>入った分配金 {dividendLog.length} 件を見る</summary>
              <ul className="rows">
                {dividendLogOf(product).map((record) => (
                  <HistoryRow
                    key={record.id}
                    to={canEdit ? dividendPath(entry.id, record.id) : null}
                    Link={navigation.Link}
                    title={`${dateText(record.on)} 入った`}
                    details={[
                      <>
                        {pricedUnitText(asset)} <Amount value={record.amount} currency={currency} />
                      </>,
                    ]}
                    amount={
                      record.received !== undefined && (
                        <>
                          <Amount value={record.received} currency={currency} />
                          <span>手取り</span>
                          {currency === 'usd' && (
                            <ReceivedYen value={receivedYen(asset, record, rates)} />
                          )}
                        </>
                      )
                    }
                  />
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
    </>
  );
}
