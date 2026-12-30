import {
  type Benefit,
  type BenefitKind,
  benefitWorth,
  careId,
  isBenefitKind,
  isMonth,
  MAX_ASSET_TEXT_LENGTH,
  MAX_BENEFIT_NOTE_LENGTH,
  MAX_BENEFIT_STEPS,
  takesBenefits,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  type BenefitFields,
  benefitFields,
  NO_STEP,
  previewBenefit,
  readBenefit,
  type StepFields,
  toBenefitInput,
} from '../application/benefit-input.ts';
import { holdingText } from '../application/asset-input.ts';
import type { WriteProblem } from '../application/state.ts';
import { useAmountsHidden, useCountText } from './amount.tsx';
import { AssetScreen, type FormOf, type ScreenOf } from './asset-form.tsx';
import { Moved } from './editing.tsx';
import { BenefitYen } from './benefits.tsx';
import { Confirm } from './confirm.tsx';
import {
  AmountField,
  CountField,
  EntryScreen,
  NoteField,
  Radios,
  TextField,
  useEntryForm,
} from './fields.tsx';
import { calledName, problemTextFor } from './messages.ts';

/** 株主優待を足すか、直す */
export function BenefitScreen({ benefitId, ...props }: ScreenOf & { benefitId: string | null }) {
  const product = props.entry?.product;
  const found =
    benefitId === null ? undefined : product?.benefits?.find(({ id }) => id === benefitId);
  const missing =
    product && !takesBenefits(product)
      ? '株主優待は、株に入れられます'
      : benefitId !== null && !found
        ? 'この優待は見つかりません'
        : found && !isBenefitKind(found.kind)
          ? 'この優待は、新しい版のアプリで入れたものです。アプリを新しくすると直せます'
          : null;
  return (
    <AssetScreen {...props} found={found} missing={missing}>
      {({ key, ...form }) => <BenefitForm key={key} {...form} />}
    </AssetScreen>
  );
}

const MONTHS = Array.from({ length: 12 }, (_, index) => index + 1);
const VALUES: Record<BenefitKind, { label: string; hint?: string; mistake: string }> = {
  amount: {
    label: '1 回あたり何円分（円）',
    hint: '品物は、自分で決めた額を入れます。まだなら空のままにできます。',
    mistake: '1 回の額は、「1000」のように 1 以上の数字で入れるか、空にしてください。',
  },
  percent: {
    label: '何 % 引き（%）',
    mistake: '割引は、「10」のように 100 までの % の数字で入れるか、空にしてください。',
  },
  yearly: {
    label: '1 年で合計いくら引き（円）',
    mistake: '1 年の割引は、「3000」のように 1 以上の数字で入れるか、空にしてください。',
  },
};
const YEN = '「50000」のように 1 以上の数字で入れるか、空にしてください。';

