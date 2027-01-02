import {
  accepts,
  type CalendarDate,
  canBeTargetOf,
  canChangeType,
  isBond,
  isMmf,
  keepsBalance,
  isDollar,
  type Kind,
  KINDS,
  type LinkingKind,
  MAX_NOTE_LENGTH,
  MAX_ORDER_NUMBER_LENGTH,
  MAX_SHOP_LENGTH,
  MAX_SHORT_NOTE_LENGTH,
  MAX_WARRANTIES,
  MAX_WARRANTY_TERMS_LENGTH,
  MAX_WARRANTY_TEXT_LENGTH,
  parseCalendarDate,
  type Product,
  readLinkUrl,
  type Warranty,
  warrantyExpiry,
} from '@torisetsu/domain/library';
import { type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  assetNamesIn,
  currencyIn,
  enteredAsset,
  isRetailBond,
  type LotFields,
  withShownRate,
} from '../application/asset-input.ts';
import type { Chosen } from '../application/editor.ts';
import {
  blankWarranty,
  type CancellationInput,
  FIRST_DEADLINES,
  type FirstEntries,
  firstMistake,
  isDescribed,
  newInput,
  type ProductInput,
  toInput,
  toWarranty,
  type WarrantyInput,
} from '../application/product-input.ts';
import {
  firstSchedule,
  isPast,
  isToNobody,
  isUnknown,
  keepsTiming,
} from '../application/schedule-input.ts';
import {
  defaultVault,
  isDeleted,
  isDisposed,
  type Overlap,
  placesIn,
  type ProductEntry,
  type VaultChoice,
  writableVaults,
  type WriteProblem,
} from '../application/state.ts';
import { toTarget } from '../application/targets.ts';
import { ASSET_MISTAKES, AssetFieldset, LotFieldset, lotMistakes } from './asset-fields.tsx';
import {
  AmountField,
  DateField,
  Field,
  type FieldState,
  focusField,
  invalidField,
  NoteField,
  Radios,
  TextField,
} from './fields.tsx';
import { KindChoice } from './kind-choice.tsx';
import {
  amountMistake,
  CurrencyField,
  EnteredYen,
  PaymentAmountField,
} from './payment-currency.tsx';
import { ScheduleFields } from './reminder-form.tsx';
import { useReminders } from './reminders.tsx';
import type { ScreenProps } from './library-screens.tsx';
import {
  dateText,
  ITEM_NAMES,
  itemName,
  monthsText,
  nounOf,
  problemTextFor,
  URL_PROBLEMS,
  vaultChoiceText,
  vaultName,
  viewersText,
  WARRANTY_NAMES,
} from './messages.ts';
import { NoticeNote } from './notice.tsx';
import { productPath } from './navigation.ts';
import { useUsdRates } from './rates.tsx';
import { OverlapPicker } from './overlap.tsx';
import { BackBar, Heading, ProblemText, useAction, useShown } from './parts.tsx';
import { Icon, ProductPicture } from './pictures.tsx';
import { Missing } from './missing.tsx';
import { BalanceInputs, balanceMistakes } from './balance-form.tsx';
import type { BalanceFields } from '../application/balance-input.ts';
import { MmfFieldset } from './mmf-form.tsx';
import { BOUGHT_MISTAKES, QuantityFields } from './purchase-form.tsx';
import { STOCK_MISTAKES } from './stock-form.tsx';
import { TargetField } from './target-field.tsx';
import { WARRANTY_TERMS } from './warranty-terms.tsx';

/** 選べる長さ (月)。ほかの長さは、終わりの日で入れてもらう */
const TERMS = [6, 12, 24, 36, 60, 120];

const MISTAKES = {
  vault: '入れる保管庫を選んでください。',
  name: '名前を入れてください。',
  amount: '金額は、「980」のように数字だけで入れてください。',
  dueOn: '日付を確かめてください。',
  boughtOn: BOUGHT_MISTAKES.on,
  stock: STOCK_MISTAKES.quantity,
  stockUnit: STOCK_MISTAKES.unit,
  quantity: BOUGHT_MISTAKES.quantity,
  unit: BOUGHT_MISTAKES.unit,
  purchasedOn: '購入日を確かめてください。',
  startsOn: '保証の始まりの日を確かめてください。',
  endsOn: '保証の終わりの日を入れてください。',
  term: '保証の長さを選んでください。',
  price: '購入価格は、「12800」のように数字だけで入れてください。',
  siteUrl: URL_PROBLEMS.broken,
  leaveUrl: URL_PROBLEMS.broken,
  date: '日を入れてください。',
  past: '過ぎた日時です。これからの日時を選んでください。',
  weekdays: '曜日を 1 つは選んでください。',
  time: '時刻を選んでください。',
  ...ASSET_MISTAKES,
  to: '知らせる人を 1 人は選んでください。',
  note: `メモは ${MAX_NOTE_LENGTH.toLocaleString('ja-JP')} 文字までです。短くしてください。`,
} as const;
type Mistake = keyof typeof MISTAKES;
/** 登録のときに、種類ごとの期限を聞くときの名前 */
const FIRST_LABELS: Partial<Record<Kind, string>> = {
  car: '次の車検',
  home: '次の点検の日',
  contract: '次の更新日',
  person: '有効期限',
};
const NAME_EXAMPLES: Record<Kind, string> = {
  product: '掃除機',
  car: 'うちの車',
  home: '給湯器',
  contract: '音楽配信',
  person: '運転免許',
  supply: '食器用洗剤',
  asset: 'ほしぞら自動車',
  todo: '植木に水をやる',
};

