import {
  type CalendarDate,
  type Deadline,
  type DeadlineAction,
  kindOf,
  noticeDaysOf,
  oneLine,
  parseCalendarDate,
} from '@torisetsu/domain/library';
import { useState } from 'react';
import {
  blankDeadline,
  deadlineInput,
  type DeadlineInput,
  deadlineMistake,
  monthsOf,
  toDeadline,
} from '../application/entry-input.ts';
import { isDeleted, type ProductEntry, type WriteProblem } from '../application/state.ts';
import { Confirm } from './confirm.tsx';
import {
  DateField,
  EntryScreen,
  Radios,
  SelectField,
  TextField,
  useEntryForm,
  useStart,
} from './fields.tsx';
import type { ScreenProps } from './library-screens.tsx';
import { monthsText, problemTextFor } from './messages.ts';
import { productPath } from './navigation.ts';
import { NoticeChoice } from './notice.tsx';
import { NotFound, useShown } from './parts.tsx';
import { Missing } from './product.tsx';

const MISTAKES = {
  name: '何の期限かを入れてください。',
  dueOn: '日付を入れてください。',
  months: '次までの長さを選んでください。',
};
/** 選べる長さ (月) */
const TERMS = [1, 2, 3, 6, 12, 24, 36, 48, 60, 120];

const DATE_LABELS: Record<DeadlineAction, string> = {
  renew: '期限',
  auto: '次の日付',
  end: '終わる日',
};

type Props = Pick<ScreenProps, 'library' | 'state' | 'navigation' | 'writable'> & {
  entry: ProductEntry | null;
  /** null なら足す */
  deadlineId: string | null;
  today: CalendarDate;
};

/** 期限を足すか、直す */
export function DeadlineScreen(props: Props) {
  const { entry, state, navigation, deadlineId } = props;
  // 消した期限の画面は、先に消える。その外側で見ておく
  const shown = useShown();
  const found = entry?.product.deadlines?.find(({ id }) => id === deadlineId);
  const { isMoved, saveBy } = useStart(found);
  const back = () => {
    navigation.goBack(entry ? productPath(entry.id) : '/');
  };
  if (!entry || isDeleted(entry) || entry.locked !== null) {
    return <Missing state={state} entry={entry} navigation={navigation} onBack={back} />;
  }
  if (deadlineId !== null && !found) {
    return <NotFound text="この期限は見つかりません" onBack={back} />;
  }
  return (
    <DeadlineForm
      {...props}
      // ほかで変わっていたら、新しい内容から入れ直してもらう
      key={JSON.stringify(found)}
      entry={entry}
      seen={found ?? null}
      isMoved={isMoved}
      saveBy={saveBy}
      onBack={back}
      onDone={() => {
        if (shown()) back();
      }}
    />
  );
}

function DeadlineForm({
  library,
  writable,
  entry: { id, vaultId, product },
  seen,
  isMoved,
  saveBy,
  today,
  onBack,
  onDone,
}: Props & {
  entry: ProductEntry;
  seen: Deadline | null;
  isMoved: boolean;
  saveBy: ReturnType<typeof useStart>['saveBy'];
  onBack: () => void;
  onDone: () => void;
}) {
  const kind = kindOf(product);
  // 開いている間に日付が変わっても、見せた日と比べる。元の日がずれるため
  const [opened] = useState(today);
  const [newId] = useState(() => seen?.id ?? crypto.randomUUID());
  const [input, setInput] = useState<DeadlineInput>(() =>
    seen ? deadlineInput(seen, opened) : blankDeadline(kind),
  );
  const set = (part: Partial<DeadlineInput>) => {
    setInput((before) => ({ ...before, ...part }));
  };
  const finish = (problem: WriteProblem | null) => {
    if (!problem) onDone();
    return problem;
  };
  const form = useEntryForm({
    mistakes: MISTAKES,
    disabled: !writable,
    problemText: problemTextFor(product),
    check: () => deadlineMistake(input, kind, seen?.name),
    save: () =>
      saveBy(async () => {
        const deadline = toDeadline(newId, input, seen, { product, today: opened });
        if (!deadline) return 'invalid';
        return finish(
          seen
            ? await library.entries.editDeadline(id, seen, deadline)
            : await library.entries.addDeadline(id, deadline),
        );
      }),
  });
  const { field } = form;
  const { action } = input;
  const months = monthsOf(input, kind);
  const terms = [...new Set([...TERMS, ...(months === undefined ? [] : [months])])].sort(
    (a, b) => a - b,
  );
  const days =
    input.notice ??
    noticeDaysOf(product, {
      name: input.name,
      action,
      ...(months !== undefined && { months }),
    });
  return (
    <EntryScreen
      title={seen ? '期限を直す' : '期限を足す'}
      form={form}
      disabled={!writable}
      onBack={onBack}
      after={
        seen && (
          <Confirm
            label="この期限を消す"
            question={`「${oneLine(seen.name)}」を消しますか。更新の記録は残ります。消した期限は、元に戻せません。`}
            answer="消す"
            disabled={!writable}
            action={async () => finish(await library.entries.removeDeadline(id, seen))}
          />
        )
      }
    >
      {isMoved && (
        <p role="alert" className="note">
          ほかの画面か端末で変わっていました。新しい内容に替えました。
        </p>
      )}
      <TextField
        {...field('name')}
        label="何の期限"
        required
        placeholder={kind === 'person' ? '有効期限 など' : '車検、点検、保険の満期 など'}
        hint={kind === 'person' ? '免許やパスポートの番号は入れません。' : undefined}
        value={input.name}
        onChange={(name) => {
          set({ name });
        }}
      />
      <Radios
        legend="期限が来たら"
        value={action}
        options={[
          ['renew', '手続きして更新する'],
          ['auto', '自動で続く'],
          ['end', '終わる'],
        ]}
        onChange={(next) => {
          set({ action: next });
        }}
      />
      <DateField
        {...field('dueOn')}
        label={DATE_LABELS[action]}
        required
        value={input.dueOn}
        onChange={(dueOn) => {
          set({ dueOn });
        }}
      />
      {action !== 'end' && (
        <SelectField
          {...field('months')}
          label="次までの長さ"
          value={String(months ?? '')}
          options={[
            ['', action === 'auto' ? '選んでください' : '決めない'],
            ...terms.map((term) => [String(term), monthsText(term)] as const),
          ]}
          onChange={(value) => {
            set({ months: value === '' ? null : Number(value) });
          }}
        />
      )}
      <p className="aside">
        {action === 'renew'
          ? '済んだら「更新した」を押します。次の日付は、この長さで入れておきます。'
          : action === 'auto'
            ? '日付は、自動で次へ進みます。'
            : '期限が過ぎても、記録は残ります。'}
      </p>
      {parseCalendarDate(input.dueOn) !== undefined && (
        <NoticeChoice
          days={days}
          vaultId={vaultId}
          onChange={(notice) => {
            set({ notice });
          }}
        />
      )}
    </EntryScreen>
  );
}
