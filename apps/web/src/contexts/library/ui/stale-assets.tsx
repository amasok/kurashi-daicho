import type { CalendarDate } from '@torisetsu/domain/library';
import { priceTitle } from '../application/asset-input.ts';
import { staleAssets } from '../application/assets.ts';
import { Amount } from './amount.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName } from './messages.ts';
import { MONEY_PATH, quotePath } from './navigation.ts';
import { BackBar, Heading } from './parts.tsx';
import { Icon } from './pictures.tsx';
import { useNow } from './reminders.tsx';

/** 資産の更新。押して値段を入れると、ここへ戻り、済んだものは消えるので、続けて入れられる */
export function StaleAssetsScreen({
  state,
  navigation,
  today,
}: Pick<ScreenProps, 'state' | 'navigation'> & { today: CalendarDate }) {
  const stale = staleAssets(state, today, useNow());
  return (
    <>
      <BackBar
        title={<Heading>資産の更新</Heading>}
        onBack={() => {
          navigation.goBack(MONEY_PATH);
        }}
      />
      <main className="column screen">
        {stale.length > 0 ? (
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
                            {'\u3000'}前は <Amount value={last.quote.price} />
                          </>
                        )}
                      </span>
                    </div>
                    <strong className="days-left" data-soon="true">
                      {last ? `${String(last.days)} 日前` : 'まだ'}
                    </strong>
                    <Icon name="forward" size={20} />
                  </navigation.Link>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          state.complete && <p className="text">値段の更新が要るものは、ありません。</p>
        )}
        <p className="aside">
          押すと、値段を入れられます。確かめてから 1
          日たつと、またここに出ます。値段が同じでも、入れ直せば確かめたことになります。
        </p>
        {stale.length > 0 && (
          <section className="section">
            <h2>エージェントに頼む</h2>
            <p className="note">
              エージェントをつないでいれば、「資産を更新して」と頼むと、まとめて更新できます。
            </p>
          </section>
        )}
      </main>
    </>
  );
}