/** 製品の登録と編集 */
export function ProductForm({
  isNew = false,
  kind = null,
  onKind,
  ...props
}: ScreenProps & {
  entry: ProductEntry | null;
  today: CalendarDate;
  isNew?: boolean;
  /** 登録する種類。まだ選んでいなければ null */
  kind?: Kind | null;
  onKind?: (kind: Kind | null) => void;
  onAdded?: (kind: Kind, id: string) => void;
}) {
  // 直している間に、ほかの端末で消されても、入力は残す
  const [ready, setReady] = useState(isNew);
  const { entry, state, navigation } = props;
  if (!ready && entry && !isDeleted(entry) && entry.locked === null) setReady(true);
  if (!ready) {
    return (
      <Missing
        state={state}
        entry={entry}
        navigation={navigation}
        onBack={() => {
          navigation.goBack('/');
        }}
      />
    );
  }
  if (!isNew) {
    return (
      <Form
        {...props}
        id={entry?.id}
        onBack={() => {
          navigation.goBack(entry ? productPath(entry.id) : '/');
        }}
      />
    );
  }
  return kind === null ? (
    <KindChoice
      onBack={() => {
        navigation.goBack('/');
      }}
      onChoose={(chosen) => {
        onKind?.(chosen);
      }}
    />
  ) : (
    <Form
      {...props}
      id={undefined}
      kind={kind}
      onBack={() => {
        onKind?.(null);
      }}
    />
  );
}

/** 開いている記録を対象にして、契約か消耗品を登録する */
export function NewLinkedForm({
  target,
  ...props
}: ScreenProps & {
  target: ProductEntry | null;
  kind: LinkingKind;
  today: CalendarDate;
  onAdded?: ((kind: Kind, id: string) => void) | undefined;
}) {
  const { state, navigation, kind } = props;
  // 入れている間に、対象がほかで手放されたり消されたりしても、入力は残す
  const [chosen, setChosen] = useState<ProductEntry | null>(null);
  const isUsable =
    target !== null &&
    !isDeleted(target) &&
    !isDisposed(target) &&
    canBeTargetOf(kind, target.product);
  if (!chosen && isUsable) setChosen(target);
  const back = () => {
    navigation.goBack(target ? productPath(target.id) : '/');
  };
  if (!chosen) {
    return (
      <Missing
        state={state}
        entry={target && isDeleted(target) ? target : null}
        navigation={navigation}
        onBack={back}
      />
    );
  }
  return <Form {...props} id={undefined} target={chosen} onBack={back} />;
}