function BenefitForm({
  library,
  writable,
  entry,
  seen,
  isMoved,
  saveBy,
  onBack,
  onDone,
}: FormOf<Benefit | undefined>) {
  const { id, product } = entry;
  const [benefitId] = useState(() => seen?.id ?? careId(crypto.randomUUID()));
  const [input, setInput] = useState(() => benefitFields(seen));
  const { kind, months, steps } = input;
  const isDiscount = kind !== 'amount';
  const set = (part: Partial<BenefitFields>) => {
    setInput((all) => ({ ...all, ...part }));
  };
  const setStep = (index: number, part: Partial<StepFields>) => {
    set({ steps: steps.map((step, at) => (at === index ? { ...step, ...part } : step)) });
  };
  const read = () => toBenefitInput(benefitId, input, seen);
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: {
      name: `優待の名前を、${String(MAX_ASSET_TEXT_LENGTH)} 文字までで入れてください。`,
      note: `メモは、${String(MAX_BENEFIT_NOTE_LENGTH)} 文字までで入れてください。`,
      spend: `1 年で使う額は、${YEN}`,
      cap: `1 年の割引の上限は、${YEN}`,
      ...Object.fromEntries(
        steps.flatMap((_, index) => [
          [
            `${String(index)} quantity`,
            '必要な株数を、「100」のように数字で入れてください。同じ株数は、1 つだけです。',
          ],
          [`${String(index)} value`, VALUES[kind].mistake],
        ]),
      ),
    },
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => {
      const benefit = read();
      return typeof benefit === 'string' ? benefit : null;
    },
    save: () =>
      saveBy(async () => {
        const benefit = read();
        if (typeof benefit === 'string') return 'invalid';
        return finish(
          seen
            ? await library.entries.editBenefit(id, seen, benefit)
            : await library.entries.addBenefit(id, benefit),
        );
      }),
  });
  return (
    <EntryScreen
      title={seen ? '株主優待' : '優待を足す'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <Confirm
            label="この優待を消す"
            question="この株主優待の記録を消しますか。元に戻せません。"
            answer="消す"
            disabled={!writable}
            action={() => saveBy(async () => finish(await library.entries.removeBenefit(id, seen)))}
          />
        )
      }
    >
      {isMoved && <Moved />}
      <p className="aside">{calledName(product)}</p>
      <TextField
        {...form.field('name')}
        label="優待の名前"
        placeholder="例：買い物券"
        required
        maxLength={Math.max(MAX_ASSET_TEXT_LENGTH, seen?.name.length ?? 0)}
        value={input.name}
        onChange={(name) => {
          set({ name });
        }}
      />
      <Radios
        legend="どんな優待？"
        value={isDiscount ? 'discount' : 'amount'}
        options={[
          ['amount', '金額（券・ポイント・品物）'],
          ['discount', '割引'],
        ]}
        onChange={(way) => {
          set({ kind: way === 'amount' ? 'amount' : 'percent' });
        }}
      />
      {isDiscount && (
        <Radios
          legend="割引の決まり方"
          value={kind}
          options={[
            ['percent', '何 % 引き'],
            ['yearly', '1 年で合計いくら引き'],
          ]}
          onChange={(chosen) => {
            set({ kind: chosen });
          }}
        />
      )}
      <fieldset className="chips chips-months">
        <legend>権利が決まる月</legend>
        {MONTHS.map((month) => (
          <label key={month}>
            <input
              type="checkbox"
              name={form.field('months').name}
              checked={months.includes(month)}
              onChange={({ target }) => {
                set({
                  months: target.checked
                    ? [...months.filter(isMonth), month].sort((a, b) => a - b)
                    : months.filter((each) => isMonth(each) && each !== month),
                });
              }}
            />
            {month}月
          </label>
        ))}
      </fieldset>
      {!isDiscount && (
        <p className="aside">1 年分は、1 回の額 × 選んだ月の数です。月がなければ計算しません。</p>
      )}
      {steps.map((step, index) => (
        <fieldset key={index} className="warranty">
          <legend>{steps.length > 1 ? `段階 ${String(index + 1)}` : 'もらえる株数と中身'}</legend>
          <CountField
            {...form.field(`${String(index)} quantity`)}
            label="何株以上で（1 人あたり）"
            inputMode="decimal"
            required
            value={step.quantity}
            onChange={(quantity) => {
              setStep(index, { quantity });
            }}
          />
          <ValueField
            // 種類を選び直したら、別の欄として見せる
            key={kind}
            {...form.field(`${String(index)} value`)}
            kind={kind}
            value={step[kind]}
            onChange={(value) => {
              setStep(index, { [kind]: value });
            }}
          />
          {steps.length > 1 && (
            <button
              type="button"
              className="button button-small"
              aria-label={`段階 ${String(index + 1)} をなくす`}
              onClick={() => {
                set({ steps: steps.filter((_, at) => at !== index) });
              }}
            >
              この段階をなくす
            </button>
          )}
        </fieldset>
      ))}
      {steps.length < MAX_BENEFIT_STEPS && (
        <button
          type="button"
          className="button button-small"
          onClick={() => {
            set({ steps: [...steps, NO_STEP] });
          }}
        >
          株数の段階を足す
        </button>
      )}
      <p className="aside">
        長く持つと増える優待は、いま当てはまる額を入れて、増え方はメモに書きます。
      </p>
      {isDiscount && (
        <AmountField
          {...form.field('spend')}
          label="1 年でいくら使う前提ですか（円）"
          hint={
            kind === 'percent'
              ? '家で合わせた額です。人数分を足さず、1 回だけ計算します。まだなら空のままにできます。'
              : '家で合わせた額です。入れると、これより多くは引かれない計算にします。'
          }
          value={input.spend}
          onChange={(spend) => {
            set({ spend });
          }}
        />
      )}
      {kind === 'percent' && (
        <AmountField
          {...form.field('cap')}
          label="1 年の割引の上限（円、なくてもよい）"
          value={input.cap}
          onChange={(cap) => {
            set({ cap });
          }}
        />
      )}
      <Preview {...{ product, input: readBenefit(benefitId, input, seen) }} />
      <div>
        <label className="check-row">
          <input
            type="checkbox"
            checked={input.unused}
            onChange={() => {
              set({ unused: !input.unused });
            }}
          />
          使わないので、利回りに入れない
        </label>
      </div>
      <NoteField
        {...form.field('note')}
        label="メモ（なくてもよい）"
        maxLength={MAX_BENEFIT_NOTE_LENGTH}
        value={input.note}
        onChange={(note) => {
          set({ note });
        }}
      />
    </EntryScreen>
  );
}

/** 段階の値。% からは額が分からないので、隠さない */
function ValueField({
  kind,
  ...props
}: Omit<React.ComponentProps<typeof AmountField>, 'label' | 'hint' | 'inputMode'> & {
  kind: BenefitKind;
}) {
  const { label, hint } = VALUES[kind];
  return kind === 'percent' ? (
    <TextField {...props} {...{ label, hint }} inputMode="decimal" />
  ) : (
    <AmountField {...props} {...{ label, hint }} />
  );
}

/** 打っている途中の、1 年分。読めない欄があれば出さない */
function Preview({
  product,
  input,
}: {
  product: FormOf<undefined>['entry']['product'];
  input: ReturnType<typeof readBenefit>;
}) {
  const countText = useCountText();
  const hidden = useAmountsHidden();
  if (typeof input === 'string') return null;
  const now = previewBenefit(product, input);
  if (!now) return null;
  const worths = input.steps.flatMap(({ quantity }) => {
    const yen = benefitWorth(now.benefit, quantity);
    return typeof yen === 'number' ? [{ quantity, yen }] : [];
  });
  return (
    <div className="note" role="status" aria-label="計算した額">
      {worths.length === 0 && <p>まだ円に直せません。このまま保存できて、利回りには入れません。</p>}
      {worths.map(({ quantity, yen }) => (
        <p key={quantity}>
          {countText(holdingText(product.asset, { quantity }))}以上で、1 年に{' '}
          <BenefitYen yen={yen} />
          {input.kind === 'amount' && '（1 人）'}
        </p>
      ))}
      {/* 株数を打ち替えて、出るかどうかを見ると、持っている数が分かる */}
      {now.state === 'counted' && !hidden && (
        <p>
          いまの持ち分では、1 年に <BenefitYen yen={now.yen ?? 0} />
        </p>
      )}
    </div>
  );
}
