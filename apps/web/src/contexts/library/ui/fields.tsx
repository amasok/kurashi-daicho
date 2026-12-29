import { isEqual, MAX_NOTE_LENGTH, MAX_TEXT_LENGTH } from '@torisetsu/domain/library';
import {
  type ReactNode,
  type SubmitEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import type { WriteProblem } from '../application/state.ts';
import { useAmountsHidden } from './amount.tsx';
import { useGroupedInput } from './grouped-input.ts';
import { FIRST_DAY, HIDDEN_AMOUNT, HIDDEN_COUNT, LAST_DAY } from './messages.ts';
import { BackBar, Heading, ProblemText, useAction } from './parts.tsx';

// 入力の欄と、欄の間違いの見せ方。登録・期限・支払い・記録の画面が、同じものを使う

export interface FieldState {
  readonly name: string;
  readonly invalid: boolean;
  readonly problemId: string;
}

interface FieldProps extends FieldState {
  label: ReactNode;
  value: string;
  /** 欄の下に出す説明 */
  hint?: string | undefined;
  /** ほかの場所に出した説明の ID */
  noteId?: string | undefined;
  onChange: (value: string) => void;
}

export function TextField({
  maxLength = MAX_TEXT_LENGTH,
  ...props
}: FieldProps & {
  required?: boolean;
  maxLength?: number;
  placeholder?: string | undefined;
  inputMode?: 'decimal' | 'numeric';
  /** 選べる候補。ほかの文も入れられる */
  suggestions?: readonly string[];
}) {
  return <Field {...props} type="text" maxLength={maxLength} />;
}

/** 走行距離や量など、大きくなる数。3 桁ごとのカンマは欄の中だけに出し、`onChange` へは渡さない */
export function NumberField({
  value,
  onChange,
  ...props
}: Omit<React.ComponentProps<typeof Field>, 'type' | 'suggestions' | 'onEntered'>) {
  const { onChange: onEntered, ...input } = useGroupedInput(value, onChange);
  return <Field {...props} {...input} type="text" onChange={onChange} onEntered={onEntered} />;
}

export function DateField({
  max = LAST_DAY,
  ...props
}: FieldProps & { required?: boolean; max?: string }) {
  return <Field {...props} type="date" min={FIRST_DAY} max={max} />;
}

/**
 * 税込みの円。全角やカンマも読めるので、`type` は数字にしない。
 * 金額を隠していても、欄に触れたら、直せるように見せる。画面を開き直すと、また隠れる
 */
export function AmountField({
  value,
  hint,
  inputMode = 'numeric',
  hiddenText = HIDDEN_AMOUNT,
  onChange,
  ...props
}: FieldProps & {
  required?: boolean;
  inputMode?: 'decimal' | 'numeric';
  hiddenText?: string;
}) {
  const hidden = useAmountsHidden();
  const [focused, setFocused] = useState(false);
  /** 隠している間に触れた。離れても、直したものを確かめられるように見せておく */
  const [revealed, setRevealed] = useState(false);
  const masked = hidden && !focused && !revealed && value !== '';
  const input = useRef<HTMLInputElement>(null);
  /** 隠した欄を、押して開いているところ */
  const pressing = useRef(false);
  /** 隠した欄に入ったところ。中身が替わると選んだ所が消えるので、打てば置き換わるように、全体を選び直す */
  const unmasking = useRef(false);
  useLayoutEffect(() => {
    if (unmasking.current) input.current?.select();
    unmasking.current = false;
  }, [masked]);
  return (
    <NumberField
      {...props}
      inputMode={inputMode}
      value={masked ? hiddenText : value}
      hint={masked ? `${hint ?? ''}隠しています。欄に触れると見えます。` : hint}
      ref={input}
      onPointerDown={() => {
        pressing.current = masked;
      }}
      onMouseUp={(event) => {
        // Safari は、指やボタンを離したときに、選んだ所を消す
        if (pressing.current) event.preventDefault();
        pressing.current = false;
      }}
      onFocus={() => {
        unmasking.current = masked;
        setFocused(true);
        if (hidden) setRevealed(true);
      }}
      onBlur={() => {
        setFocused(false);
      }}
      onChange={(entered) => {
        // 隠した印に打ち足したものを、金額として受け取らない
        if (!masked) onChange(entered);
      }}
    />
  );
}

/** 株数・口数・重さ。金額と同じに隠す */
export const CountField = (props: Omit<React.ComponentProps<typeof AmountField>, 'hiddenText'>) => (
  <AmountField {...props} hiddenText={HIDDEN_COUNT} />
);

export function Field({
  label,
  invalid,
  problemId,
  hint,
  noteId,
  suggestions = [],
  onChange,
  onEntered,
  ...input
}: FieldProps & {
  suggestions?: readonly string[];
  /** 欄そのものを見て扱うとき。渡せば、`onChange` は呼ばない */
  onEntered?: React.ChangeEventHandler<HTMLInputElement>;
} & Pick<
    React.ComponentProps<'input'>,
    | 'type'
    | 'inputMode'
    | 'maxLength'
    | 'placeholder'
    | 'required'
    | 'min'
    | 'max'
    | 'ref'
    | 'onFocus'
    | 'onBlur'
    | 'onPointerDown'
    | 'onMouseUp'
    | 'onKeyDown'
    | 'onCompositionStart'
    | 'onCompositionEnd'
  >) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        {...input}
        id={id}
        list={suggestions.length > 0 ? `${id}-suggestions` : undefined}
        // 前に入れた製品の名前を、ブラウザに覚えさせない。綴りの確かめで、外にも送らせない
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={describedBy(invalid && problemId, hint && `${id}-hint`, noteId)}
        onChange={
          onEntered ??
          (({ target }) => {
            onChange(target.value);
          })
        }
      />
      {suggestions.length > 0 && (
        <datalist id={`${id}-suggestions`}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      )}
      {hint && (
        <p id={`${id}-hint`} className="aside">
          {hint}
        </p>
      )}
    </div>
  );
}

