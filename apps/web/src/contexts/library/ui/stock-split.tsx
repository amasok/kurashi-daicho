import {
  lotsLeftOut,
  needsBenefitCheck,
  oneLine,
  parseCalendarDate,
  type Product,
  stockSplitsOf,
  splitPriceDay,
  type StockSplit,
  takesStockSplits,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import { holdingText, unitOf } from '../application/asset-input.ts';
import { stockSplitProblem } from '../application/entries.ts';
import type { WriteProblem } from '../application/state.ts';
import {
  hasOldDividends,
  isPlannedSplit,
  type LotPreview,
  previewStockSplit,
  type SeenStockSplits,
  seenStockSplits,
  splitDayHint,
  splitName,
  splitUnitText,
  type StockSplitFields,
  stockSplitFields,
  toStockSplit,
} from '../application/stock-split-input.ts';
import { UnitPrice, useCountText } from './amount.tsx';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { Moved } from './editing.tsx';
import { Confirm } from './confirm.tsx';
import { HistoryRow, SectionHead, type SectionProps } from './sections.tsx';
import { CountField, DateField, EntryScreen, Radios, useEntryForm } from './fields.tsx';
import { calledName, dateText, problemTextFor } from './messages.ts';
import { stockSplitPath } from './navigation.ts';
import { ProblemText, useAction } from './parts.tsx';

// 株式分割と併合を、見せる・足す・直す・消す (docs/assets.md の「株式分割・併合」)

/** 銘柄の画面の「株式分割・併合」。予定も、済んだものも並べる */
export function StockSplits({
  library,
  entry: { id, product },
  navigation,
  canEdit,
}: Pick<SectionProps, 'library' | 'entry' | 'navigation'> & { canEdit: boolean }) {
  const [busy, problem, run] = useAction();
  const splits = stockSplitsOf(product).reverse();
  if (!takesStockSplits(product.asset) || (splits.length === 0 && !canEdit)) return null;
  return (
    <section className="section" aria-label="株式分割・併合">
      <SectionHead title="株式分割・併合">
        {canEdit && (
          <navigation.Link to={stockSplitPath(id)} className="section-action">
            分割・併合を入れる
          </navigation.Link>
        )}
      </SectionHead>
      {needsBenefitCheck(product) && (
        <div className="note stack" role="note">
          <p>
            <strong>優待の条件を確かめてください</strong>
            <br />
            分割や併合の後に、「何株以上」が変わることがあります。ここでは自動で直しません。
          </p>
          {canEdit && (
            <div className="deadline-actions">
              <button
                type="button"
                className="button"
                aria-disabled={busy}
                onClick={() => {
                  run(() => library.entries.markSplitBenefits(id));
                }}
              >
                確かめた
              </button>
            </div>
          )}
          <ProblemText problem={problem} text={problemTextFor(product)} />
        </div>
      )}
      {splits.length === 0 ? (
        <p className="aside">
          あったときに 1 回入れると、全員の数・平均の買値・配当の予定がまとめて直ります。
        </p>
      ) : (
        <ul className="rows">
          {splits.map((split) => {
            const day = splitPriceDay(product, split);
            const left = lotsLeftOut(product, split).length;
            return (
              <HistoryRow
                key={split.id}
                to={canEdit ? stockSplitPath(id, split.id) : null}
                Link={navigation.Link}
                title={`${dateText(split.on)}に ${splitUnitText(product.asset, split)}の${splitName(product.asset, split)}`}
                details={[
                  ...(split.done
                    ? []
                    : [
                        `予定。${day === split.on ? 'この日' : `権利落ち日の${dateText(day)}`}から、数と平均の買値が変わります`,
                      ]),
                  ...(left > 0 ? [`当てていない持ち分が ${String(left)} つあります`] : []),
                ]}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** 分割か併合を、足すか直す。`splitId` が null なら、足す */
export function StockSplitScreen({ splitId, ...props }: ScreenOf & { splitId: string | null }) {
  const { product } = props.entry ?? {};
  const split = product?.stockSplits?.find(({ id }) => id === splitId);
  const found = product && seenStockSplits(product);
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={
        product && !takesStockSplits(product.asset)
          ? '株式分割と併合は、株・ETF・投資信託だけで使えます'
          : splitId !== null && !split
            ? 'この分割の記録は見つかりません'
            : null
      }
    >
      {({ key, seen, ...form }) =>
        seen && <StockSplitForm key={key} {...form} seen={{ all: seen, split }} />
      }
    </AssetScreen>
  );
}

const [CHANGES, KEEPS] = ['changes', 'keeps'] as const;

function StockSplitForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen: { all, split: before },
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<{ readonly all: SeenStockSplits; readonly split: StockSplit | undefined }>) {
  const { asset } = product;
  const [input, setInput] = useState<StockSplitFields>(() =>
    stockSplitFields(before, product, today),
  );
  const split = toStockSplit(input, product, today);
  const on = parseCalendarDate(input.on);
  const isComing = on !== undefined && isPlannedSplit(product, { on }, today);
  const previewOf = (read: ReturnType<typeof toStockSplit>) =>
    typeof read === 'string' ? undefined : previewStockSplit(product, read, before?.id, today);
  const tried = previewOf(split);
  const isFar = tried === 'far-count';
  // 数の欄を直している間も、表と欄を消さない
  const preview =
    isFar || (typeof split === 'string' && split.startsWith('count-'))
      ? previewOf(toStockSplit({ ...input, counts: {} }, product, today))
      : tried;
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const unit = unitOf(asset) || '株';
  const countMistake = `分割の直後の数を、証券会社の画面のとおりに数字で入れてください。`;
  const form = useEntryForm({
    mistakes: {
      on: '効力が出る日を入れてください。',
      to: '「1 → 5」のように、前と後で違う数字を入れてください。',
      ...Object.fromEntries(all.lots.map((lot) => [`count-${lot.id}`, countMistake])),
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (typeof split === 'string' ? split : null),
    save: () =>
      saveBy(async () => {
        if (typeof split === 'string') return 'invalid';
        return finish(
          before
            ? await library.entries.editStockSplit(id, all, before.id, split)
            : await library.entries.addStockSplit(id, all, split),
        );
      }),
  });
  const set = (part: Partial<StockSplitFields>) => {
    setInput((entered) => ({ ...entered, ...part }));
  };
  /** 比率と日付が変われば、前に入れた端数の数は使えない */
  const setRatio = (part: Partial<StockSplitFields>) => {
    set({ ...part, counts: {} });
  };
  return (
    <EntryScreen
      title={before ? '分割・併合の記録' : '分割・併合を入れる'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        before && (
          <Confirm
            label={before.done ? 'この記録を取り消す' : 'この予定を消す'}
            question={
              before.done
                ? 'この分割を取り消しますか。数・平均の買値・配当の予定・グラフが、分割の前に戻ります。'
                : 'この予定を消しますか。'
            }
            answer={before.done ? '取り消す' : '消す'}
            disabled={!writable}
            action={() =>
              saveBy(async () => finish(await library.entries.removeStockSplit(id, all, before.id)))
            }
          />
        )
      }
    >
      {isMoved && <Moved />}
      <p className="current-price">
        <strong>{calledName(product)}</strong>
      </p>
      <DateField
        {...form.field('on')}
        label="効力が出る日"
        required
        value={input.on}
        onChange={(entered) => {
          setRatio({ on: entered });
        }}
        hint={splitDayHint(asset)}
      />
      <div className="split-ratio">
        <CountField
          {...form.field('from')}
          label={`前の数（${unit}）`}
          inputMode="decimal"
          required
          value={input.from}
          onChange={(from) => {
            setRatio({ from });
          }}
        />
        <span aria-hidden="true">→</span>
        <CountField
          {...form.field('to')}
          label={`後の数（${unit}）`}
          inputMode="decimal"
          required
          value={input.to}
          onChange={(to) => {
            setRatio({ to });
          }}
        />
      </div>
      <p className="aside">
        1 {unit}が 5 {unit}になる分割は 1 → 5、10 {unit}が 1 {unit}になる併合は 10 → 1 です。
      </p>
      {preview &&
        (typeof preview === 'string' ? (
          <p className="note trade-preview">
            {problemTextFor(product)(stockSplitProblem(preview))}
          </p>
        ) : (
          <>
            {preview.lots.length > 0 && (
              <fieldset className="split-lots">
                <legend>
                  {isComing ? 'その日からの、数と平均の買値' : '保存した後の、数と平均の買値'}
                </legend>
                {preview.lots.map((each) => (
                  <SplitLotRow
                    key={each.lot.id}
                    preview={each}
                    {...{ product, isComing }}
                    field={form.field(`count-${each.lot.id}`)}
                    count={input.counts[each.lot.id]}
                    onCount={(count) => {
                      setInput((entered) => ({
                        ...entered,
                        counts: { ...entered.counts, [each.lot.id]: count },
                      }));
                    }}
                    onExclude={(isExcluded) => {
                      setInput(({ excluded, ...entered }) => ({
                        ...entered,
                        excluded: isExcluded
                          ? [...excluded, each.lot.id]
                          : excluded.filter((other) => other !== each.lot.id),
                      }));
                    }}
                  />
                ))}
              </fieldset>
            )}
            {isFar && (
              <p className="note trade-preview">
                {problemTextFor(product)(stockSplitProblem('far-count'))}
              </p>
            )}
            {hasOldDividends(product, on) && (
              <>
                <Radios
                  legend="配当の予定（1 株あたり）"
                  value={input.keepsDividends ? KEEPS : CHANGES}
                  options={[
                    [CHANGES, '一緒に直す'],
                    [KEEPS, 'もう分割の後の額'],
                  ]}
                  onChange={(chosen) => {
                    set({ keepsDividends: chosen === KEEPS });
                  }}
                />
                {preview.dividends.length > 0 && (
                  <ul className="aside split-dividends">
                    {preview.dividends.map((each) => (
                      <li key={each.id}>
                        {each.month} 月ごろ <UnitPrice asset={asset} price={each.before} /> →{' '}
                        <UnitPrice asset={asset} price={each.after} />
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </>
        ))}
      <p className="aside">
        買った額・売買の記録・入った配当は変わりません。株主優待の「何株以上」は、自動では直しません。
      </p>
    </EntryScreen>
  );
}

function SplitLotRow({
  preview: { lot, before, after, rounded, isExcluded },
  product: { asset },
  isComing,
  field,
  count,
  onCount,
  onExclude,
}: {
  preview: LotPreview;
  product: Pick<Product, 'asset'>;
  isComing: boolean;
  field: ReturnType<ReturnType<typeof useEntryForm>['field']>;
  count: string | undefined;
  onCount: (count: string) => void;
  onExclude: (isExcluded: boolean) => void;
}) {
  const countText = useCountText();
  const name = [lot.holder && `${oneLine(lot.holder)}の分`, lot.account && oneLine(lot.account)]
    .filter(Boolean)
    .join('、');
  const unit = unitOf(asset) || '株';
  const holding = (held: LotPreview['before']) => (
    <>
      <span className="whole">{countText(holdingText(asset, held))}</span>
      {held.average !== undefined && held.quantity !== 0 && (
        <span className="whole">
          、平均 <UnitPrice asset={asset} price={held.average} />
        </span>
      )}
    </>
  );
  return (
    <div className="split-lot">
      <strong>{name || '持ち分'}</strong>
      <dl>
        <div>
          <dt>いま</dt>
          <dd>{holding(before)}</dd>
        </div>
        <div>
          <dt>{isComing ? 'その日から' : '保存した後'}</dt>
          <dd>{holding(after)}</dd>
        </div>
      </dl>
      {rounded !== undefined && !isComing && !isExcluded && (
        <CountField
          {...field}
          label={`分割の直後の数（${unit}）`}
          inputMode="decimal"
          required
          value={count ?? rounded}
          onChange={onCount}
          hint={`1 ${unit}に満たない端数が出ます。証券会社の画面の数に合わせてください。`}
        />
      )}
      {rounded !== undefined && isComing && (
        <p className="aside">
          端数は切り捨てます。証券会社の画面の数と違ったら、その日の後に、この記録から直せます。
        </p>
      )}
      {!isComing && (
        <label className="check-row">
          <input
            type="checkbox"
            checked={isExcluded}
            onChange={() => {
              onExclude(!isExcluded);
            }}
          />
          もう分割の後の数なので、直さない
        </label>
      )}
    </div>
  );
}
