import { type CalendarDate, nearestWarranty } from '@torisetsu/domain/library';
import { warrantiesOf } from '../application/lists.ts';
import { isDeleted, type ProductEntry } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, WARRANTY_NAMES, waitingText } from './messages.ts';
import { DELETED_PATH, productPath } from './navigation.ts';
import { BackBar, Heading, Stamp, useShown } from './parts.tsx';
import { ProductPicture } from './pictures.tsx';
import { WaitingNote } from './waiting.tsx';

const LOCKED = {
  newer:
    '新しい版のアプリで書かれています。見ることはできます。直すときは、アプリを新しくしてください。',
  unread: 'この製品には、まだ読めない変更があります。いま出ているのは、その前の内容です。',
};

/** 1 つの製品 */
export function ProductScreen({
  library,
  state,
  navigation,
  writable,
  delivery,
  entry,
  today,
  onRemoved,
}: ScreenProps & {
  entry: ProductEntry | null;
  today: CalendarDate;
  onRemoved: (entry: ProductEntry) => void;
}) {
  const shown = useShown();
  const back = () => {
    navigation.goBack('/');
  };
  if (!entry || isDeleted(entry)) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  const { id, product, locked, waiting } = entry;
  const canEdit = writable && locked === null;
  const nearest = nearestWarranty(product, today);
  const warranties = warrantiesOf(entry, today);
  return (
    <>
      <BackBar onBack={back}>
        <button
          type="button"
          className="bar-action"
          aria-disabled={!canEdit}
          onClick={() => {
            if (canEdit) navigation.goTo(`${productPath(id)}/edit`);
          }}
        >
          編集
        </button>
      </BackBar>
      <div className="product-picture">
        <ProductPicture name={product.name} width={176} />
      </div>
      <main className="column screen product">
        <div className="product-title">
          <div>
            <Heading>{product.name}</Heading>
            <p>{[product.maker, product.model].filter(Boolean).join(' ')}</p>
          </div>
          {nearest && <Stamp state={nearest} size="large" />}
        </div>
        {locked && <p className="note">{LOCKED[locked]}</p>}
        {waiting?.step === 'send' && (
          <p role="status" className="waiting">
            {waitingText(waiting, delivery)}
          </p>
        )}
        <WaitingNote
          library={library}
          entry={entry}
          Link={navigation.Link}
          onGone={() => {
            if (shown()) navigation.goTo('/', { replace: true });
          }}
        />
        <dl className="facts">
          <div>
            <dt>購入日</dt>
            <dd>{product.purchasedOn ? dateText(product.purchasedOn) : '入れていません'}</dd>
          </div>
          <div>
            <dt>保証の期限</dt>
            <dd>
              {nearest ? (
                <strong>{dateText(nearest.expiresOn)}</strong>
              ) : product.warranties.length > 0 ? (
                '購入日を入れると出ます'
              ) : (
                '入れていません'
              )}
            </dd>
          </div>
        </dl>
        {warranties.length > 1 && (
          <section className="section">
            <h2>保証</h2>
            <ul className="rows">
              {warranties.map(({ id: warrantyId, type, state: { phase, expiresOn } }) => (
                <li key={warrantyId}>
                  <div>
                    <strong>{WARRANTY_NAMES[type]}</strong>
                    <span>
                      {dateText(expiresOn)}
                      {phase === 'expired' ? 'に終了' : 'まで'}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="push-down">
          <Confirm
            label="この製品を消す"
            question={
              waiting
                ? 'この製品を消しますか。まだ送っていない編集は捨てます。30 日の間は、設定の「消したもの」から戻せます。'
                : 'この製品を消しますか。30 日の間は、設定の「消したもの」から戻せます。'
            }
            answer="消す"
            disabled={!canEdit}
            action={async () => {
              const problem = await library.remove(entry);
              if (!problem && shown()) onRemoved(entry);
              return problem;
            }}
          />
        </div>
      </main>
    </>
  );
}

/** 消したか、直せないか、まだ受け取っていないか、ない */
export function Missing({
  state,
  entry,
  navigation: { Link },
  onBack,
}: Pick<ScreenProps, 'state' | 'navigation'> & {
  entry: ProductEntry | null;
  onBack: () => void;
}) {
  return (
    <>
      <BackBar onBack={onBack} />
      <main className="column screen">
        {entry?.locked && !isDeleted(entry) ? (
          <>
            <Heading key="locked">いまは直せません</Heading>
            <p className="text">{LOCKED[entry.locked]}</p>
          </>
        ) : entry ? (
          <>
            <Heading key="deleted">この製品は消してあります</Heading>
            <p className="text">
              <Link to={DELETED_PATH}>「消したもの」</Link>から戻せます。
            </p>
          </>
        ) : state.complete ? (
          <Heading key="missing">この製品は見つかりません</Heading>
        ) : (
          <p role="status" className="aside">
            まだ読み込めていません。
          </p>
        )}
      </main>
    </>
  );
}
