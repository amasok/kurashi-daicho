import {
  ASSET_TYPE_NAMES,
  ASSET_TYPES,
  isBond,
  isCheapCoin,
  isCrypto,
  INITIAL_MATURITY_NOTICE,
  isDollar,
  isGold,
  keepsBalance,
  isKnownAssetType,
  isSameHolder,
  isKnownWrapper,
  MAX_ASSET_TEXT_LENGTH,
  oneLine,
  type Lot,
  type Product,
  hasUnits,
  priceDecimals,
  quantityDecimals,
  takesCurrency,
  canChangeCurrency,
  UNSORTED_NAME,
  WRAPPER_NAMES,
  wrappersFor,
} from '@torisetsu/domain/library';
import type { Currency } from '@torisetsu/domain/rates';
import { type ReactNode, useState } from 'react';
import {
  type AssetFields,
  type AssetNames,
  type AssetType,
  currencyFor,
  isRetailBond,
  type LotFields,
  pricedUnitText,
  typeName,
  unitOf,
} from '../application/asset-input.ts';
import { NoticeChoice } from './notice.tsx';
import { RATE_MISTAKE, RateField } from './rate-field.tsx';
import { useUsdRates } from './rates.tsx';
import { shownRate } from '../application/rate-input.ts';
import { ratedLot } from '../application/asset-input.ts';
import {
  AmountField,
  CountField,
  DateField,
  type FieldState,
  Radios,
  TextField,
} from './fields.tsx';

// 資産の、銘柄のことと、持ち分の欄。登録と、持ち分を足す・直す画面で使う

type FieldOf = (name: string) => FieldState;

const TOO_LONG = `${String(MAX_ASSET_TEXT_LENGTH)} 文字までで入れてください。`;
export const unitPriceHelp = (asset: AssetLike): string =>
  isDollar(asset)
    ? '「150」か「150.25」のように、小数 4 桁までのドルの数字で入れてください。'
    : `「2650」か「${isCheapCoin(asset) ? '0.00125' : '2650.5'}」のように、小数 ${String(priceDecimals(asset))} 桁までの数字で入れてください。`;
/** 数の欄の書き方。金と債券は、別の文にする */
export const quantityHelp = (asset: AssetLike): string =>
  isCrypto(asset)
    ? `枚数を、「2」か「0.005」のように、小数 ${String(quantityDecimals(asset))} 桁までの数字で入れてください。${quantityDecimals(asset) > 4 ? '100 万枚以上は入れられません。' : ''}`
    : '数を、「100」か「0.5」のように、小数 4 桁までの数字で入れてください。';
type AssetLike = AssetType;
/** 欄の名前に付ける通貨 */
export const currencyName = (asset: AssetLike): string => (isDollar(asset) ? 'ドル' : '円');
export const ASSET_MISTAKES = {
  type: '種類を選んでください。',
  cheapCoin: '1 枚の値段を選んでください。',
  code: `コードか記号は、${TOO_LONG}`,
  isUnsorted: '種類を選んでください。',
  currency: '通貨を選んでください。',
  sector: `セクターは、${TOO_LONG}`,
  region: `地域は、${TOO_LONG}`,
  purity: `純度は、${TOO_LONG}`,
  holder: `だれのものかは、${TOO_LONG}`,
  issue: 'どの債券かを選んでください。',
  rateKind: '金利を選んでください。',
  rate: '年の利率は、「1.25」のように、小数 3 桁までの % の数字で入れてください。利子がなければ 0 です。',
  months: '利子の入る月を選んでください。利子がなければ、利率を 0 にします。',
  maturesOn: '満期の日を入れてください。',
  notice: '知らせる日を選んでください。',
  yieldRate:
    '年の利回りは、「4.2」のように、小数 3 桁までの、100 までの % の数字で入れてください。',
  paidYen:
    '円で払った額は、残高を入れてから、「1500000」のように 1 以上の円の数字だけで入れてください。',
  rebindsPaid: '円で払った額を確かめてください。',
} satisfies Record<keyof AssetFields, string>;
export const lotMistakes = (asset: AssetLike) =>
  ({
    holder: `だれのものかは、${TOO_LONG}`,
    account: `${accountName(asset)}は、${TOO_LONG}`,
    wrapper: '口座の区分を選んでください。',
    quantity: isGold(asset)
      ? '本数を、「3」のように数字で入れてください。'
      : isBond(asset)
        ? '額面を、「1000000」のように数字で入れてください。'
        : quantityHelp(asset),
    weight: '1 本の重さを、「100」のように g の数字で入れてください。',
    cost: `買値は、${unitPriceHelp(asset)}`,
    usdRate: RATE_MISTAKE,
    boughtOn: '買った日を、今日までの日付で入れるか、空にしてください。',
    shop: `店は、${TOO_LONG}`,
  }) satisfies Record<keyof LotFields, string>;
