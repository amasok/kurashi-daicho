import {
  type AssetProfile,
  type CalendarDate,
  careId,
  enteredQuotes,
  hasRounds,
  isBarWeight,
  isAtPar,
  isBond,
  isCrypto,
  isDollar,
  isGold,
  kindOf,
  latestQuote,
  accepts,
  isTraded,
  type Lot,
  lotFigures,
  MAX_ASSET_TEXT_LENGTH,
  MAX_PROFILE_LENGTH,
  oneBarOf,
  type Product,
  type Quote,
  totalWeight,
} from '@torisetsu/domain/library';
import { type ReactNode, useState } from 'react';
import {
  assetNamesIn,
  currencyIn,
  gramsText,
  holdingText,
  type LotFields,
  lotFields,
  lotMistake,
  priceTitle,
  type QuoteFields,
  quoteFields,
  type SplitFields,
  splitFields,
  type SplitPlanFields,
  splittableLots,
  toBondRate,
  toLot,
  toQuote,
  toSplit,
  toSplitPlan,
  weightText,
  withShownRate,
} from '../application/asset-input.ts';
import { parseDecimal, rateText } from '../application/price.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { Amount, UnitPrice, useAmountsHidden } from './amount.tsx';
import { currencyName, LotFieldset, lotMistakes, quoteMistakes } from './asset-fields.tsx';
import { profileName } from './asset.tsx';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  CountField,
  DateField,
  EntryScreen,
  NoteField,
  SelectField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { calledName, dateText, problemTextFor } from './messages.ts';
import { productPath } from './navigation.ts';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './missing.tsx';
import { useUsdRates } from './rates.tsx';

// 資産の、持ち分・精錬分割・値段・会社のことを、1 つずつ入れて直す画面 (docs/assets.md)

export type ScreenOf = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  today: CalendarDate;
};
export type FormOf<T> = Omit<ScreenOf, 'entry'> & {
  entry: ProductEntry;
  /** 見せているもの。新しく足すときは undefined */
  seen: T;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
  onBack: () => void;
  onDone: () => void;
};

export const Moved = () => (
  <p role="alert" className="note">
    ほかの画面か端末で変わっていました。新しい内容に替えました。
  </p>
);

/**
 * 開けるかを確かめて、入力の画面を出す。見せているものがほかで変わったら、新しいもので作り直す
 * @param found 直すもの
 * @param missing 直すものがないときの文。開けるなら null
 */
export function AssetScreen<T extends object | undefined>({
  found,
  missing,
  children,
  ...props
}: ScreenOf & {
  found: T;
  missing: string | null;
  children: (props: FormOf<T> & { key: string }) => ReactNode;
}) {
  const { entry, state, navigation } = props;
  const shown = useShown();
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (!accepts(kindOf(entry.product), 'asset') || missing !== null) {
    return <NotFound text={missing ?? 'この画面は、資産だけで使えます'} onBack={back} />;
  }
  return children({
    ...{ ...props, entry, isMoved, saveBy, seen: found, onBack: back },
    key: found ? JSON.stringify(found) : 'new',
    onDone: () => {
      if (shown()) back();
    },
  });
}

/** 持ち分を足すか、直す */
export function LotScreen({ lotId, ...props }: ScreenOf & { lotId: string | null }) {
  const found =
    lotId === null ? undefined : props.entry?.product.lots?.find(({ id }) => id === lotId);
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={lotId !== null && !found ? 'この持ち分は見つかりません' : null}
    >
      {({ key, ...form }) => <LotForm key={key} {...form} />}
    </AssetScreen>
  );
}