/** 長すぎても途中で切らずに、いまの長さを見せて、本人に短くしてもらう */
export function NoteField({
  label,
  name,
  value,
  invalid,
  problemId,
  maxLength = MAX_NOTE_LENGTH,
  onChange,
}: Omit<FieldProps, 'hint'> & { maxLength?: number }) {
  const id = useId();
  const { length } = value.trim();
  return (
    <div className="field note-field">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        name={name}
        rows={maxLength < MAX_NOTE_LENGTH ? 3 : 5}
        autoComplete="off"
        spellCheck={false}
        value={value}
        aria-invalid={invalid}
        aria-describedby={describedBy(invalid && problemId, `${id}-hint`)}
        onChange={({ target }) => {
          onChange(target.value);
        }}
      />
      <p id={`${id}-hint`} className={length > maxLength ? 'problem' : 'aside'}>
        {length.toLocaleString('ja-JP')} / {maxLength.toLocaleString('ja-JP')} 文字
      </p>
    </div>
  );
}

export function SelectField({
  label,
  name,
  value,
  invalid = false,
  problemId = '',
  options,
  onChange,
}: Pick<FieldProps, 'label' | 'value' | 'onChange'> &
  Partial<FieldState> & { options: readonly (readonly [value: string, text: string])[] }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        name={name}
        value={value}
        aria-invalid={invalid}
        aria-describedby={describedBy(invalid && problemId)}
        onChange={({ target }) => {
          onChange(target.value);
        }}
      >
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

/** 1 つを選ぶ */
export function Radios<T extends string>({
  legend,
  value,
  options,
  onChange,
  name: given,
  invalid = false,
  problemId = '',
}: Partial<FieldState> & {
  legend: string;
  value: T;
  options: readonly (readonly [value: T, text: string])[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  const name = given ?? id;
  return (
    <fieldset className="chips" aria-describedby={describedBy(invalid && problemId)}>
      <legend>{legend}</legend>
      {options.map(([option, text]) => (
        <label key={option}>
          <input
            type="radio"
            name={name}
            checked={option === value}
            onChange={() => {
              onChange(option);
            }}
          />
          {text}
        </label>
      ))}
    </fieldset>
  );
}

const describedBy = (...ids: (string | false | undefined)[]): string | undefined =>
  ids.filter(Boolean).join(' ') || undefined;

export const focusField = (form: HTMLFormElement | null, name: string): void => {
  const field = fieldsOf(form).find((found) => found.name === name);
  // 畳んである欄にはフォーカスを移せないので、先に開く
  const closed = field?.closest('details');
  if (closed) closed.open = true;
  field?.focus();
};

/** 途中まで打った日付は、値が空になるので、欄に聞く */
export const invalidField = (form: HTMLFormElement | null): string | undefined =>
  fieldsOf(form).find(({ validity }) => !validity.valid)?.name;

const fieldsOf = (form: HTMLFormElement | null) =>
  Array.from(form?.elements ?? []).filter(
    (element) =>
      element instanceof HTMLInputElement ||
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLSelectElement,
  );

/** 入力を確かめてから保存する。間違いがあれば、その欄へ戻す */
export function useEntryForm({
  mistakes,
  check,
  save,
  disabled,
  problemText,
}: {
  /** 欄の名前ごとの、直してもらうときの文 */
  mistakes: Readonly<Record<string, string>>;
  /** @returns 直してもらう欄の名前 */
  check: () => string | null;
  save: () => Promise<WriteProblem | null>;
  disabled: boolean;
  problemText: (problem: WriteProblem) => string;
}) {
  const [mistake, setMistake] = useState<string | null>(null);
  const [busy, problem, run] = useAction();
  const form = useRef<HTMLFormElement>(null);
  const problemId = useId();
  return {
    busy,
    form: {
      ref: form,
      noValidate: true,
      autoComplete: 'off',
      onSubmit: (event: SubmitEvent) => {
        event.preventDefault();
        if (disabled || busy) return;
        const found = invalidField(form.current) ?? check();
        flushSync(() => {
          setMistake(found);
        });
        if (found === null) run(save);
        else focusField(form.current, found);
      },
    } as const,
    field: (name: string): FieldState => ({ name, invalid: mistake === name, problemId }),
    problems: (
      <>
        <div id={problemId} role="alert">
          {mistake !== null && <p className="problem">{mistakes[mistake]}</p>}
        </div>
        <ProblemText problem={problem} text={problemText} />
      </>
    ),
  };
}
export type EntryForm = ReturnType<typeof useEntryForm>;

/** 1 つのものを入れる画面の枠 */
export function EntryScreen({
  title,
  form: { form, busy, problems },
  disabled,
  answer = '保存する',
  onBack,
  children,
  after,
}: {
  title: string;
  form: EntryForm;
  disabled: boolean;
  answer?: string;
  onBack: () => void;
  children: ReactNode;
  /** 保存とは別のこと。消すボタンなど */
  after?: ReactNode;
}) {
  return (
    <>
      <BackBar title={<Heading>{title}</Heading>} onBack={onBack} />
      <main className="column screen">
        <form {...form} className="stack grow product-form">
          {children}
          <div className="stack push-down">
            {problems}
            <button
              type="submit"
              className="button button-main"
              aria-busy={busy}
              aria-disabled={busy || disabled}
            >
              {answer}
            </button>
            <p role="status" className="aside centered">
              {busy && '保存しています'}
            </p>
          </div>
        </form>
        {after}
      </main>
    </>
  );
}

/**
 * 直し始めたときのもの。ほかで変わったら `isMoved` にする。自分の保存で変わったときは、知らせない
 * @param found いまのもの。なくなれば undefined
 */
export function useStart(found: object | undefined) {
  const [start, setStart] = useState(found);
  const [saving, setSaving] = useState(false);
  if (!start && found) setStart(found);
  return {
    isMoved: !saving && found !== undefined && start !== undefined && !isEqual(found, start),
    saveBy: async (save: () => Promise<WriteProblem | null>): Promise<WriteProblem | null> => {
      setSaving(true);
      const problem = await save();
      if (problem) setSaving(false);
      return problem;
    },
  };
}

/** 詳細の中で開く、小さな入力の枠 */
export function EntryPanel({
  label,
  form: { form, busy, problems },
  disabled,
  answer,
  intro,
  onClose,
  children,
}: {
  label: string;
  form: EntryForm;
  disabled: boolean;
  answer: string;
  /** はじめの文。押したボタンは消えるので、開いたらフォーカスをここへ移す */
  intro: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const first = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  return (
    <form {...form} className="entry-panel" aria-label={label}>
      <p ref={first} tabIndex={-1}>
        {intro}
      </p>
      {children}
      {problems}
      <div className="button-pair">
        <button
          type="button"
          className="button"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onClose();
          }}
        >
          やめる
        </button>
        <button
          type="submit"
          className="button button-main"
          aria-busy={busy}
          aria-disabled={busy || disabled}
        >
          {answer}
        </button>
      </div>
      <span role="status" className="visually-hidden">
        {busy && '保存しています'}
      </span>
    </form>
  );
}
