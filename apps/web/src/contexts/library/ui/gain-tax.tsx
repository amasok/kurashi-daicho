import { type CalendarDate, isSameHolder } from '@torisetsu/domain/library';
import { type ReactNode, useMemo } from 'react';
import type { AssetRow } from '../application/assets.ts';
import { gainTaxIn, type TaxedGain } from '../application/gain-tax.ts';
import type { Holder } from '../application/ports.ts';
import { Amount, useAmountsHidden } from './amount.tsx';
import { holderName } from './filters.tsx';
import { gapOf } from '../application/missing.ts';
import { type Fixing, lotItems, MissingList } from './missing-list.tsx';
import type { Navigation } from './navigation.ts';

const TITLE = 'いま売ったときの税金（目安）';

/** 種類ごとの、税の決まりの違い */
const OTHER_NOTES: Partial<Record<string, string>> = {
  gold: '金は、年 50 万円までの特別控除があり、持っていた年数が 5 年を超えると、税のかかる額が半分になります。',
  crypto: '暗号資産は、税の決まりがこれから変わる予定です。',
};

/**
 * いま全部売ったときの、利益と税の目安。税額を出すのは 20.315% のものだけで、ほかは差だけを分けて出す。
 * 金額を隠している間は、得か損かで変わる文も出さない。合計の黄色い帯に続けて置き、ふだんは畳んでおく
 */
export function GainTax({
  rows,
  options,
  today,
  Link,
  ...fixing
}: Fixing & {
  rows: readonly AssetRow[];
  /** `holderChoice` の `options`。人の名前の書き方を、「だれの分」とそろえる */
  options: readonly Holder[];
  today: CalendarDate;
  Link: Navigation['Link'];
}) {
  const hidden = useAmountsHidden();
  const found = useMemo(() => gainTaxIn(rows), [rows]);
  if (!found) return null;
  const { taxed, nisa, ideco, others, unknown, excluded, isEstimated } = found;
  return (
    <section className="tax-band" aria-label={TITLE}>
      <details className="more-fields">
        <summary>
          <h2>{TITLE}</h2>
        </summary>
        <div className="stack-groups">
          {taxed && <Taxed {...{ taxed, options }} {...fixing} Link={Link} />}
          {(nisa !== undefined || ideco !== undefined || unknown !== undefined) && (
            <ul className="asset-groups">
              {nisa !== undefined && (
                <Gain name="NISA" value={nisa}>
                  税金はかかりません。
                  {!hidden && nisa < 0 && 'この損は、ほかの利益から引けません。'}
                </Gain>
              )}
              {ideco !== undefined && (
                <Gain name="iDeCo" value={ideco}>
                  売っただけでは税金はかからず、受け取るときに、別の決まりで計算します。
                </Gain>
              )}
              {unknown !== undefined && (
                <Gain name="そのほか" value={unknown}>
                  種類か口座の区分が分からないので、税金を計算していません。
                </Gain>
              )}
            </ul>
          )}
          {others.length > 0 && (
            <>
              <h3>金融所得でないもの</h3>
              <ul className="asset-groups">
                {others.map(({ name, type, gain }) => (
                  <Gain key={type} name={name} value={gain}>
                    {OTHER_NOTES[type]}
                  </Gain>
                ))}
              </ul>
              <p className="aside">
                給与など、ほかの所得と合わせて計算し、人によって違うので、税額は出していません。
              </p>
            </>
          )}
          <div className="stack-tight">
            <MissingList
              title="税金の計算に入れていない持ち分"
              items={lotItems(fixing, excluded, (item) => gapOf(item, today))}
              Link={Link}
            >
              取得額か評価額の分からない持ち分が {excluded.length} つあり、入れていません。
            </MissingList>
            <p className="aside">
              どれも、取得額との差で計算した目安です。
              {isEstimated && '買った日のレートが分からないものは、いまのレートで計算しています。'}
              {taxed &&
                'その年に売った分の損得、配当との差し引き、繰り越した損、手数料は入れていません。'}
            </p>
          </div>
        </div>
      </details>
    </section>
  );
}

function Taxed({
  taxed,
  options,
  Link,
  ...fixing
}: Fixing & {
  taxed: TaxedGain;
  options: readonly Holder[];
  Link: Navigation['Link'];
}) {
  const { gain, tax, net, people, isOffset, unwrapped } = taxed;
  // 内訳があることからも、損の出ている持ち分があると分かる
  const isSplit = !useAmountsHidden() && isOffset;
  return (
    <>
      <dl className="figures">
        <div className="figure-wide">
          <dt>利益（NISA などを除く）</dt>
          <dd>
            <strong>
              <Amount value={gain} isSigned />
            </strong>
          </dd>
        </div>
        <div>
          <dt>税金（20.315%）</dt>
          <dd>
            <strong>
              <Amount value={tax} />
            </strong>
          </dd>
        </div>
        <div>
          <dt>税引き後の利益</dt>
          <dd>
            <strong>
              <Amount value={net} isSigned />
            </strong>
          </dd>
        </div>
      </dl>
      <MissingList title="区分のない持ち分" items={lotItems(fixing, unwrapped)} Link={Link}>
        口座の区分を入れていない持ち分が {unwrapped.length} つあり、特定口座と同じに計算しています。
      </MissingList>
      {isSplit && (
        <>
          <p className="aside">
            税金は人ごとに計算します。ほかの人の損は、利益から引いていません。
          </p>
          <details className="more-fields">
            <summary>人ごとの内訳を見る</summary>
            <ul className="asset-groups">
              {people.map((person) => (
                <Gain
                  key={person.holder ?? ''}
                  name={holderName(
                    options.find((option) => isSameHolder(option ?? undefined, person.holder)) ??
                      person.holder ??
                      null,
                  )}
                  value={person.gain}
                >
                  税金 <Amount value={person.tax} />
                </Gain>
              ))}
            </ul>
          </details>
        </>
      )}
    </>
  );
}

/** 名前と、取得額との差 */
function Gain({ name, value, children }: { name: string; value: number; children?: ReactNode }) {
  return (
    <li>
      <div className="breakdown-row">
        <strong>{name}</strong>{' '}
        <span className="whole">
          <strong>
            <Amount value={value} isSigned />
          </strong>
        </span>
      </div>
      {children !== undefined && <p className="aside">{children}</p>}
    </li>
  );
}
