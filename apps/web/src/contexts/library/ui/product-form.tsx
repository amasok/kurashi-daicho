import { type CalendarDate, parseCalendarDate, warrantyExpiry } from '@torisetsu/domain/library';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type { SaveResult } from '../application/editor.ts';
import {
  blankWarranty,
  differences,
  firstMistake,
  type ProductInput,
  toInput,
  toWarranty,
  type WarrantyInput,
} from '../application/product-input.ts';
import { isDeleted, type ProductEntry } from '../application/state.ts';
import type { ScreenProps } from './library-screens.tsx';
import { dateText, ITEM_NAMES, itemText, monthsText, WARRANTY_NAMES } from './messages.ts';
import { productPath } from './navigation.ts';
import { BackBar, Heading, ProblemText, useAction, useShown } from './parts.tsx';
import { Icon, ProductPicture } from './pictures.tsx';
import { Missing } from './product.tsx';

type Change = Extract<SaveResult, { status: 'changed' }>;

/** 選べる長さ (月)。ほかの長さは、終わりの日で入れてもらう */
const TERMS = [6, 12, 24, 36, 60, 120];
const FIRST_DAY = '1900-01-01';
const LAST_DAY = '2999-12-31';

const MISTAKES = {
  name: '製品の名前を入れてください。',
  purchasedOn: '購入日を確かめてください。',
  startsOn: '保証の始まりの日を確かめてください。',
  endsOn: '保証の終わりの日を入れてください。',
} as const;
type Mistake = keyof typeof MISTAKES;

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
  navigation,
  writable,
  id,
}: Pick<ScreenProps, 'library' | 'navigation' | 'writable'> & { id: string | undefined }) {
  const [editor] = useState(() => library.edit(id));
  const [input, setInput] = useState(() => toInput(editor.start));
  const [change, setChange] = useState<Change | null>(null);
  /** 直してもらう欄の名前 */
  const [mistake, setMistake] = useState<string | null>(null);
  const [busy, problem, run] = useAction();
  const shown = useShown();
  const form = useRef<HTMLFormElement>(null);
  const problemId = useId();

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
    setMistake(found);
    if (found !== null) {
      focusField(form.current, found);
      return;
    }
    run(async () => {
      const result = await editor.save(input);
      if (result.status === 'failed') return result.problem;
      if (result.status === 'saved') {
        if (!shown()) return null;
        // 直したときは、開く前に見ていた製品の画面に戻る
        if (result.id === id) navigation.goBack(productPath(id));
        else navigation.goTo(productPath(result.id), { replace: true });
        return null;
      }
      setChange(result);
      return null;
    });
  };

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
          {change && (
            <ChangeNotice
              change={change}
              input={input}
              onUse={(latest) => {
                setInput(latest);
              }}
            />
          )}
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
          <div className="stack push-down">
            <div id={problemId} role="alert">
              {mistake !== null && (
                <p className="problem">{MISTAKES[mistake.split(' ')[0] as Mistake]}</p>
              )}
            </div>
            <ProblemText problem={problem} />
            <button type="submit" className="button button-main" aria-disabled={busy || !writable}>
              保存する
            </button>
            <p role="status" className="aside centered">
              {busy ? '保存しています' : !writable && '保存は、つながっているときにできます。'}
            </p>
          </div>
        </form>
      </main>
    </>
  );
}

/** ほかの端末で変わっていた。入力は残し、新しい内容を見て決めてもらう */
function ChangeNotice({
  change: { latest },
  input,
  onUse,
}: {
  change: Change;
  input: ProductInput;
  onUse: (latest: ProductInput) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [latest]);
  const items = latest ? differences(input, latest) : [];
  return (
    <section className="note stack">
      <h2 ref={heading} tabIndex={-1}>
        {latest === null
          ? 'ほかの端末で、完全に消されていました'
          : latest.deletedAt === undefined
            ? 'ほかの端末で変わっていました'
            : 'ほかの端末で消されていました'}
      </h2>
      {latest === null ? (
        <p>まだ保存していません。もう一度「保存する」を押すと、新しい製品として登録します。</p>
      ) : (
        <>
          {items.length > 0 && (
            <>
              <p>新しい内容のうち、いまの入力と違う所です。</p>
              <dl className="changes">
                {items.map((item) => (
                  <div key={item}>
                    <dt>{ITEM_NAMES[item]}</dt>
                    <dd>{itemText(latest, item)}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          <p>
            まだ保存していません。もう一度「保存する」を押すと、
            {latest.deletedAt !== undefined && '製品を戻して、'}
            いまの入力で保存します。
          </p>
          {items.length > 0 && (
            <button
              type="button"
              className="button"
              onClick={() => {
                onUse(toInput(latest));
                // 押したボタンは消える
                heading.current?.focus();
              }}
            >
              新しい内容に入れ替える
            </button>
          )}
        </>
      )}
    </section>
  );
}

interface FieldProps {
  label: string;
  name: string;
  value: string;
  invalid: boolean;
  problemId: string;
  onChange: (value: string) => void;
}

function TextField({ required = false, ...props }: FieldProps & { required?: boolean }) {
  return <Field {...props} type="text" maxLength={100} required={required} />;
}

function DateField(props: FieldProps) {
  return <Field {...props} type="date" min={FIRST_DAY} max={LAST_DAY} />;
}

function Field({
  label,
  invalid,
  problemId,
  onChange,
  ...input
}: FieldProps &
  Pick<React.ComponentProps<'input'>, 'type' | 'maxLength' | 'required' | 'min' | 'max'>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        id={id}
        // 前に入れた製品の名前を、ブラウザに覚えさせない
        autoComplete="off"
        aria-invalid={invalid}
        aria-describedby={invalid ? problemId : undefined}
        onChange={({ target }) => {
          onChange(target.value);
        }}
      />
    </div>
  );
}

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

const fieldsOf = (form: HTMLFormElement | null): HTMLInputElement[] =>
  Array.from(form?.elements ?? []).filter((element) => element instanceof HTMLInputElement);