const SPLIT_MISTAKES = {
  on: '分割した日を、今日までの日付で入れてください。',
  shop: `頼んだ所は、${String(MAX_ASSET_TEXT_LENGTH)} 文字までで入れてください。`,
  weight: '1 本の重さを、「1000」のように g の数字で入れてください。',
  into: '受け取った本数を、「10」のように数字で入れてください。',
  fee: '手数料は、「165000」のように数字だけで入れてください。',
};
/** 1 つの欄だけでは決まらない間違い。受け取った本数の欄で伝える */
const TOGETHER = {
  heavier: '分割した後の合計が、前より重くなっています。重さと本数を確かめてください。',
  more: 'いま持っている本数が、受け取った本数より多くなっています。',
};
type Together = keyof typeof TOGETHER;
const isTogether = (mistake: string): mistake is Together => mistake in TOGETHER;

function LotForm({
  library,
  state,
  writable,
  entry: { id, product, vaultId },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<Lot | undefined>) {
  const { asset = { type: 'other' } } = product;
  const hidden = useAmountsHidden();
  const before = seen?.split;
  const [lotId] = useState(() => seen?.id ?? careId(crypto.randomUUID()));
  const [input, setInput] = useState(() => lotFields(seen, asset));
  const { rates } = useUsdRates(isDollar(asset));
  const [split, setSplit] = useState(() => before && splitFields(before, seen.quantity));
  const [together, setTogether] = useState<Together | null>(null);
  const hasTrades = seen !== undefined && isTraded(product, seen.id);
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  /** 直してもらう欄か、保存する形 */
  const read = () => {
    const entered = withShownRate(input, seen, rates);
    const mistake = lotMistake(entered, asset, today, seen);
    if (mistake) return mistake;
    const lot = toLot(lotId, entered, asset, seen);
    if (!lot || !before || !split) return lot ?? 'quantity';
    const splitting = toSplit(split, before, lot, today);
    if (typeof splitting !== 'string') return { ...lot, split: splitting };
    return `split ${splitting}`;
  };
  const form = useEntryForm({
    mistakes: {
      ...lotMistakes(asset),
      ...Object.fromEntries(
        Object.entries(SPLIT_MISTAKES).map(([name, text]) => [`split ${name}`, text]),
      ),
      'split quantity': '前の本数を、「1」のように数字で入れてください。',
      ...(together && { 'split into': TOGETHER[together] }),
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      const found = read();
      if (typeof found !== 'string') return null;
      const mistake = found.replace('split ', '');
      const both = isTogether(mistake) ? mistake : null;
      setTogether(both);
      return both ? 'split into' : found;
    },
    save: () =>
      saveBy(async () => {
        const lot = read();
        if (typeof lot === 'string') return 'invalid';
        return finish(
          seen
            ? await library.entries.editLot(id, seen, lot)
            : await library.entries.addLot(id, lot),
        );
      }),
  });
  const setPart = (part: Partial<LotFields>) => {
    setInput((all) => ({ ...all, ...part }));
  };
  return (
    <EntryScreen
      title={seen ? '持ち分' : '持ち分を足す'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <div className="stack">
            {before && (
              <Confirm
                label="精錬分割を取り消す"
                question={`入れ間違えた精錬分割を取り消して、${hidden ? '分割する前' : holdingText(asset, before)}に戻しますか。${hasTrades || seen.quantity < (before.into ?? seen.quantity) ? '分割した後に売った分も、戻ります。' : ''}`}
                answer="取り消す"
                disabled={!writable}
                action={() => saveBy(async () => finish(await library.entries.undoSplit(id, seen)))}
              />
            )}
            <Confirm
              label="この持ち分を消す"
              question={`この持ち分${hasTrades ? 'と、その売買の記録' : ''}${seen.plans || seen.reinvests ? 'と、積立・再投資の設定' : ''}を消しますか。元に戻せません。売ったときは、消さずに「売買を足す」で記録します。`}
              answer="消す"
              disabled={!writable}
              action={() => saveBy(async () => finish(await library.entries.removeLot(id, seen)))}
            />
          </div>
        )
      }
    >
      {isMoved && <Moved />}
      {hasTrades && (
        <p className="note">
          売買の記録があります。ここの数と買値は、記録を当てる前の、始まりのものです。いまの数を直すときは、「売買を足す」の「実際の数に合わせる」を使います。
        </p>
      )}
      {seen && hasRounds(product) && (
        <p className="aside">毎月の積立と、分配金の再投資は、詳細の「積立・再投資」で決めます。</p>
      )}
      <LotFieldset
        asset={asset}
        value={input}
        field={form.field}
        names={assetNamesIn(state.entries, vaultId, asset)}
        today={today}
        isSplit={before !== undefined}
        isTraded={hasTrades}
        isAtPar={isAtPar(asset)}
        before={seen}
        onChange={setPart}
      />
      {split && before && (
        <SplitFieldset
          value={split}
          field={(name) => form.field(`split ${name}`)}
          max={before.on > today ? before.on : today}
          onChange={(part) => {
            setSplit((all) => all && { ...all, ...part });
          }}
        />
      )}
    </EntryScreen>
  );
}

