import {
  accepts,
  awaitsReturn,
  type CalendarDate,
  isMmf,
  keepsBalance,
  type KindRule,
  kindOf,
  KINDS,
  linkHost,
  nearestWarranty,
  uncheckedItems,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  isDeleted,
  isDisposed,
  isUnchecked,
  type ProductEntry,
  vaultOf,
  waitsForChoice,
} from '../application/state.ts';
import { showsMoney } from '../application/assets.ts';
import { isTodo } from '../application/lists.ts';
import { Confirm } from './confirm.tsx';
import { Dispose, DisposedNote, MovedNotice, TakeBack } from './disposal.tsx';
import { Documents, LargePicture } from './documents.tsx';
import { CancellationNote, Deadlines, Payments, Renewals } from './entry-sections.tsx';
import { Amount } from './amount.tsx';
import { Mmf } from './mmf.tsx';
import { Balances, BalanceTotals } from './balance.tsx';
import { AssetSections, AssetTotals, assetLine, SortForeign } from './asset.tsx';
import { AgentNote, LastUpdate } from './agent-note.tsx';
import { Care } from './care.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  agentDeed,
  calledName,
  dateText,
  ITEM_NAMES,
  LOCKED,
  nounOf,
  partingOf,
  viewOnlyText,
  isSending,
  waitingText,
} from './messages.ts';
import { CarLogLink, Fuel } from './fuel.tsx';
import { ReminderScreen } from './reminder-screen.tsx';
import { Move } from './move.tsx';
import { askedPath, editPath } from './navigation.ts';
import { Related, StillRunning, Targets } from './related.tsx';
import { BackBar, Heading, Stamp, useShown } from './parts.tsx';
import { Icon, ProductPicture } from './pictures.tsx';
import { Supply } from './supply.tsx';
import { VehicleFacts } from './vehicle.tsx';
import { VaultFacts } from './vault.tsx';
import { Warranties } from './warranties.tsx';
import { WaitingNote } from './waiting.tsx';
import { Missing } from './missing.tsx';

