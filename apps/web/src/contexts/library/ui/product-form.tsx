import {
  type CalendarDate,
  MAX_NOTE_LENGTH,
  MAX_TEXT_LENGTH,
  parseCalendarDate,
  readLinkUrl,
  warrantyExpiry,
} from '@torisetsu/domain/library';
import { type ReactNode, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Chosen } from '../application/editor.ts';
import {
  blankWarranty,
  firstMistake,
  type ProductInput,
  toInput,
  toWarranty,
  type WarrantyInput,
} from '../application/product-input.ts';
import {
  isDeleted,
  type Overlap,
  type ProductEntry,
  type WriteProblem,
} from '../application/state.ts';
import type { ScreenProps } from './library-screens.tsx';
import {
  dateText,
  FIRST_DAY,
  ITEM_NAMES,
  LAST_DAY,
  monthsText,
  problemTextFor,
  URL_PROBLEMS,
  WARRANTY_NAMES,
} from './messages.ts';
import { productPath } from './navigation.ts';
import { OverlapPicker } from './overlap.tsx';
import { BackBar, Heading, ProblemText, useAction, useShown } from './parts.tsx';
import { Icon, ProductPicture } from './pictures.tsx';
import { Missing } from './product.tsx';

/** 選べる長さ (月)。ほかの長さは、終わりの日で入れてもらう */
const TERMS = [6, 12, 24, 36, 60, 120];

const MISTAKES = {
  name: '製品の名前を入れてください。',
  purchasedOn: '購入日を確かめてください。',
  startsOn: '保証の始まりの日を確かめてください。',
  endsOn: '保証の終わりの日を入れてください。',
  price: '購入価格は、「12800」のように数字だけで入れてください。',
  siteUrl: URL_PROBLEMS.broken,
  note: `メモは ${MAX_NOTE_LENGTH.toLocaleString('ja-JP')} 文字までです。短くしてください。`,
} as const;
type Mistake = keyof typeof MISTAKES;
/** 「くわしく入れる」の中の欄 */
const DETAILS: readonly string[] = ['nickname', 'price', 'siteUrl', 'note'];

/** 製品の登録と編集 */
export function ProductForm({
  isNew = false,
  ...props
}: ScreenProps & { entry: ProductEntry | null; isNew?: boolean }) {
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
  return <Form {...props} id={entry?.id} />;
}

function Form({
  library,
  state,
  navigation,
  writable,
  id,
}: Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  id: string | undefined;
}) {
  const [editor] = useState(() => library.edit(id));
  const [input, setInput] = useState(() => toInput(editor.start));
  /** もう入っているものは、隠さずに見せる */
  const [detailed, setDetailed] = useState(
    () => [input.nickname, input.price, input.siteUrl, input.note].join('') !== '',
  );
  /** 入力している間に変わっていた所。残すほうを選んでもらう */
  const [overlap, setOverlap] = useState<Overlap | null>(null);
  const [gone, setGone] = useState(false);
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
    invalid: mistake === name,
    problemId,
  });
  const purchasedOn = parseCalendarDate(input.purchasedOn);
  const [first, ...rest] = input.warranties;

  const submit = () => {
    if (!writable || busy) return;
    const found = findMistake(form.current, input);
    // 隠れている欄にはフォーカスを移せないので、先に出す
    flushSync(() => {
      setMistake(found);
      if (found !== null && DETAILS.includes(found)) setDetailed(true);
    });
    if (found !== null) {
      focusField(form.current, found);
      return;
    }
    run(() => save());
  };
  const save = async (chosen?: Chosen): Promise<WriteProblem | null> => {
    const result = await editor.save(input, chosen);
    if (result.status === 'failed') return result.problem;
    setOverlap(result.status === 'overlapped' ? result.overlap : null);
    setGone(result.status === 'gone');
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
        title={<Heading>製品の入力</Heading>}
        onBack={() => {
          navigation.goBack(id === undefined ? '/' : productPath(id));
        }}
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
                直している間に、完全に消されていました。まだ保存していません。もう一度「保存する」を押すと、新しい製品として登録します。
              </p>
            )}
          </div>
          <div className="name-field">
            <ProductPicture name={input.name} width={76} />
            <TextField
              {...field('name')}
              label={ITEM_NAMES.name}
              required
              value={input.name}
              onChange={(name) => {
                set({ name });
              }}
            />
          </div>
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
          <div className="field-pair">
            <DateField
              {...field('purchasedOn')}
              label={ITEM_NAMES.purchasedOn}
              value={input.purchasedOn}
              onChange={(date) => {
                set({ purchasedOn: date });
              }}
            />
            {first && <TermField label="保証の長さ" warranty={first} onChange={setWarranty} />}
          </div>
          {first && (
            <WarrantyDates
              warranty={first}
              purchasedOn={purchasedOn}
              field={field}
              onChange={setWarranty}
            />
          )}
          {rest.map((warranty) => (
            <fieldset key={warranty.id} className="warranty">
              <legend>{WARRANTY_NAMES[warranty.type]}</legend>
              <div className="field-pair">
                <DateField
                  {...field(`startsOn ${warranty.id}`)}
                  label="始まりの日"
                  value={warranty.startsOn}
                  onChange={(startsOn) => {
                    setWarranty({ ...warranty, startsOn });
                  }}
                />
                <TermField label="長さ" warranty={warranty} onChange={setWarranty} />
              </div>
              <p className="aside">
                {warranty.term === 'none'
                  ? '長さを選ぶと、保存されます。'
                  : '始まりの日を入れなければ、購入日から数えます。'}
              </p>
              <WarrantyDates
                warranty={warranty}
                purchasedOn={purchasedOn}
                field={field}
                onChange={setWarranty}
              />
            </fieldset>
          ))}
          <button
            type="button"
            className="button button-text"
            onClick={() => {
              set({ warranties: [...input.warranties, blankWarranty('extended')] });
            }}
          >
            <Icon name="add" size={20} />
            延長保証を足す
          </button>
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
          <div id={detailsId} className="stack" hidden={!detailed}>
            <TextField
              {...field('nickname')}
              label={ITEM_NAMES.nickname}
              hint="「寝室のエアコン」のように、見分けやすい名前です。"
              value={input.nickname}
              onChange={(nickname) => {
                set({ nickname });
              }}
            />
            <Field
              {...field('price')}
              label={ITEM_NAMES.price}
              hint="税込みの円で入れます。"
              type="text"
              inputMode="numeric"
              value={input.price}
              onChange={(price) => {
                set({ price });
              }}
            />
            <Field
              {...field('siteUrl')}
              label={ITEM_NAMES.siteUrl}
              hint="製品のページの URL です。写真を付けるときに、ここから画像を取ってこられます。"
              type="url"
              placeholder="https://"
              value={input.siteUrl}
              onChange={(siteUrl) => {
                set({ siteUrl });
                // 前の URL の間違いを、直した URL に出さない
                if (mistake === 'siteUrl') setMistake(null);
              }}
            />
            <NoteField
              {...field('note')}
              label={ITEM_NAMES.note}
              value={input.note}
              onChange={(note) => {
                set({ note });
              }}
            />
          </div>
          <div className="stack push-down">
            <div id={problemId} role="alert">
              {mistake !== null && (
                <p className="problem">
                  {mistake === 'siteUrl'
                    ? URL_PROBLEMS[readLinkUrl(input.siteUrl).problem ?? 'broken']
                    : MISTAKES[mistake.split(' ')[0] as Mistake]}
                </p>
              )}
            </div>
            <ProblemText problem={problem} text={problemTextFor(input)} />
            <button type="submit" className="button button-main" aria-disabled={busy || !writable}>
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