export const quoteMistakes = (asset: AssetLike) => ({
  on: 'いつの値段かを、今日までの日付で入れてください。',
  price: `値段は、${unitPriceHelp(asset)}`,
});

const accountName = (asset: AssetLike): string =>
  isGold(asset) ? '保管場所' : isCrypto(asset) ? '取引所・ウォレット' : '証券口座';

export const wrapperText = (wrapper: string): string =>
  isKnownWrapper(wrapper) ? WRAPPER_NAMES[wrapper] : oneLine(wrapper);

/** 東京証券取引所の 33 業種 */
const SECTORS = [
  ...['水産・農林業', '鉱業', '建設業', '食料品', '繊維製品', 'パルプ・紙', '化学', '医薬品'],
  ...['石油・石炭製品', 'ゴム製品', 'ガラス・土石製品', '鉄鋼', '非鉄金属', '金属製品', '機械'],
  ...['電気機器', '輸送用機器', '精密機器', 'その他製品', '電気・ガス業', '陸運業', '海運業'],
  ...['空運業', '倉庫・運輸関連業', '情報・通信業', '卸売業', '小売業', '銀行業'],
  ...['証券、商品先物取引業', '保険業', 'その他金融業', '不動産業', 'サービス業'],
];
const REGIONS = ['日本', '米国', '世界', '先進国', '新興国'];
const withUsed = (used: readonly string[], common: readonly string[]): readonly string[] => [
  ...new Set([...used, ...common]),
];

/** 種類の選択肢で、分ける前の「海外株・ETF」のままにすること */
const UNSORTED = 'unsorted';

/** 銘柄のこと。残高で持つものには、だれのものかだけを聞く。金には、コードやセクターを聞かない */
export function AssetFieldset({
  value,
  field,
  names,
  vaultId,
  allows = () => true,
  before,
  onChange,
}: {
  value: AssetFields;
  vaultId: string | undefined;
  field: FieldOf;
  names: AssetNames;
  /** 替えてよい種類か。替えられないものは、選ばせない */
  allows?: (type: string) => boolean;
  /** 直す前の記録。新しく登録するときは null */
  before: Product | null;
  onChange: (part: Partial<AssetFields>) => void;
}) {
  // ほかの種類を選んだ後も、前のままに戻せるように、開いたときの種類を覚えておく
  const [wasUnsorted] = useState(value.isUnsorted);
  const [wasCurrency] = useState(value.currency);
  const [isChosen, setChosen] = useState(false);
  const types = ASSET_TYPES.filter((type) => allows(type) || type === value.type);
  const text = (name: 'code' | 'sector' | 'region' | 'purity') => ({
    ...field(name),
    maxLength: MAX_ASSET_TEXT_LENGTH,
    value: value[name],
    onChange: (entered: string) => {
      onChange({ [name]: entered });
    },
  });
  return (
    <>
      <Radios
        {...field('type')}
        legend="種類"
        value={value.isUnsorted ? UNSORTED : value.type}
        options={[
          ...(wasUnsorted ? [[UNSORTED, `${UNSORTED_NAME}（前のまま）`] as const] : []),
          ...types.map((type) => [type, ASSET_TYPE_NAMES[type]] as const),
          ...(isKnownAssetType(value.type) ? [] : [[value.type, value.type] as const]),
        ]}
        onChange={(type) => {
          onChange(
            type === UNSORTED
              ? { type: 'stock-foreign', isUnsorted: true, currency: wasCurrency }
              : {
                  ...{ type, isUnsorted: false },
                  currency: currencyFor(type, value, isChosen, before),
                },
          );
        }}
      />
      {before?.asset && keepsBalance(before.asset) ? (
        <p className="aside">{typeName(before.asset)}は、ほかの種類に替えられません。</p>
      ) : (
        ASSET_TYPES.some((type) => !keepsBalance({ type }) && !types.includes(type)) && (
          <p className="aside">
            持ち分か値段か配当が入っているので、数の意味が変わる種類には替えられません。
          </p>
        )
      )}
      {takesCurrency(value) && (
        <CurrencyChoice
          {...{ value, before }}
          field={field('currency')}
          onChange={(currency) => {
            setChosen(true);
            onChange({ currency });
          }}
        />
      )}
      {keepsBalance(value) ? (
        <HolderField
          field={field('holder')}
          value={value.holder}
          known={names.holders}
          onChange={(holder) => {
            onChange({ holder });
          }}
        />
      ) : isGold(value) ? (
        <TextField {...text('purity')} label="純度" placeholder="例：99.99%" />
      ) : isCrypto(value) ? (
        <CoinFieldset {...{ value, field, before, onChange }}>
          <TextField {...text('code')} label="記号" placeholder="例：BTC" />
        </CoinFieldset>
      ) : isBond(value) ? (
        <BondFieldset {...{ value, field, vaultId, onChange }}>
          {!isRetailBond(value) && (
            <div className="field-pair">
              <TextField {...text('code')} label="コード" />
              <TextField
                {...text('region')}
                label="地域"
                placeholder="例：日本、米国"
                suggestions={withUsed(names.regions, REGIONS)}
              />
            </div>
          )}
        </BondFieldset>
      ) : (
        <>
          <div className="field-pair">
            <TextField {...text('code')} label="証券コード" />
            <TextField
              {...text('region')}
              label="地域"
              placeholder="例：日本、世界"
              suggestions={withUsed(names.regions, REGIONS)}
            />
          </div>
          <TextField
            {...text('sector')}
            label="セクター"
            suggestions={withUsed(
              names.sectors,
              value.type.startsWith('stock') ? SECTORS : ['全世界株', '国内株', '米国株', '債券'],
            )}
          />
        </>
      )}
    </>
  );
}

