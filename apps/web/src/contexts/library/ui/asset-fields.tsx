import {
  ASSET_TYPE_NAMES,
  ASSET_TYPES,
  isGold,
  isKnownAssetType,
  isKnownWrapper,
  isSameHolder,
  MAX_ASSET_TEXT_LENGTH,
  WRAPPER_NAMES,
  WRAPPERS,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  type AssetFields,
  type AssetNames,
  type LotFields,
  pricedUnitText,
  unitOf,
} from '../application/asset-input.ts';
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
const UNIT_PRICE = '「2650」か「2650.5」のように、小数 4 桁までの数字で入れてください。';
export const ASSET_MISTAKES = {
  type: '種類を選んでください。',
  code: `証券コードは、${TOO_LONG}`,
  sector: `セクターは、${TOO_LONG}`,
  region: `地域は、${TOO_LONG}`,
  purity: `純度は、${TOO_LONG}`,
} satisfies Record<keyof AssetFields, string>;
export const lotMistakes = (asset: Pick<AssetFields, 'type'> | undefined) =>
  ({
    holder: `だれのものかは、${TOO_LONG}`,
    account: `${accountName(asset)}は、${TOO_LONG}`,
    wrapper: '口座の区分を選んでください。',
    quantity: isGold(asset)
      ? '本数を、「3」のように数字で入れてください。'
      : '数を、「100」か「0.5」のように、小数 4 桁までの数字で入れてください。',
    weight: '1 本の重さを、「100」のように g の数字で入れてください。',
    cost: `買値は、${UNIT_PRICE}`,
    boughtOn: '買った日を、今日までの日付で入れるか、空にしてください。',
    shop: `店は、${TOO_LONG}`,
  }) satisfies Record<keyof LotFields, string>;
export const QUOTE_MISTAKES = {
  on: 'いつの値段かを、今日までの日付で入れてください。',
  price: `値段は、${UNIT_PRICE}`,
};

const accountName = (asset: Pick<AssetFields, 'type'> | undefined): string =>
  isGold(asset) ? '保管場所' : '証券口座';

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

/** 銘柄のこと。金には、コードやセクターを聞かない */
export function AssetFieldset({
  value,
  field,
  names,
  allows = () => true,
  onChange,
}: {
  value: AssetFields;
  field: FieldOf;
  names: AssetNames;
  /** 替えてよい種類か。替えられないものは、選ばせない */
  allows?: (type: string) => boolean;
  onChange: (part: Partial<AssetFields>) => void;
}) {
  const types = ASSET_TYPES.filter((type) => allows(type) || type === value.type);
  const text = (name: Exclude<keyof AssetFields, 'type'>) => ({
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
        value={value.type}
        options={[
          ...types.map((type) => [type, ASSET_TYPE_NAMES[type]] as const),
          ...(isKnownAssetType(value.type) ? [] : [[value.type, value.type] as const]),
        ]}
        onChange={(type) => {
          onChange({ type });
        }}
      />
      {types.length < ASSET_TYPES.length && (
        <p className="aside">
          持ち分か値段か配当が入っているので、数の意味が変わる種類には替えられません。
        </p>
      )}
      {isGold(value) ? (
        <TextField {...text('purity')} label="純度" placeholder="例：99.99%" />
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
  onChange,
}: {
  asset: Pick<AssetFields, 'type'> & { readonly per?: number };
  value: LotFields;
  field: FieldOf;
  names: AssetNames;
  today: string;
  /** 精錬分割で受け取ったもの。買ったときのことは、分割する前のもの */
  isSplit?: boolean;
  /** 売買の記録がある。数と買値は、それを当てる前の、始まりのもの */
  isTraded?: boolean;
  onChange: (part: Partial<LotFields>) => void;
}) {
  const hasBars = isGold(asset);
  const set = (name: keyof LotFields) => ({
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
      label={`${isTraded ? '始まりの' : ''}${hasBars ? '本数' : unit ? `数（${unit}）` : '数'}`}
      inputMode="decimal"
    />
  );
  const cost = (
    <AmountField
      {...set('cost')}
      label={`${isSplit ? '分割する前の買値' : isTraded ? '始まりの買値' : '買値'}（${pricedUnitText(asset)}、円）`}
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
        placeholder={hasBars ? '例：貸金庫' : undefined}
        maxLength={MAX_ASSET_TEXT_LENGTH}
        suggestions={names.accounts}
        hint={hasBars ? '番号は入れません。' : '証券会社の名前です。口座の番号は入れません。'}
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
          <Radios
            {...field('wrapper')}
            legend="口座の区分"
            value={value.wrapper}
            options={[
              ...WRAPPERS.map((wrapper) => [wrapper, WRAPPER_NAMES[wrapper]] as const),
              ...(value.wrapper === '' || isKnownWrapper(value.wrapper)
                ? []
                : [[value.wrapper, value.wrapper] as const]),
              ['', '決めない'],
            ]}
            onChange={(wrapper) => {
              onChange({ wrapper });
            }}
          />
          <div className="field-pair">
            {quantity}
            {cost}
          </div>
        </>
      )}
      {boughtOn}
    </>
  );
}