/** 精錬分割したときのことを直す */
function SplitFieldset({
  value,
  field,
  max,
  onChange,
}: {
  value: SplitFields;
  field: ReturnType<typeof useEntryForm>['field'];
  max: string;
  onChange: (part: Partial<SplitFields>) => void;
}) {
  const set = (name: keyof SplitFields) => ({
    ...field(name),
    value: value[name],
    onChange: (entered: string) => {
      onChange({ [name]: entered });
    },
  });
  return (
    <fieldset className="warranty">
      <legend>精錬分割</legend>
      <DateField {...set('on')} label="分割した日" required max={max} />
      <TextField {...set('shop')} label="頼んだ所" maxLength={MAX_ASSET_TEXT_LENGTH} />
      <div className="field-pair">
        <CountField {...set('weight')} label="前の 1 本の重さ（g）" inputMode="decimal" />
        <CountField {...set('quantity')} label="前の本数" inputMode="numeric" />
      </div>
      <CountField
        {...set('into')}
        label="受け取った本数"
        inputMode="numeric"
        hint="後で一部を売ったときは、ここは変えずに、「売買を足す」で記録します。"
      />
      <AmountField {...set('fee')} label="手数料（円）" />
    </fieldset>
  );
}

/** 精錬分割を足す。元の本数を減らすことと、分割した分を足すことを、1 回で行う */
export function SplitScreen(props: ScreenOf) {
  const { asset, lots: all = [], trades = [], tradeSums = [] } = props.entry?.product ?? {};
  const lots = splittableLots({ ...(asset && { asset }), lots: all, trades, tradeSums });
  return (
    <AssetScreen
      {...props}
      found={{ lots: all, trades, tradeSums }}
      missing={lots.length === 0 ? '精錬分割できる金がありません' : null}
    >
      {({ key, ...form }) => <SplitForm key={key} {...form} />}
    </AssetScreen>
  );
}