function Form({
  library,
  state,
  navigation,
  writable,
  id,
  kind: newKind = 'product',
  target,
  today,
  onBack,
  onAdded,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  /** なければ、新しく登録する */
  id: string | undefined;
  /** 新しく登録する種類 */
  kind?: Kind;
  /** 新しく登録するものの、はじめから付けておく対象 */
  target?: ProductEntry;
  today: CalendarDate;
  onBack: () => void;
  /** 新しく登録した */
  onAdded?: ((kind: Kind, id: string) => void) | undefined;
}) {
  const [editor] = useState(() => library.edit(id));
  const isNew = editor.start === null;
  const { accountId } = useReminders();
  const [input, setInput] = useState(() =>
    isNew
      ? {
          ...newInput(newKind, today),
          ...(newKind === 'todo' && { schedule: firstSchedule(accountId, Date.now()) }),
          ...(target && { targets: [toTarget(target)] }),
        }
      : toInput(editor.start),
  );
  const { kind } = input;
  const { rates } = useUsdRates(isDollar(input.asset) && accepts(kind, 'asset'));
  const takes = (item: Parameters<typeof accepts>[1]) => accepts(kind, item);
  /** 登録は、名前だけで済む。直すときは、すべて見せる */
  const isTodo = kind === 'todo';
  /** 現金・預金と MMF。登録では、名前・持ち主・残高と、MMF のことだけを聞く */
  const holdsBalance = takes('asset') && keepsBalance(input.asset);
  const [detailed, setDetailed] = useState(!isNew || isTodo);
  /** 種類を替える前に打ったものは、隠れたまま保存しないように、見せておく */
  const hidesDetails = isNew && holdsBalance && !input.nickname.trim() && !input.note.trim();
  /**
   * 入れる保管庫。一度見せたら、保管庫を開き直しても、人が選び直すまで変えない。
   * 見せたものと違う保管庫に入れないため
   */
  const vaults = writableVaults(state.vaults);
  const firstVault = () =>
    target
      ? (vaults.find((each) => each.id === target.vaultId) ?? null)
      : defaultVault(vaults, state.lastVault);
  const [vault, setVault] = useState(firstVault);
  if (vault === null) {
    const first = firstVault();
    if (first) setVault(first);
  }
  /** 入力している間に変わっていた所。残すほうを選んでもらう */
  const [overlap, setOverlap] = useState<Overlap | null>(null);
  const [gone, setGone] = useState(false);
  /** 直しているものの保管庫。ほかの端末で消されても、入力の途中では変えない */
  const [vaultId] = useState(() => state.entries.find((entry) => entry.id === id)?.vaultId);
  /** 直してもらう欄の名前 */
  const [mistake, setMistake] = useState<string | null>(null);
  const [busy, problem, run] = useAction();
  const shown = useShown();
  const form = useRef<HTMLFormElement>(null);
  const problemId = useId();
  const detailsId = useId();

  const set = (part: Partial<ProductInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const setFirst = (part: Partial<FirstEntries>) => {
    setInput((before) => ({ ...before, first: before.first && { ...before.first, ...part } }));
  };
  const setWarranty = (changed: WarrantyInput) => {
    setInput((before) => ({
      ...before,
      warranties: before.warranties.map((warranty) =>
        warranty.id === changed.id ? changed : warranty,
      ),
    }));
  };
  const field = (name: string) => ({
    name,
    invalid: mistake === name || (mistake === 'past' && name === 'date'),
    problemId,
  });
  const purchasedOn = parseCalendarDate(input.purchasedOn);
  /**
   * 1 つ目の保証も、名前の欄がある囲みに出すか。ふつうの登録では、購入日の横に長さだけを出す。
   * 入れている間に見た目が変わらないように、押したときだけ変える
   */
  const [framesFirst, setFramesFirst] = useState(() => {
    const [first, ...others] = input.warranties;
    return (
      first !== undefined && (isDescribed(first) || (others.length > 0 && first.term !== 'none'))
    );
  });
  const [firstWarranty, ...otherWarranties] = input.warranties;
  const plainWarranty = framesFirst ? undefined : firstWarranty;
  const framedWarranties = framesFirst ? input.warranties : otherWarranties;
  const nameWarranty = (id: string) => {
    focusField(form.current, `warrantyName ${id}`);
  };
  /** 1 つ目をまだ入れていなければ、それを使う。2 つ目からは、前の保証の種類と始まりの日を引き継ぐ */
  const addWarranty = () => {
    const last = input.warranties.at(-1);
    if (plainWarranty?.term === 'none' && input.warranties.length === 1) {
      flushSync(() => {
        setFramesFirst(true);
      });
      nameWarranty(plainWarranty.id);
      return;
    }
    const added = {
      ...blankWarranty(last?.type ?? 'maker'),
      startsOn: last?.startsOn ?? '',
    };
    flushSync(() => {
      if (plainWarranty && plainWarranty.term !== 'none') setFramesFirst(true);
      set({ warranties: [...input.warranties, added] });
    });
    nameWarranty(added.id);
  };
  /** まだ保存していない保証をやめる。最後の 1 つなら、長さだけの欄に戻す */
  const dropWarranty = (id: string) => {
    const left = input.warranties.filter((warranty) => warranty.id !== id);
    flushSync(() => {
      if (left.length === 0) setFramesFirst(false);
      set({ warranties: left.length === 0 ? [blankWarranty('maker')] : left });
    });
    addButton.current?.focus();
  };
  const addButton = useRef<HTMLButtonElement>(null);
  /** 契約だけは、金額と更新日も畳まない */
  const isContract = kind === 'contract';
  const choosesSchedule = isTodo && !isUnknown(editor.start?.schedule);
  /** 入れる保管庫か、入っている保管庫 */
  const home = isNew ? vault : (state.vaults.find((each) => each.id === vaultId) ?? null);

  const names = assetNamesIn(state.entries, isNew ? vault?.id : vaultId, input.asset);

  /** 持ち分のレートは、欄に出ているものを保存する */
  const shownInput = (): ProductInput => {
    const { first } = input;
    return first
      ? { ...input, first: { ...first, lot: withShownRate(first.lot, undefined, rates) } }
      : input;
  };

  const submit = () => {
    if (!writable || busy) return;
    const found =
      findMistake(form.current, shownInput(), editor.start) ??
      // 済んだものの、ほかの所だけを直すことはできる
      (choosesSchedule &&
      !keepsTiming(input.schedule, editor.start?.schedule) &&
      isPast(input.schedule)
        ? 'past'
        : null) ??
      (choosesSchedule && isToNobody(input.schedule, home?.people ?? []) ? 'to' : null) ??
      (isNew && vault === null && vaults.length > 0 ? 'vault' : null);
    // 隠れている欄にはフォーカスを移せないので、先に出す
    flushSync(() => {
      setMistake(found);
      if (
        found !== null &&
        !['name', 'vault', ...(isContract ? ['amount', 'dueOn'] : [])].includes(found) &&
        // 資産の、銘柄のことと持ち分は、畳まない
        !(found in ASSET_MISTAKES || found.startsWith('lot ') || found.startsWith('balance '))
      ) {
        setDetailed(true);
      }
    });
    if (found !== null) {
      focusField(form.current, found === 'past' ? 'date' : found);
      return;
    }
    run(() => save());
  };
  const save = async (chosen?: Chosen): Promise<WriteProblem | null> => {
    const result = await editor.save(shownInput(), chosen, isNew ? vault?.id : undefined);
    if (result.status === 'failed') return result.problem;
    setOverlap(result.status === 'overlapped' ? result.overlap : null);
    setGone(result.status === 'gone');
    if (result.status === 'saved' && isNew) onAdded?.(kind, result.id);
    if (result.status !== 'saved' || !shown()) return null;
    // 直したときは、開く前に見ていた製品の画面に戻る
    if (result.id === id) navigation.goBack(productPath(id));
    else navigation.goTo(productPath(result.id), { replace: true });
    return null;
  };

  if (overlap) {
    return (
      <OverlapPicker
        key={overlap.seen}
        overlap={overlap}
        onBack={() => {
          setOverlap(null);
        }}
        onChoose={save}
      />
    );
  }

  return (
    <>
      <BackBar
        title={<Heading>{isNew ? `${KINDS[kind].name}を登録` : '編集'}</Heading>}
        onBack={onBack}
      />
      <main className="column screen">
        <form
          ref={form}
          className="stack grow product-form"
          noValidate
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div role="alert">
            {gone && (
              <p className="note">
                直している間に、完全に消されていました。まだ保存していません。もう一度「保存する」を押すと、新しい
                {nounOf(input)}として登録します。
              </p>
            )}
          </div>
          <div className="name-field">
            <ProductPicture name={input.name} kind={kind} asset={input.asset} width={76} />
            <TextField
              {...field('name')}
              label={holdsBalance ? '口座の名前' : itemName('name', kind)}
              required
              placeholder={
                isNew
                  ? `例：${!holdsBalance ? NAME_EXAMPLES[kind] : isMmf(input.asset) ? '米ドルの MMF' : '生活費'}`
                  : undefined
              }
              value={input.name}
              onChange={(name) => {
                set({ name });
              }}
            />
          </div>
          {kind === 'person' && <p className="note">番号や書類の画像は入れません。</p>}
          {holdsBalance && (
            <p className="note">
              自分で付けた名前を入れます。口座番号や支店名は、どこにも入れないでください。
            </p>
          )}
          {isNew && !isTodo && (
            <p className="aside">
              {takes('asset') && isBond(input.asset)
                ? '債券は、名前と、利率と、満期の日だけで保存できます。残りは、いつでも足せます。'
                : '名前だけで保存できます。残りは、いつでも足せます。'}
            </p>
          )}
          {isNew && (
            <VaultField
              field={field('vault')}
              vaults={vaults}
              chosen={vault}
              onChoose={(chosen) => {
                setVault(chosen);
                // 対象は、同じ保管庫のものだけ
                if (chosen.id !== vault?.id) set({ targets: [] });
                // 前の保管庫の人を、相手に残さない
                const { schedule } = input;
                if (isTodo && schedule.to !== 'all' && chosen.id !== vault?.id) {
                  set({ schedule: { ...schedule, to: [accountId] } });
                }
                if (input.first && chosen.id !== vault?.id) {
                  const { first } = input;
                  set({
                    asset: { ...input.asset, holder: '' },
                    first: { ...first, lot: { ...first.lot, holder: '' } },
                  });
                }
              }}
            />
          )}
          {(kind === 'contract' || kind === 'supply') && home && (
            <TargetField
              key={home.id}
              {...{ state, kind }}
              vaultId={home.id}
              value={input.targets}
              onChange={(targets) => {
                set({ targets });
              }}
            />
          )}
          {isTodo && !choosesSchedule && (
            <p className="note">
              いつ・だれに知らせるかは、新しい版のアプリで決めてあります。ここでは変えられません。
            </p>
          )}
          {choosesSchedule && (
            <ScheduleFields
              key={vault?.id}
              value={input.schedule}
              field={field}
              vault={home}
              onChange={(part) => {
                setInput((before) => ({ ...before, schedule: { ...before.schedule, ...part } }));
              }}
            />
          )}
          {isContract && input.first && (
            <>
              <CurrencyField
                value={input.first.currency}
                onChange={(currency) => {
                  setFirst({ currency });
                }}
              />
              <div className="field-pair">
                <PaymentAmountField
                  {...field('amount')}
                  currency={input.first.currency}
                  value={input.first.amount}
                  onChange={(amount) => {
                    setFirst({ amount });
                  }}
                />
                <FirstDate {...{ kind, field }} first={input.first} onChange={setFirst} />
              </div>
              <EnteredYen
                amount={input.first.amount}
                currency={input.first.currency}
                today={today}
              />
              <Radios
                legend="払う間隔"
                value={input.first.every === 1 ? 'month' : 'year'}
                options={[
                  ['month', '毎月'],
                  ['year', '毎年'],
                ]}
                onChange={(every) => {
                  setFirst({ every: every === 'month' ? 1 : 12 });
                }}
              />
            </>
          )}
          {takes('asset') && (
            <AssetFieldset
              value={input.asset}
              field={field}
              names={names}
              vaultId={isNew ? vault?.id : vaultId}
              allows={(type) => editor.shown === null || canChangeType(editor.shown, type)}
              before={editor.shown}
              onChange={(part) => {
                setInput((before) => ({ ...before, asset: { ...before.asset, ...part } }));
              }}
            />
          )}
          {holdsBalance && input.first && (
            <BalanceInputs
              value={input.first.balance}
              field={(name) => field(`balance ${name}`)}
              currency={currencyIn(input.asset)}
              today={today}
              latest={today}
              onChange={(part) => {
                setInput(({ first, ...before }) => ({
                  ...before,
                  first: first && { ...first, balance: { ...first.balance, ...part } },
                }));
              }}
            />
          )}
          {holdsBalance && isMmf(input.asset) && (
            <MmfFieldset
              value={input.asset}
              field={field}
              before={editor.shown}
              today={today}
              onChange={(part) => {
                setInput((before) => ({ ...before, asset: { ...before.asset, ...part } }));
              }}
            />
          )}
          {takes('asset') && !holdsBalance && input.first && (
            <fieldset className="warranty">
              <legend>はじめの持ち分</legend>
              <LotFieldset
                asset={enteredAsset(input.asset)}
                value={input.first.lot}
                field={(name) => field(`lot ${name}`)}
                names={names}
                today={today}
                isAtPar={isRetailBond(input.asset)}
                onChange={(part) => {
                  setInput(({ first, ...before }) => ({
                    ...before,
                    first: first && { ...first, lot: { ...first.lot, ...part } },
                  }));
                }}
              />
              <p className="aside">
                何も入れなければ、持ち分は作りません。ほかの人や口座の分は、保存した後に足せます。
              </p>
            </fieldset>
          )}
          {isNew && !isTodo && !holdsBalance && (
            <button
              type="button"
              className="button button-text"
              aria-expanded={detailed}
              aria-controls={detailsId}
              onClick={() => {
                setDetailed(!detailed);
              }}
            >
              くわしく入れる
            </button>
          )}
          <div id={detailsId} className="stack" hidden={!detailed || hidesDetails}>
            {input.first && !isContract && (
              <FirstDate {...{ kind, field }} first={input.first} onChange={setFirst} />
            )}
            {isContract && input.first && (
              <>
                <Radios
                  legend="更新の前に知らせますか"
                  value={input.first.notifies ? 'yes' : 'no'}
                  options={[
                    ['no', '知らせない'],
                    ['yes', '30 日前と 7 日前'],
                  ]}
                  onChange={(notifies) => {
                    setFirst({ notifies: notifies === 'yes' });
                  }}
                />
                <NoticeNote vaultId={vault?.id} />
              </>
            )}
            {takes('maker') && (
              <div className="field-pair">
                <TextField
                  {...field('maker')}
                  label={ITEM_NAMES.maker}
                  value={input.maker}
                  onChange={(maker) => {
                    set({ maker });
                  }}
                />
                <TextField
                  {...field('model')}
                  label={ITEM_NAMES.model}
                  value={input.model}
                  onChange={(model) => {
                    set({ model });
                  }}
                />
              </div>
            )}
            {takes('purchasedOn') && (
              <div className="field-pair">
                <DateField
                  {...field('purchasedOn')}
                  label={ITEM_NAMES.purchasedOn}
                  value={input.purchasedOn}
                  onChange={(date) => {
                    set({ purchasedOn: date });
                  }}
                />
                {plainWarranty && (
                  <TermField
                    {...field(`term ${plainWarranty.id}`)}
                    label="保証の長さ"
                    warranty={plainWarranty}
                    onChange={setWarranty}
                  />
                )}
              </div>
            )}
            {plainWarranty && (
              <WarrantyDates
                warranty={plainWarranty}
                purchasedOn={purchasedOn}
                field={field}
                onChange={setWarranty}
              />
            )}
            {framedWarranties.map((warranty, index) => (
              <WarrantyFieldset
                key={warranty.id}
                legend={`保証 ${String(index + 1)}`}
                warranty={warranty}
                saved={editor.start?.warranties.find(({ id }) => id === warranty.id)}
                purchasedOn={purchasedOn}
                field={field}
                onChange={setWarranty}
                onDrop={() => {
                  dropWarranty(warranty.id);
                }}
              />
            ))}
            {plainWarranty && plainWarranty.term !== 'none' && (
              <button
                type="button"
                className="button button-text"
                onClick={() => {
                  flushSync(() => {
                    setFramesFirst(true);
                  });
                  nameWarranty(plainWarranty.id);
                }}
              >
                保証の名前や連絡先を入れる
              </button>
            )}
            {takes('warranties') &&
              (input.warranties.length < MAX_WARRANTIES ? (
                <button
                  ref={addButton}
                  type="button"
                  className="button button-text"
                  onClick={addWarranty}
                >
                  <Icon name="add" size={20} />
                  保証を足す
                </button>
              ) : (
                <p className="aside">保証は {MAX_WARRANTIES} 個までです。</p>
              ))}
            {takes('purchases') && (
              <QuantityFields
                field={field}
                label="標準の量"
                hint="1 回に買う量です。買った量を省くと、この量で記録します。"
                value={input.standard}
                onChange={(standard) => {
                  set({ standard });
                }}
              />
            )}
            {takes('purchases') && input.first && (
              <fieldset className="warranty">
                <legend>はじめの買った記録</legend>
                <div className="field-pair">
                  <DateField
                    {...field('boughtOn')}
                    label="買った日"
                    max={today}
                    value={input.first.boughtOn}
                    onChange={(boughtOn) => {
                      setFirst({ boughtOn });
                    }}
                  />
                  <AmountField
                    {...field('amount')}
                    label="払った額"
                    value={input.first.amount}
                    onChange={(amount) => {
                      setFirst({ amount });
                    }}
                  />
                </div>
                <p className="aside">
                  払った額を税込みの円で入れるか、買った日を直すと、1
                  回目の記録になります。どちらもそのままなら、記録しません。
                </p>
              </fieldset>
            )}
            {takes('purchases') && input.first && (
              <QuantityFields
                field={(name) => field(name === 'quantity' ? 'stock' : 'stockUnit')}
                label="いま家にある量"
                unitLabel={
                  <>
                    <span className="visually-hidden">いま家にある量の</span>単位
                  </>
                }
                hint="数えて入れると、目安に使います。今日買った分も入れてください。単位が空なら、標準の量の単位にします。"
                value={input.first.stock}
                onChange={(stock) => {
                  setFirst({ stock });
                }}
              />
            )}
            {takes('cancellation') && (
              <CancellationFields
                value={input.cancellation}
                field={field}
                onChange={(cancellation) => {
                  set({ cancellation });
                  if (mistake === 'leaveUrl') setMistake(null);
                }}
              />
            )}
            {!isTodo && (
              <TextField
                {...field('nickname')}
                label={ITEM_NAMES.nickname}
                hint={
                  kind === 'product'
                    ? '「寝室のエアコン」のように、見分けやすい名前です。'
                    : '入れると、名前の代わりに出します。'
                }
                value={input.nickname}
                onChange={(nickname) => {
                  set({ nickname });
                }}
              />
            )}
            {takes('place') && (
              <TextField
                {...field('place')}
                label={ITEM_NAMES.place}
                placeholder="例：キッチン、2 階の寝室"
                suggestions={placesIn(state.entries, isNew ? vault?.id : vaultId)}
                value={input.place}
                onChange={(place) => {
                  set({ place });
                }}
              />
            )}
            {takes('price') && (
              <AmountField
                {...field('price')}
                label={ITEM_NAMES.price}
                hint="税込みの円で入れます。"
                value={input.price}
                onChange={(price) => {
                  set({ price });
                }}
              />
            )}
            {takes('shop') && (
              <TextField
                {...field('shop')}
                label={ITEM_NAMES.shop}
                maxLength={MAX_SHOP_LENGTH}
                value={input.shop}
                onChange={(shop) => {
                  set({ shop });
                }}
              />
            )}
            {takes('orderNumber') && (
              <TextField
                {...field('orderNumber')}
                label={ITEM_NAMES.orderNumber}
                hint="ログインの番号やカードの番号は入れないでください。"
                maxLength={MAX_ORDER_NUMBER_LENGTH}
                value={input.orderNumber}
                onChange={(orderNumber) => {
                  set({ orderNumber });
                }}
              />
            )}
            {takes('siteUrl') && (
              <Field
                {...field('siteUrl')}
                label={ITEM_NAMES.siteUrl}
                hint={`${isContract ? 'サービス' : kind === 'car' ? '車種' : '製品'}のページの URL です。写真を付けるときに、ここから画像を取ってこられます。`}
                type="url"
                placeholder="https://"
                value={input.siteUrl}
                onChange={(siteUrl) => {
                  set({ siteUrl });
                  // 前の URL の間違いを、直した URL に出さない
                  if (mistake === 'siteUrl') setMistake(null);
                }}
              />
            )}
            {takes('note') && (
              <NoteField
                {...field('note')}
                label={ITEM_NAMES.note}
                value={input.note}
                onChange={(note) => {
                  set({ note });
                }}
              />
            )}
          </div>
          <div className="stack push-down">
            <div id={problemId} role="alert">
              {mistake !== null && (
                <p className="problem">
                  {mistake === 'siteUrl' || mistake === 'leaveUrl'
                    ? URL_PROBLEMS[
                        readLinkUrl(mistake === 'siteUrl' ? input.siteUrl : input.cancellation.url)
                          .problem ?? 'broken'
                      ]
                    : mistake.startsWith('balance ')
                      ? balanceMistakes(currencyIn(input.asset))[
                          mistake.slice('balance '.length) as keyof BalanceFields
                        ]
                      : mistake.startsWith('lot ')
                        ? lotMistakes(enteredAsset(input.asset))[
                            mistake.slice('lot '.length) as keyof LotFields
                          ]
                        : mistake === 'amount' && input.first?.currency === 'usd'
                          ? amountMistake('usd', '')
                          : MISTAKES[mistake.split(' ')[0] as Mistake]}
                </p>
              )}
            </div>
            <ProblemText problem={problem} text={problemTextFor({ ...editor.start, ...input })} />
            <button
              type="submit"
              className="button button-main"
              aria-busy={busy}
              aria-disabled={busy || !writable}
            >
              保存する
            </button>
            <p role="status" className="aside centered">
              {busy
                ? '保存しています'
                : !writable
                  ? '保存は、つながっているときにできます。'
                  : !state.kept &&
                    state.status === 'open' &&
                    'この端末には残しません。送り終わる前に画面を閉じると、消えます。'}
            </p>
          </div>
        </form>
      </main>
    </>
  );
}

/** 入れる保管庫。自分だけの 1 つしかなければ、選ばせずに、だれが見られるかだけを書く */
function VaultField({
  field,
  vaults,
  chosen,
  onChoose,
}: {
  field: FieldState;
  vaults: readonly VaultChoice[];
  /** まだ決まっていなければ null */
  chosen: VaultChoice | null;
  onChoose: (vault: VaultChoice) => void;
}) {
  const here = vaults.find(({ id }) => id === chosen?.id);
  const isHere = here !== undefined;
  // 開き直している間は、決めたものをそのまま書く。保管庫が開くまでは、自分だけの保管庫に入る
  if (vaults.length === 0 || (vaults.length === 1 && isHere)) {
    return (
      <p className="aside">
        入れる保管庫：
        {chosen && !chosen.isPersonal ? vaultChoiceText(chosen) : '自分（あなただけが見られます）'}
      </p>
    );
  }
  return (
    <>
      <Radios
        {...field}
        legend="入れる保管庫"
        value={isHere ? (chosen?.id ?? '') : ''}
        options={vaults.map((vault) => [vault.id, vaultChoiceText(vault)])}
        onChange={(id) => {
          const vault = vaults.find((found) => found.id === id);
          if (vault) onChoose(vault);
        }}
      />
      {here && !here.isPersonal && <p className="aside">{viewersText(here)}</p>}
      {!isHere && chosen && (
        <p role="alert" className="note">
          選んでいた「{vaultName(chosen)}
          」には、いまは入れられません。別の保管庫に入れるときは、選び直してください。
        </p>
      )}
      {!vaults.some(({ isPersonal }) => isPersonal) && (
        <p className="aside">自分だけの保管庫を、いまは開けません。</p>
      )}
    </>
  );
}

function FirstDate({
  kind,
  first,
  field,
  onChange,
}: {
  kind: Kind;
  first: FirstEntries;
  field: (name: string) => FieldState;
  onChange: (part: Partial<FirstEntries>) => void;
}) {
  if (!FIRST_DEADLINES[kind]) return null;
  return (
    <DateField
      {...field('dueOn')}
      label={FIRST_LABELS[kind] ?? '期限'}
      value={first.dueOn}
      onChange={(dueOn) => {
        onChange({ dueOn });
      }}
    />
  );
}

/** 解約のしかた。やめるときに迷わないように残す */
function CancellationFields({
  value,
  field,
  onChange,
}: {
  value: CancellationInput;
  field: (name: string) => FieldState;
  onChange: (value: CancellationInput) => void;
}) {
  const text = (name: 'phone' | 'fee' | 'note') => ({
    ...field(`leave ${name}`),
    value: value[name],
    onChange: (entered: string) => {
      onChange({ ...value, [name]: entered });
    },
  });
  return (
    <fieldset className="warranty">
      <legend>解約のしかた</legend>
      <Radios
        legend="Web で解約"
        value={value.web}
        options={[
          ['', '分からない'],
          ['yes', 'できる'],
          ['no', 'できない'],
        ]}
        onChange={(web) => {
          onChange({ ...value, web });
        }}
      />
      <Field
        {...field('leaveUrl')}
        label="解約のページ"
        type="url"
        placeholder="https://"
        value={value.url}
        onChange={(url) => {
          onChange({ ...value, url });
        }}
      />
      <TextField {...text('phone')} label="電話番号" />
      <TextField
        {...text('fee')}
        label="違約金"
        maxLength={MAX_SHORT_NOTE_LENGTH}
        placeholder="1 年以内は 5,000 円 など"
      />
      <TextField {...text('note')} label="解約のメモ" maxLength={MAX_SHORT_NOTE_LENGTH} />
    </fieldset>
  );
}

/** 名前のある保証か、2 つ目からの保証。メーカーと型番は、入れる人だけが開く */
function WarrantyFieldset({
  legend,
  warranty,
  saved,
  purchasedOn,
  field,
  onChange,
  onDrop,
}: {
  legend: string;
  warranty: WarrantyInput;
  /** 直し始めたときの保証。新しく足したものなら undefined */
  saved: Warranty | undefined;
  purchasedOn: CalendarDate | undefined;
  field: (name: string) => FieldState;
  onChange: (warranty: WarrantyInput) => void;
  onDrop: () => void;
}) {
  const { id } = warranty;
  return (
    <fieldset className="warranty">
      <legend>{legend}</legend>
      <TextField
        {...field(`warrantyName ${id}`)}
        label="保証の名前"
        placeholder="例：パネル"
        maxLength={MAX_WARRANTY_TEXT_LENGTH}
        value={warranty.name}
        onChange={(name) => {
          onChange({ ...warranty, name });
        }}
      />
      <Radios
        legend="保証の種類"
        value={warranty.type}
        options={[
          ['maker', WARRANTY_NAMES.maker],
          ['extended', WARRANTY_NAMES.extended],
        ]}
        onChange={(type) => {
          onChange({ ...warranty, type });
        }}
      />
      <div className="field-pair">
        <DateField
          {...field(`startsOn ${id}`)}
          label="始まりの日"
          value={warranty.startsOn}
          onChange={(startsOn) => {
            onChange({ ...warranty, startsOn });
          }}
        />
        <TermField {...field(`term ${id}`)} label="長さ" warranty={warranty} onChange={onChange} />
      </div>
      <p className="aside">
        {warranty.term !== 'none'
          ? '始まりの日を入れなければ、購入日から数えます。'
          : saved
            ? '長さが「なし」のまま保存すると、この保証は消えます。書類は残ります。'
            : '長さを選ぶと、保存されます。'}
      </p>
      <WarrantyDates {...{ warranty, purchasedOn, field, onChange }} />
      {(['covers', 'contact'] as const).map((name) => (
        <TextField
          key={name}
          {...field(`${name} ${id}`)}
          {...WARRANTY_TERMS[name]}
          maxLength={MAX_WARRANTY_TERMS_LENGTH}
          value={warranty[name]}
          onChange={(text) => {
            onChange({ ...warranty, [name]: text });
          }}
        />
      ))}
      <details
        className="more-fields"
        open={saved?.maker !== undefined || saved?.model !== undefined}
      >
        <summary>この保証のメーカーと型番</summary>
        <div className="field-pair">
          <TextField
            {...field(`warrantyMaker ${id}`)}
            label="保証のメーカー"
            maxLength={MAX_WARRANTY_TEXT_LENGTH}
            value={warranty.maker}
            onChange={(maker) => {
              onChange({ ...warranty, maker });
            }}
          />
          <TextField
            {...field(`warrantyModel ${id}`)}
            label="保証の型番"
            maxLength={MAX_WARRANTY_TEXT_LENGTH}
            value={warranty.model}
            onChange={(model) => {
              onChange({ ...warranty, model });
            }}
          />
        </div>
      </details>
      {!saved && (
        <button type="button" className="button button-text" onClick={onDrop}>
          この保証をやめる
        </button>
      )}
    </fieldset>
  );
}

function TermField({
  label,
  name,
  invalid,
  problemId,
  warranty,
  onChange,
}: FieldState & {
  label: string;
  warranty: WarrantyInput;
  onChange: (warranty: WarrantyInput) => void;
}) {
  const id = useId();
  const { term } = warranty;
  const terms =
    typeof term === 'number' && !TERMS.includes(term)
      ? [...TERMS, term].sort((a, b) => a - b)
      : TERMS;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        name={name}
        aria-invalid={invalid}
        aria-describedby={invalid ? problemId : undefined}
        value={String(term)}
        onChange={({ target: { value } }) => {
          const chosen = value === 'none' || value === 'date' ? value : Number(value);
          onChange({ ...warranty, term: chosen });
        }}
      >
        <option value="none">なし</option>
        {terms.map((months) => (
          <option key={months} value={months}>
            {monthsText(months)}
          </option>
        ))}
        <option value="date">終わりの日を入れる</option>
      </select>
    </div>
  );
}