interface FieldProps {
  label: string;
  name: string;
  value: string;
  invalid: boolean;
  problemId: string;
  /** 欄の下に出す説明 */
  hint?: string;
  onChange: (value: string) => void;
}

function TextField({ required = false, ...props }: FieldProps & { required?: boolean }) {
  return <Field {...props} type="text" maxLength={MAX_TEXT_LENGTH} required={required} />;
}

function DateField(props: FieldProps) {
  return <Field {...props} type="date" min={FIRST_DAY} max={LAST_DAY} />;
}

function Field({
  label,
  invalid,
  problemId,
  hint,
  onChange,
  ...input
}: FieldProps &
  Pick<
    React.ComponentProps<'input'>,
    'type' | 'inputMode' | 'maxLength' | 'placeholder' | 'required' | 'min' | 'max'
  >) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        id={id}
        // 前に入れた製品の名前を、ブラウザに覚えさせない。綴りの確かめで、外にも送らせない
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={describedBy(invalid && problemId, hint && `${id}-hint`)}
        onChange={({ target }) => {
          onChange(target.value);
        }}
      />
      {hint && (
        <p id={`${id}-hint`} className="aside">
          {hint}
        </p>
      )}
    </div>
  );
}

/** 長すぎても途中で切らずに、いまの長さを見せて、本人に短くしてもらう */
function NoteField({ label, name, value, invalid, problemId, onChange }: Omit<FieldProps, 'hint'>) {
  const id = useId();
  const { length } = value.trim();
  return (
    <div className="field note-field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        name={name}
        rows={5}
        autoComplete="off"
        spellCheck={false}
        value={value}
        aria-invalid={invalid}
        aria-describedby={describedBy(invalid && problemId, `${id}-hint`)}
        onChange={({ target }) => {
          onChange(target.value);
        }}
      />
      <p id={`${id}-hint`} className={length > MAX_NOTE_LENGTH ? 'problem' : 'aside'}>
        {length.toLocaleString('ja-JP')} / {MAX_NOTE_LENGTH.toLocaleString('ja-JP')} 文字
      </p>
    </div>
  );
}

const describedBy = (...ids: (string | false | undefined)[]): string | undefined =>
  ids.filter(Boolean).join(' ') || undefined;

function TermField({
  label,
  warranty,
  onChange,
}: {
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
  field: (name: string) => Pick<FieldProps, 'name' | 'invalid' | 'problemId'>;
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
function findMistake(form: HTMLFormElement | null, input: ProductInput): string | null {
  const invalid = fieldsOf(form).find(({ validity }) => !validity.valid);
  if (invalid) return invalid.name;
  const mistake = firstMistake(input);
  return mistake && [mistake.item, mistake.id].filter(Boolean).join(' ');
}

function focusField(form: HTMLFormElement | null, name: string): void {
  fieldsOf(form)
    .find((field) => field.name === name)
    ?.focus();
}

const fieldsOf = (form: HTMLFormElement | null) =>
  Array.from(form?.elements ?? []).filter(
    (element) => element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement,
  );