const CURRENCY_NAMES: Readonly<Record<Currency, string>> = { usd: 'ドル', jpy: '円' };

/** 値段と買値か、残高を、どの通貨で入れるか。額が入っていれば、数の意味が変わるので替えられない */
function CurrencyChoice({
  value,
  before,
  field,
  onChange,
}: {
  value: AssetFields;
  before: Product | null;
  field: FieldState;
  onChange: (currency: Currency) => void;
}) {
  const holdsBalance = keepsBalance(value);
  // はじめに選んであるほうを、先に並べる
  const all = holdsBalance ? (['jpy', 'usd'] as const) : (['usd', 'jpy'] as const);
  const options = all.filter(
    (each) => each === value.currency || before === null || canChangeCurrency(before, each),
  );
  return (
    <>
      <Radios
        {...field}
        legend={holdsBalance ? '残高の通貨' : '値段と買値の通貨'}
        value={value.currency}
        options={options.map((each) => [each, CURRENCY_NAMES[each]])}
        onChange={onChange}
      />
      <p className="aside">
        {holdsBalance
          ? options.length === 1
            ? '残高が入っているので、通貨は替えられません。ほかの通貨の分は、別の口座として足します。'
            : `${value.currency === 'usd' ? 'いまのレートで計算した円も出ます。' : ''}残高を入れた後は、替えられません。`
          : options.length === 1
            ? '買値か値段か配当が入っているので、通貨は替えられません。ほかの通貨の分は、別の銘柄として足します。'
            : `${value.currency === 'usd' ? 'いまのレートで計算した円も出ます。' : '海外のものは、円に直した値段を入れます。'}買値や値段を入れた後は、替えられません。`}
      </p>
    </>
  );
}

/** 秘密鍵などを入れさせない。暗号資産の登録と、持ち分の画面に出す */
const NO_SECRETS =
  '秘密鍵と、復元用の単語（シードフレーズ）は、メモも含めて、どこにも入れないでください。';