/** 1 つの製品 */
export function ProductScreen({
  library,
  state,
  navigation,
  writable,
  delivery,
  online,
  entry,
  today,
  onGone,
  onRemoved,
  arrived,
  onMoved,
}: ScreenProps & {
  entry: ProductEntry | null;
  today: CalendarDate;
  /** 送れなかった変更を捨てるなどして、この製品がなくなった */
  onGone: () => void;
  onRemoved: (entry: ProductEntry) => void;
  /** 別の保管庫から、いま移してきた */
  arrived: string | null;
  onMoved: (text: string) => void;
}) {
  const shown = useShown();
  /** 手放したか、一覧に戻した結果 */
  const [moved, setMoved] = useState<string | null>(null);
  const back = () => {
    navigation.goBack('/');
  };
  if (!entry || isDeleted(entry)) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (isTodo(entry)) {
    return (
      <ReminderScreen
        {...{ library, state, navigation, writable, delivery, entry, onRemoved, onGone }}
        onBack={back}
      />
    );
  }
  const { id, product, locked, waiting } = entry;
  const { nickname, note } = product;
  const kind = kindOf(product);
  const disposed = isDisposed(entry);
  const vault = vaultOf(state, entry);
  /** いまだけできないのではないので、押せないボタンも出さない */
  const viewOnly = vault?.canChange === false;
  const canEdit = writable && !viewOnly && locked === null;
  const nearest = nearestWarranty(product, today);
  const sections = { library, navigation, entry, today, disabled: !canEdit, viewOnly };
  const rule: KindRule = KINDS[kind];
  const isAsset = accepts(kind, 'asset');
  const showsAsset = isAsset && showsMoney(entry);
  const holdsBalance = keepsBalance(product.asset);
  /** 資産は、写真がなければ、題の横に小さな絵を出す。黄色の帯は、評価額に使う */
  const isSmall = isAsset && product.picture === undefined;
  const isAbove = rule.documents === 'above-deadlines';
  const dispose = !viewOnly && !disposed && accepts(kind, 'disposal') && (
    <Dispose
      library={library}
      entry={entry}
      today={today}
      disabled={!canEdit}
      onDone={() => {
        setMoved(partingOf(product).moved);
      }}
      notice={<StillRunning entries={state.entries} target={entry} Link={navigation.Link} />}
    />
  );
  /** 満期の来た債券。することがあるので、上に出す */
  const isBack = dispose !== false && awaitsReturn(product, today);
  const documents = (
    <>
      <Warranties {...sections} state={state} online={online} />
      <Documents
        library={library}
        state={state}
        online={online}
        navigation={navigation}
        entry={entry}
        disabled={!canEdit}
        viewOnly={viewOnly}
        asking={!disposed}
      />
    </>
  );
  return (
    <>
      <BackBar onBack={back}>
        {!viewOnly && (
          <button
            type="button"
            className="bar-action"
            aria-disabled={!canEdit}
            onClick={() => {
              if (canEdit) navigation.goTo(editPath(id));
            }}
          >
            編集
          </button>
        )}
      </BackBar>
      {!isSmall && <LargePicture library={library} entry={entry} delivery={delivery} />}
      <main className="column screen product">
        <div className="product-title">
          <div>
            <Heading>{calledName(product)}</Heading>
            <p>
              {[nickname && product.name, product.maker, product.model].filter(Boolean).join(' ')}
            </p>
            {isAsset && <p>{assetLine(product.asset)}</p>}
            {/* 直したことは、人が確かめ終われば出さない */}
            {product.agent?.action === 'added' && (viewOnly || !isUnchecked(entry)) && (
              <p>{agentDeed(product.agent)}</p>
            )}
            {isAsset && !isUnchecked(entry) && <LastUpdate product={product} />}
            {vault && <VaultFacts entry={entry} vault={vault} />}
          </div>
          {nearest && !disposed && <Stamp state={nearest} size="large" />}
          {isSmall && <ProductPicture name="" kind={kind} asset={product.asset} width={84} />}
        </div>
        <MovedNotice text={moved ?? arrived} />
        <DisposedNote product={product} />
        {viewOnly && <p className="note">{viewOnlyText(vault)}</p>}
        {locked && <p className="note">{LOCKED[locked]}</p>}
        {waiting?.step === 'send' && (
          <p role="status" className="waiting">
            {isSending(waiting, delivery) && <span className="spinner" aria-hidden="true" />}
            {waitingText(waiting, delivery)}
          </p>
        )}
        <WaitingNote
          library={library}
          entry={entry}
          viewOnly={viewOnly}
          Link={navigation.Link}
          onGone={() => {
            if (shown()) onGone();
          }}
        />
        {!viewOnly && !waitsForChoice(entry) && (
          <AgentNote
            library={library}
            entry={entry}
            disabled={!canEdit}
            onDone={setMoved}
            onAsk={(on) => {
              navigation.goTo(askedPath(id, on));
            }}
          />
        )}
        {showsAsset && <SortForeign {...sections} onDone={setMoved} />}
        {showsAsset &&
          (holdsBalance ? (
            <BalanceTotals entry={entry} today={today} />
          ) : (
            <AssetTotals entry={entry} today={today} />
          ))}
        {isBack && (
          <div className="stack">
            <p className="note">
              満期が来ました。お金が返ってきたら、「返ってきた」を押してください。
            </p>
            {dispose}
          </div>
        )}
        {showsAsset &&
          (holdsBalance ? (
            <>
              {isMmf(product.asset) && <Mmf {...sections} />}
              <Balances {...sections} />
            </>
          ) : (
            <AssetSections {...sections} countsBenefits={state.countsBenefits} />
          ))}
        <Targets {...sections} state={state} />
        {accepts(kind, 'purchases') && <Supply {...sections} />}
        {isAbove && documents}
        {(!isAsset || product.deadlines !== undefined) && <Deadlines {...sections} />}
        {accepts(kind, 'fuel') && <Fuel {...sections} />}
        <CarLogLink {...sections} />
        {accepts(kind, 'care') && <Care {...sections} />}
        {!isAbove && documents}
        <Related {...sections} entries={state.entries} />
        <Payments {...sections} />
        {((accepts(kind, 'cancellation') && !disposed) || product.cancellation !== undefined) && (
          <CancellationNote
            cancellation={product.cancellation}
            unchecked={uncheckedItems(product).includes('cancellation')}
            viewOnly={viewOnly}
          />
        )}
        <Facts product={product} />
        {accepts(kind, 'vehicle') && <VehicleFacts {...sections} />}
        <Renewals {...sections} />
        {note !== undefined && (
          <section className="section">
            <h2>{ITEM_NAMES.note}</h2>
            <p className="text written">{note}</p>
            {!viewOnly && !accepts(kind, 'note') && (
              <Confirm
                label="メモを消す"
                question="「人」には、メモを入れない決まりです。このメモを消しますか。元に戻せません。"
                answer="消す"
                disabled={!canEdit}
                action={() => library.entries.removeNote(id, note)}
              />
            )}
          </section>
        )}
        <div className="stack push-down">
          {disposed ? (
            <>
              <p className="aside">{partingOf(product).about}</p>
              {!viewOnly && (
                <TakeBack
                  library={library}
                  entry={entry}
                  disabled={!canEdit}
                  onDone={() => {
                    setMoved('一覧に戻しました。');
                  }}
                />
              )}
            </>
          ) : (
            !isBack && dispose
          )}
          {!viewOnly && vault && !waitsForChoice(entry) && (
            <Move
              library={library}
              state={state}
              entry={entry}
              vault={vault}
              disabled={!canEdit}
              onMoved={onMoved}
            />
          )}
          {!viewOnly && (
            <Confirm
              label={`この${nounOf(product)}を消す`}
              question={[
                `この${nounOf(product)}を消しますか。`,
                waiting && 'まだ送っていない編集は捨てます。',
                '30 日の間は、設定の「消したもの」から戻せます。',
                kind === 'contract' &&
                  !disposed &&
                  '解約しただけなら、「解約した」にすると、記録が残ります。',
              ]
                .filter(Boolean)
                .join('')}
              answer="消す"
              disabled={!canEdit}
              action={async () => {
                const problem = await library.remove(entry);
                if (!problem && shown()) onRemoved(entry);
                return problem;
              }}
            />
          )}
        </div>
      </main>
    </>
  );
}