function SplitForm({
  library,
  state,
  writable,
  entry: { id, product, vaultId },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<Pick<Product, 'lots' | 'trades' | 'tradeSums'>>) {
  const { asset } = product;
  const lots = splittableLots({ ...(asset && { asset }), ...seen });
  const hidden = useAmountsHidden();
  const [input, setInput] = useState<SplitPlanFields>(() => ({
    ...{ id: lots[0]?.id ?? '', count: String(lots[0]?.quantity ?? 1) },
    ...{ on: '', shop: '', fee: '', weight: '', into: '' },
  }));
  const [isHeavier, setHeavier] = useState(false);
  const lot = lots.find((each) => each.id === input.id) ?? lots[0];
  const plan = lot ? toSplitPlan(input, lot, today) : 'count';
  const form = useEntryForm({
    mistakes: {
      ...SPLIT_MISTAKES,
      ...(isHeavier && { into: TOGETHER.heavier }),
      count: hidden
        ? '分割する本数を、持っている数までの数字で入れてください。'
        : `分割する本数を、1 から ${String(lot?.quantity ?? 1)} までの数字で入れてください。`,
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      if (typeof plan !== 'string') return null;
      setHeavier(plan === 'heavier');
      return plan === 'heavier' ? 'into' : plan;
    },
    save: () =>
      saveBy(async () => {
        if (!lot || typeof plan === 'string') return 'invalid';
        const problem = await library.entries.splitLot(id, lot.start, plan);
        if (!problem) onDone();
        return problem;
      }),
  });
  if (!lot) return null;
  const names = assetNamesIn(state.entries, vaultId, asset);
  const set = (name: keyof SplitPlanFields) => ({
    ...form.field(name),
    value: input[name],
    onChange: (entered: string) => {
      setInput((all) => ({ ...all, [name]: entered }));
    },
  });
  const { cost } = lotFigures(product, lot, undefined);
  const paid =
    typeof plan === 'string'
      ? undefined
      : lotFigures(product, { ...lot, quantity: plan.count }, undefined).cost;
  const received = typeof plan !== 'string' && {
    ...{ ...lot, weight: plan.weight, quantity: plan.into },
    split: {
      ...{ on: plan.on, weight: lot.weight ?? 0, quantity: plan.count, into: plan.into },
      // 買い増した持ち分は、始まりの買値からは求められない
      ...(lot.isTraded && paid !== undefined && { paid }),
    },
  };
  const costOfOne = received ? lotFigures(product, oneBarOf(received), undefined).cost : undefined;
  return (
    <EntryScreen title="精錬分割を足す" form={form} disabled={!writable} onBack={onBack}>
      {isMoved && <Moved />}
      <DateField {...set('on')} label="分割した日" required max={today} />
      <TextField
        {...set('shop')}
        label="頼んだ所"
        maxLength={MAX_ASSET_TEXT_LENGTH}
        suggestions={names.shops}
      />
      <fieldset className="warranty">
        <legend>分割する前</legend>
        <SelectField
          {...form.field('id')}
          label="どのバーを"
          value={lot.id}
          options={lots.map((each, index) => [
            each.id,
            [
              hidden ? `${String(index + 1)} つ目` : holdingText(asset, each),
              each.holder,
              each.boughtOn && `${dateText(each.boughtOn)}に買った`,
              each.account,
            ]
              .filter(Boolean)
              .join('、'),
          ])}
          onChange={(chosen) => {
            const next = lots.find((each) => each.id === chosen);
            setInput((all) => ({ ...all, id: chosen, count: String(next?.quantity ?? 1) }));
          }}
        />
        {lot.quantity > 1 && (
          <CountField
            {...set('count')}
            label="分割する本数"
            inputMode="numeric"
            hint="残りは、いまのまま別の持ち分に残します。"
          />
        )}
        <p className="aside">
          {lot.average === undefined || cost === undefined ? (
            '買値は、まだ入れていません。'
          ) : (
            <>
              買値 1 g <Amount value={lot.average} />、
              {hidden ? '合わせて' : `${holdingText(asset, lot)}で`} <Amount value={cost} />
            </>
          )}
        </p>
      </fieldset>
      <fieldset className="warranty">
        <legend>分割した後</legend>
        <div className="field-pair">
          <CountField {...set('weight')} label="1 本の重さ（g）" inputMode="decimal" />
          <CountField {...set('into')} label="本数" inputMode="numeric" />
        </div>
        <SplitWeight input={input} lot={lot} />
      </fieldset>
      <AmountField {...set('fee')} label="手数料（円）" />
      <p className="note">
        買った日と買値は、分割した後のバーに引き継ぎます。
        {received && costOfOne !== undefined && (
          <>
            {!hidden && `${weightText(received.weight)} の `}1 本あたり <Amount value={costOfOne} />
            です。
          </>
        )}
        手数料は、買った額に入れず、別に残します。
      </p>
    </EntryScreen>
  );
}

/** 分割の前と後の、重さの違い */
function SplitWeight({ input, lot }: { input: SplitPlanFields; lot: Pick<Lot, 'weight'> }) {
  const hidden = useAmountsHidden();
  const [weight, into, count] = [input.weight, input.into, input.count].map((text) =>
    parseDecimal(text),
  );
  if (!isBarWeight(weight) || !isBarWeight(into) || !isBarWeight(count)) return null;
  const [after, before] = [totalWeight(weight, into), totalWeight(lot.weight ?? 0, count)];
  const less = Number((before - after).toFixed(4));
  return (
    <p>
      <strong>
        {!hidden && `合わせて ${gramsText(after)}\u3000`}
        {less === 0
          ? '分割の前と同じです'
          : less > 0
            ? `分割の前より${hidden ? '' : ` ${gramsText(less)} `}少なくなります`
            : `分割の前より${hidden ? '' : ` ${gramsText(-less)} `}重くなっています`}
      </strong>
    </p>
  );
}

/** 値段を入れるか、直す */
export function QuoteScreen({ on, ...props }: ScreenOf & { on: string | null }) {
  const found = enteredQuotes(props.entry?.product ?? {}).find((quote) => quote.on === on);
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={
        isAtPar(props.entry?.product.asset)
          ? '個人向け国債は、評価額が額面のままなので、値段は要りません'
          : on !== null && !found
            ? 'この値段は見つかりません'
            : null
      }
    >
      {({ key, ...form }) => <QuoteForm key={key} {...form} />}
    </AssetScreen>
  );
}

function QuoteForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<Quote | undefined>) {
  const { asset } = product;
  const quotes = enteredQuotes(product);
  const currency = currencyIn(asset);
  const [input, setInput] = useState(() => quoteFields(seen, today, asset));
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: quoteMistakes(asset),
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      const quote = toQuote(input, asset, today, seen);
      return typeof quote === 'string' ? quote : null;
    },
    save: () =>
      saveBy(async () => {
        const quote = toQuote(input, asset, today, seen);
        if (typeof quote === 'string') return 'invalid';
        return finish(
          seen
            ? await library.entries.editQuote(id, seen, quote)
            : await library.entries.addQuote(id, quote),
        );
      }),
  });
  const set = (name: keyof QuoteFields) => ({
    ...form.field(name),
    value: input[name],
    onChange: (entered: string) => {
      setInput((all) => ({ ...all, [name]: entered }));
    },
  });
  const last = latestQuote(product, today);
  const same = quotes.find((quote) => quote.on === input.on && quote.on !== seen?.on);
  return (
    <EntryScreen
      title={seen ? '値段の記録' : '値段を入れる'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <Confirm
            label="この値段を消す"
            question="この値段を消しますか。元に戻せません。"
            answer="消す"
            disabled={!writable}
            action={() => saveBy(async () => finish(await library.entries.removeQuote(id, seen)))}
          />
        )
      }
    >
      {isMoved && <Moved />}
      {!seen && (
        <p className="current-price">
          <strong>{calledName(product)}</strong>
          {last && (
            <span className="aside">
              前は <UnitPrice asset={asset} price={last.price} />（{dateText(last.on)}）
            </span>
          )}
        </p>
      )}
      <AmountField
        {...set('price')}
        label={`${priceTitle(asset)}（${currencyName(asset)}）`}
        inputMode="decimal"
        required
        hint={
          isGold(asset)
            ? '店の買取価格 (売るときの値段) を入れます。'
            : asset?.type === 'stock-jp' || currency === 'usd'
              ? undefined
              : isCrypto(asset)
                ? '取引所の、円での値段を入れます。'
                : isBond(asset)
                  ? '額面 100 円あたりの値段です。外国の債券は、円にした値段を入れます。'
                  : '海外のものは、円にした値段を入れます。'
        }
      />
      <DateField
        {...set('on')}
        label="いつの値段か"
        required
        max={seen && seen.on > today ? seen.on : today}
      />
      {same && (
        <p className="aside">
          この日の値段は、もう <UnitPrice asset={asset} price={same.price} />{' '}
          が入っています。保存すると、置き換えます。
        </p>
      )}
    </EntryScreen>
  );
}