/** 暗号資産のこと。数と値段を何桁まで入れられるかは、はじめに決め、入れた後は替えられない */
function CoinFieldset({
  value,
  field,
  before,
  onChange,
  children,
}: {
  value: AssetFields;
  field: FieldOf;
  before: Product | null;
  onChange: (part: Partial<AssetFields>) => void;
  children: ReactNode;
}) {
  const isFixed = before !== null && hasUnits(before);
  return (
    <>
      {children}
      {isFixed ? (
        !isCrypto(before.asset) && (
          <p className="aside">
            いままでの数・値段・売買は、そのまま残ります。これからも、数は小数 4
            桁までです。「ほか」には戻せません。
          </p>
        )
      ) : (
        <>
          <Radios
            {...field('cheapCoin')}
            legend="1 枚の値段"
            value={value.cheapCoin ? 'cheap' : 'fine'}
            options={[
              ['fine', '1 円以上'],
              ['cheap', '1 円未満'],
            ]}
            onChange={(chosen) => {
              onChange({ cheapCoin: chosen === 'cheap' });
            }}
          />
          <p className="aside">
            {value.cheapCoin
              ? '値段は小数 10 桁まで、枚数は小数 4 桁まで入れられます。'
              : '枚数は、小数 8 桁まで入れられます。100 万枚以上持っているなら「1 円未満」にします。'}
            持ち分や値段を入れた後は、替えられません。
          </p>
        </>
      )}
      {/* 登録のときは、すぐ下の持ち分の欄に出る */}
      {before && <p className="aside">{NO_SECRETS}</p>}
    </>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);

/** 債券のこと。利子と満期は、ここから計算する */
function BondFieldset({
  value,
  field,
  vaultId,
  onChange,
  children,
}: {
  value: AssetFields;
  field: FieldOf;
  vaultId: string | undefined;
  onChange: (part: Partial<AssetFields>) => void;
  children: ReactNode;
}) {
  const { months } = value;
  return (
    <>
      <Radios
        {...field('issue')}
        legend="どの債券"
        value={value.issue}
        options={[
          ['retail', '個人向け国債'],
          ['other', '社債・外国の債券など'],
        ]}
        onChange={(issue) => {
          onChange({ issue });
        }}
      />
      <p className="aside">
        {isRetailBond(value)
          ? '値段は動かないので、評価額は額面のままです。'
          : '値段を入れて、評価額を出します。外国の債券は、額面も値段も円にして入れます。為替は計算しません。'}
      </p>
      {children}
      <Radios
        {...field('rateKind')}
        legend="金利"
        value={value.rateKind}
        options={[
          ['floating', '変動'],
          ['fixed', '固定'],
        ]}
        onChange={(rateKind) => {
          onChange({ rateKind });
        }}
      />
      <TextField
        {...field('rate')}
        label="年の利率（%、税を引く前）"
        inputMode="decimal"
        required
        hint="利子がなければ 0 にします。"
        value={value.rate}
        onChange={(rate) => {
          onChange({ rate });
        }}
      />
      <fieldset className="chips chips-months">
        <legend>利子の入る月</legend>
        {MONTHS.map((month) => (
          <label key={month}>
            <input
              type="checkbox"
              name={field('months').name}
              checked={months.includes(month)}
              onChange={({ target }) => {
                onChange({
                  months: target.checked
                    ? [...months, month].sort((a, b) => a - b)
                    : months.filter((each) => each !== month),
                });
              }}
            />
            {month}月
          </label>
        ))}
      </fieldset>
      <p className="aside">
        1 回の利子は、額面 × 利率 ÷ 選んだ月の数です。途中で買ったときの経過利子は計算しません。
      </p>
      <DateField
        {...field('maturesOn')}
        label="満期の日"
        required
        value={value.maturesOn}
        onChange={(maturesOn) => {
          onChange({ maturesOn });
        }}
      />
      <NoticeChoice
        legend="満期の前に知らせますか"
        chosen={INITIAL_MATURITY_NOTICE}
        days={value.notice}
        vaultId={vaultId}
        onChange={(notice) => {
          onChange({ notice });
        }}
      />
    </>
  );
}

/** だれのものか。前に使った名前は、押して選べるようにする。書き間違いで、別の人に分かれないように */
function HolderField({
  field,
  value,
  known,
  onChange,
}: {
  field: FieldState;
  value: string;
  known: readonly string[];
  onChange: (holder: string) => void;
}) {
  const same = known.find((name) => isSameHolder(name, value));
  const [isTyping, setTyping] = useState(false);
  // 候補は、保管庫を替えたときや、同期したときにも変わる。候補にない名前は、いつも欄に出す
  const isOther = isTyping || (value !== '' && same === undefined);
  return (
    <>
      {known.length > 0 && (
        <Radios
          legend="だれのもの"
          value={isOther ? 'other' : same === undefined ? 'none' : `name ${same}`}
          options={[
            ...known.map((name) => [`name ${name}`, name] as const),
            ['other', 'ほかの人'],
            ['none', '決めない'],
          ]}
          onChange={(chosen) => {
            setTyping(chosen === 'other');
            onChange(chosen.startsWith('name ') ? chosen.slice('name '.length) : '');
          }}
        />
      )}
      {(known.length === 0 || isOther) && (
        <TextField
          {...field}
          label={known.length === 0 ? 'だれのもの' : 'ほかの人の名前'}
          placeholder="例：はると"
          maxLength={MAX_ASSET_TEXT_LENGTH}
          value={value}
          onChange={(name) => {
            setTyping(true);
            onChange(name);
          }}
        />
      )}
    </>
  );
}

export function LotFieldset({
  asset,
  value,
  field,
  names,
  today,
  isSplit = false,
  isTraded = false,
  isAtPar = false,
  before,
  onChange,
}: {
  asset: NonNullable<AssetType>;
  value: LotFields;
  field: FieldOf;
  names: AssetNames;
  today: string;
  /** 精錬分割で受け取ったもの。買ったときのことは、分割する前のもの */
  isSplit?: boolean;
  /** 売買の記録がある。数と買値は、それを当てる前の、始まりのもの */
  isTraded?: boolean;
  /** 個人向け国債。いつも額面と同じ額で買うので、買値を聞かない */
  isAtPar?: boolean;
  /** 直す前の持ち分 */
  before?: Lot | undefined;
  onChange: (part: Partial<LotFields>) => void;
}) {
  const hasBars = isGold(asset);
  const { rates } = useUsdRates(isDollar(asset));
  // 入っている買値は、見えないまま保存しない
  const [hadCost, setHadCost] = useState(value.cost !== '');
  if (!hadCost && value.cost !== '') setHadCost(true);
  const wrappers = wrappersFor(asset);
  const set = (name: Exclude<keyof LotFields, 'usdRate'>) => ({
    ...field(name),
    value: value[name],
    onChange: (entered: string) => {
      onChange({ [name]: entered });
    },
  });
  const unit = unitOf(asset);
  const quantity = (
    <CountField
      {...set('quantity')}
      label={`${isTraded ? '始まりの' : ''}${hasBars ? '本数' : isBond(asset) ? '額面（円）' : unit ? `数（${unit}）` : '数'}`}
      inputMode="decimal"
    />
  );
  const cost = (
    <AmountField
      {...set('cost')}
      label={`${isSplit ? '分割する前の買値' : isTraded ? '始まりの買値' : '買値'}（${pricedUnitText(asset)}、${currencyName(asset)}）`}
      inputMode="decimal"
    />
  );
  const boughtOn = (
    <DateField
      {...set('boughtOn')}
      label="買った日（なくてもよい）"
      // 先の日付が入ってしまっていても、ほかの欄だけを直せる
      max={value.boughtOn > today ? value.boughtOn : today}
    />
  );
  return (
    <>
      <HolderField {...set('holder')} field={field('holder')} known={names.holders} />
      <TextField
        {...set('account')}
        label={accountName(asset)}
        placeholder={hasBars ? '例：貸金庫' : isCrypto(asset) ? '例：自分のウォレット' : undefined}
        maxLength={MAX_ASSET_TEXT_LENGTH}
        suggestions={names.accounts}
        hint={
          hasBars
            ? '番号は入れません。'
            : isCrypto(asset)
              ? `名前だけを入れます。${NO_SECRETS}`
              : '証券会社の名前です。口座の番号は入れません。'
        }
      />
      {hasBars ? (
        <>
          <div className="field-pair">
            <CountField {...set('weight')} label="1 本の重さ（g）" inputMode="decimal" />
            {quantity}
          </div>
          {cost}
          <TextField
            {...set('shop')}
            label="買った店"
            maxLength={MAX_ASSET_TEXT_LENGTH}
            suggestions={names.shops}
          />
        </>
      ) : (
        <>
          {wrappers.length > 0 && (
            <Radios
              {...field('wrapper')}
              legend="口座の区分"
              value={value.wrapper}
              options={[
                ...wrappers.map((wrapper) => [wrapper, WRAPPER_NAMES[wrapper]] as const),
                ...(value.wrapper === '' || wrappers.some((wrapper) => wrapper === value.wrapper)
                  ? []
                  : [[value.wrapper, wrapperText(value.wrapper)] as const]),
                ['', '決めない'],
              ]}
              onChange={(wrapper) => {
                onChange({ wrapper });
              }}
            />
          )}
          {isAtPar && !hadCost ? (
            quantity
          ) : (
            <div className="field-pair">
              {quantity}
              {cost}
            </div>
          )}
        </>
      )}
      {boughtOn}
      {isDollar(asset) && (
        <RateField
          field={field('usdRate')}
          label={`${isTraded ? '始まりの買値の' : '買った日の'}レート`}
          day="買った日"
          shown={shownRate(value.usdRate, value.boughtOn, ratedLot(before), rates)}
          on={value.boughtOn}
          onChange={(usdRate) => {
            onChange({ usdRate });
          }}
        />
      )}
    </>
  );
}
