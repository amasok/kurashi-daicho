import { type CalendarDate, oneLine } from '@torisetsu/domain/library';
import { currencyIn, priceTitle } from '../application/asset-input.ts';
import { staleAssets, staleBalances, staleRates } from '../application/assets.ts';
import { askedAssets } from '../application/plan-input.ts';
import { rateText } from '../application/price.ts';
import { Amount, UnitPrice } from './amount.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText } from './messages.ts';
import { askedPath, balancePath, bondRatePath, MONEY_PATH, quotePath } from './navigation.ts';
import { BackBar, Heading } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { useNow } from './reminders.tsx';

/** 資産の更新。押して値段を入れると、ここへ戻り、済んだものは消えるので、続けて入れられる */
export function StaleAssetsScreen({
  state,
  navigation,
  today,
}: Pick<ScreenProps, 'state' | 'navigation'> & { today: CalendarDate }) {
  const now = useNow();
  const stale = staleAssets(state, today, now);
  const rates = staleRates(state, today, now);
  const asked = askedAssets(state, today);
  const balances = staleBalances(state, today, now);
  const count = stale.length + asked.length + rates.length + balances.length;
  return (
    <>
      <BackBar
        title={<Heading>資産の更新</Heading>}
        onBack={() => {
          navigation.goBack(MONEY_PATH);
        }}
      />
      <main className="column screen">
        {stale.length > 0 && (
          <section className="section" aria-label="値段の更新が要るもの">
            <h2>値段の更新が要るもの</h2>
            <ul className="rows">
              {stale.map(({ entry: { id, product }, last }) => (
                <li key={id}>
                  <navigation.Link to={quotePath(id)}>
                    <div>
                      <strong>{calledName(product)}</strong>
                      <span>
                        {priceTitle(product.asset)}
                        {last && (
                          <>
                            {'\u3000'}前は{' '}
                            <UnitPrice asset={product.asset} price={last.quote.price} />
                          </>
                        )}
                      </span>
                    </div>
                    <strong className="days-left" data-soon="true">
                      {last ? (last.days > 0 ? `${String(last.days)} 日前` : '1 日以内') : 'まだ'}
                    </strong>
                    <Icon name="forward" size={20} />
                  </navigation.Link>
                </li>
              ))}
            </ul>
          </section>
        )}
        {balances.length > 0 && (
          <section className="section" aria-label="残高の更新が要るもの">
            <h2>残高の更新が要るもの</h2>
            <ul className="rows">
              {balances.map(({ entry: { id, product }, last }) => (
                <li key={id}>
                  <navigation.Link to={balancePath(id)}>
                    <div>
                      <strong>{calledName(product)}</strong>
                      <span>
                        {[
                          '残高',
                          ...(product.asset?.holder ? [oneLine(product.asset.holder)] : []),
                        ].join('\u3000')}
                        {last && (
                          <>
                            {'\u3000'}前は{' '}
                            <Amount
                              value={last.balance.amount}
                              currency={currencyIn(product.asset)}
                            />
                          </>
                        )}
                      </span>
                    </div>
                    <strong className="days-left" data-soon="true">
                      {last ? (last.days > 0 ? `${String(last.days)} 日前` : '1 日以内') : 'まだ'}
                    </strong>
                    <Icon name="forward" size={20} />
                  </navigation.Link>
                </li>
              ))}
            </ul>
            <p className="aside">
              残高は、確かめてから 1
              週間たつと、ここに出ます。同じ額でも、入れ直せば確かめたことになります。
            </p>
          </section>
        )}
        {asked.length > 0 && (
          <section className="section" aria-label="積立・再投資の日の値段">
            <h2>積立・再投資の日の値段</h2>
            <ul className="rows">
              {asked.map(({ entry: { id, product }, asked: { on, ...each } }) => (
                <li key={`${id} ${on}`}>
                  <navigation.Link to={askedPath(id, on)}>
                    <div>
                      <strong>{calledName(product)}</strong>
                      <span>
                        {dateText(on)}の値段{each.needsDistribution && 'と分配金'}
                      </span>
                    </div>
                    {(each.isStopped || each.blocked.length > 0) && (
                      <strong className="days-left" data-soon="true">
                        要確認
                      </strong>
                    )}
                    <Icon name="forward" size={20} />
                  </navigation.Link>
                </li>
              ))}
            </ul>
            <p className="aside">
              その日の値段が入ると、買えた口数を計算して、買い増しとして記録します。古い日から入れてください。
            </p>
          </section>
        )}
        {rates.length > 0 && (
          <section className="section" aria-label="利率を確かめるもの">
            <h2>利率を確かめるもの</h2>
            <ul className="rows">
              {rates.map(({ id, product }) => (
                <li key={id}>
                  <navigation.Link to={bondRatePath(id)}>
                    <div>
                      <strong>{calledName(product)}</strong>
                      <span>
                        変動金利
                        {product.asset?.bond &&
                          `\u3000前は 年 ${rateText(product.asset.bond.rate)}%`}
                      </span>
                    </div>
                    <Icon name="forward" size={20} />
                  </navigation.Link>
                </li>
              ))}
            </ul>
            <p className="aside">
              利子の入る月が終わると、次の利子の利率を確かめるために、ここに出ます。同じ利率でも、入れ直せば確かめたことになります。
            </p>
          </section>
        )}
        {count === 0 && state.complete && <p className="text">更新が要るものは、ありません。</p>}
        <p className="aside">
          押すと、値段を入れられます。値段は、確かめてから 18
          時間たつと、またここに出ます。値段が同じでも、入れ直せば確かめたことになります。
        </p>
        {count > 0 && (
          <section className="section">
            <h2>エージェントに頼む</h2>
            <p className="note">
              エージェントをつないでいれば、「資産を更新して」と頼むと、1 つずつ順に更新します。
            </p>
          </section>
        )}
      </main>
    </>
  );
}