/** 変動金利の債券の、利率だけを替える */
export function BondRateScreen(props: ScreenOf) {
  const { bond, rateCheckedAt } = props.entry?.product.asset ?? {};
  return (
    <AssetScreen
      {...props}
      found={bond && { rate: bond.rate, rateCheckedAt }}
      missing={
        props.entry && !(isBond(props.entry.product.asset) && bond?.floating)
          ? '利率を確かめるのは、変動金利の債券だけです'
          : null
      }
    >
      {({ key, seen, ...form }) => seen && <BondRateForm key={key} {...form} seen={seen} />}
    </AssetScreen>
  );
}

function BondRateForm({
  library,
  writable,
  entry: { id, product },
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<{ readonly rate: number }>) {
  const [text, setText] = useState(() => rateText(seen.rate));
  const form = useEntryForm({
    mistakes: { rate: '年の利率は、「1.25」のように、小数 3 桁までの % の数字で入れてください。' },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (toBondRate(text) === undefined ? 'rate' : null),
    save: () =>
      saveBy(async () => {
        const rate = toBondRate(text);
        if (rate === undefined) return 'invalid';
        const problem = await library.entries.setBondRate(id, seen.rate, rate);
        if (!problem) onDone();
        return problem;
      }),
  });
  return (
    <EntryScreen title="利率を確かめる" form={form} disabled={!writable} onBack={onBack}>
      {isMoved && <Moved />}
      <p className="current-price">
        <strong>{calledName(product)}</strong>
        <span className="aside">前は 年 {rateText(seen.rate)}%</span>
      </p>
      <TextField
        {...form.field('rate')}
        label="年の利率（%、税を引く前）"
        inputMode="decimal"
        required
        hint="次に入る利子の利率です。同じなら、このまま保存します。"
        value={text}
        onChange={setText}
      />
      <p className="aside">これから入る利子を計算し直します。入った利子の記録は、変わりません。</p>
    </EntryScreen>
  );
}

/** 会社のことを書くか、直す */
export function ProfileScreen(props: ScreenOf) {
  const found = props.entry?.product.asset?.profile;
  return (
    <AssetScreen
      {...props}
      found={found}
      missing={
        props.entry && !props.entry.product.asset ? '先に「編集」で種類を選んでください' : null
      }
    >
      {({ key, ...form }) => <ProfileForm key={key} {...form} />}
    </AssetScreen>
  );
}

function ProfileForm({
  library,
  writable,
  entry: { id, product },
  today,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<AssetProfile | undefined>) {
  const [text, setText] = useState(seen?.text ?? '');
  const title = profileName(product.asset);
  const form = useEntryForm({
    mistakes: { text: `${String(MAX_PROFILE_LENGTH)} 文字までです。短くしてください。` },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => (text.trim().length > MAX_PROFILE_LENGTH && text !== seen?.text ? 'text' : null),
    save: () =>
      saveBy(async () => {
        const problem = await library.entries.editProfile(id, seen, { text, on: today });
        if (!problem) onDone();
        return problem;
      }),
  });
  return (
    <EntryScreen title={title} form={form} disabled={!writable} onBack={onBack}>
      {isMoved && <Moved />}
      <NoteField
        {...form.field('text')}
        label="どんなものか"
        maxLength={MAX_PROFILE_LENGTH}
        value={text}
        onChange={setText}
      />
      <p className="aside">空にして保存すると、なくなります。</p>
    </EntryScreen>
  );
}