/** 終わりの日の欄と、計算した期限 */
function WarrantyDates({
  warranty,
  purchasedOn,
  field,
  onChange,
}: {
  warranty: WarrantyInput;
  purchasedOn: CalendarDate | undefined;
  field: (name: string) => FieldState;
  onChange: (warranty: WarrantyInput) => void;
}): ReactNode {
  if (warranty.term === 'none') return null;
  if (warranty.term === 'date') {
    return (
      <DateField
        {...field(`endsOn ${warranty.id}`)}
        label="保証の終わりの日"
        value={warranty.endsOn}
        onChange={(endsOn) => {
          onChange({ ...warranty, endsOn });
        }}
      />
    );
  }
  const entered = toWarranty(warranty);
  const expiresOn = entered && warrantyExpiry(entered, purchasedOn);
  return (
    <p className="text expiry">
      {expiresOn ? (
        <>
          保証は <strong>{dateText(expiresOn)}</strong> まで
        </>
      ) : (
        '購入日を入れると、期限が出ます。'
      )}
    </p>
  );
}

/** 直してもらう欄の名前。途中まで打った日付は、値が空になるので、欄に聞く */
function findMistake(
  form: HTMLFormElement | null,
  input: ProductInput,
  before: Product | null,
): string | null {
  const invalid = invalidField(form);
  if (invalid !== undefined) return invalid;
  const mistake = firstMistake(input, before);
  return mistake && [mistake.item, mistake.id].filter(Boolean).join(' ');
}