/** 設置場所と、買ったときのことと、公式サイト。1 つも入っていなければ出さない */
function Facts({ product }: { product: ProductEntry['product'] }) {
  const { place, purchasedOn, price, shop, orderNumber, siteUrl } = product;
  const siteHost = siteUrl === undefined ? undefined : linkHost(siteUrl);
  const facts = [place, purchasedOn, price, shop, orderNumber, siteHost];
  if (facts.every((fact) => fact === undefined)) return null;
  return (
    <section className="section" aria-label="くわしいこと">
      <dl className="facts">
        {place !== undefined && (
          <div className="wide">
            <dt>{ITEM_NAMES.place}</dt>
            <dd className="place">{place}</dd>
          </div>
        )}
        {purchasedOn !== undefined && (
          <div>
            <dt>{ITEM_NAMES.purchasedOn}</dt>
            <dd>{dateText(purchasedOn)}</dd>
          </div>
        )}
        {price !== undefined && (
          <div>
            <dt>{ITEM_NAMES.price}</dt>
            <dd>
              <Amount value={price} />
            </dd>
          </div>
        )}
        {(['shop', 'orderNumber'] as const).map(
          (name) =>
            product[name] !== undefined && (
              <div key={name}>
                <dt>{ITEM_NAMES[name]}</dt>
                <dd className="place">{product[name]}</dd>
              </div>
            ),
        )}
        {siteHost !== undefined && (
          <div className="wide">
            <dt>{ITEM_NAMES.siteUrl}</dt>
            <dd>
              <a href={siteUrl} target="_blank" rel="noopener noreferrer" className="site-link">
                <Icon name="link" size={20} />
                <span>{siteHost}</span>
                <span className="visually-hidden">新しいタブで開きます</span>
              </a>
            </dd>
          </div>
        )}
      </dl>
    </section>
  );
}
