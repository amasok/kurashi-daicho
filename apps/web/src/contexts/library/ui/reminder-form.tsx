import { useState } from 'react';
import { type Repeat, REPEATS, type ScheduleInput } from '../application/schedule-input.ts';
import type { VaultChoice } from '../application/state.ts';
import { DateField, type FieldState, Radios, SelectField } from './fields.tsx';
import { againText, personText, REPEAT_NAMES, WEEKDAYS } from './messages.ts';
import { useReminders } from './reminders.tsx';

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
const MINUTES = ['00', '15', '30', '45'];
const DAYS = Array.from({ length: 31 }, (_, index) => String(index + 1));

type Audience = 'me' | 'all' | 'some';

/** リマインダーの、いつ・だれに・何回・文を出すか */
export function ScheduleFields({
  value,
  field,
  vault,
  onChange,
}: {
  value: ScheduleInput;
  field: (name: string) => FieldState;
  /** 入れる保管庫。まだ決まっていなければ null */
  vault: VaultChoice | null;
  onChange: (part: Partial<ScheduleInput>) => void;
}) {
  const [hour = '', minute = ''] = value.time.split(':');
  return (
    <>
      <Radios
        legend="いつ"
        value={value.repeat}
        options={REPEATS.map((repeat): [Repeat, string] => [repeat, REPEAT_NAMES[repeat]])}
        onChange={(repeat) => {
          onChange({ repeat });
        }}
      />
      {value.repeat === 'once' && (
        <DateField
          {...field('date')}
          label="日"
          value={value.date}
          onChange={(date) => {
            onChange({ date });
          }}
        />
      )}
      {value.repeat === 'weekly' && (
        <fieldset className="chips chips-week">
          <legend>曜日</legend>
          {WEEKDAYS.map((name, day) => (
            <label key={name}>
              <input
                {...nameOf(field('weekdays'))}
                type="checkbox"
                checked={value.weekdays.includes(day)}
                onChange={({ target }) => {
                  onChange({ weekdays: toggled(value.weekdays, day, target.checked) });
                }}
              />
              {name}
            </label>
          ))}
        </fieldset>
      )}
      {value.repeat === 'monthly' && (
        <>
          <SelectField
            label="毎月の日"
            value={String(value.day)}
            options={DAYS.map((day) => [day, `${day} 日`])}
            onChange={(day) => {
              onChange({ day: Number(day) });
            }}
          />
          {value.day > 28 && (
            <p className="aside">その日のない月は、月の終わりの日に知らせます。</p>
          )}
        </>
      )}
      <div className="field-pair">
        <SelectField
          {...field('time')}
          label="時"
          value={hour}
          options={HOURS.map((each) => [each, `${String(Number(each))} 時`])}
          onChange={(each) => {
            onChange({ time: `${each}:${minute}` });
          }}
        />
        <SelectField
          label="分"
          value={minute}
          options={MINUTES.map((each) => [each, `${each} 分`])}
          onChange={(each) => {
            onChange({ time: `${hour}:${each}` });
          }}
        />
      </div>
      <p className="aside">
        何分か遅れて届くことがあります。遅れると困ることには、使わないでください。
      </p>
      <People {...{ value, field, vault, onChange }} />
      <Radios
        legend="「やった」を押すまで、知らせ直す"
        value={String(value.again)}
        options={[0, 1, 2, 3].map((again): [string, string] => [
          String(again),
          again === 0 ? againText(0) : `${String(again)} 回`,
        ])}
        onChange={(again) => {
          onChange({ again: Number(again) });
        }}
      />
      {value.again > 0 && <p className="aside">1 時間おきに知らせます。</p>}
      <Radios
        legend="通知に文を出す"
        value={value.showsText ? 'yes' : 'no'}
        options={[
          ['yes', '出す'],
          ['no', '出さない'],
        ]}
        onChange={(shows) => {
          onChange({ showsText: shows === 'yes' });
        }}
      />
      {value.showsText && <p className="aside">鍵のかかった画面にも出ます。</p>}
    </>
  );
}

/** だれに知らせるか。1 人の保管庫と、まだ人が分からない保管庫では、選ばせない */
function People({ value: { to }, field, vault, onChange }: Parameters<typeof ScheduleFields>[0]) {
  const { accountId } = useReminders();
  const people = vault?.people ?? [];
  const audienceOf = (): Audience =>
    to === 'all' ? 'all' : to.length === 1 && to[0] === accountId ? 'me' : 'some';
  /** 「人を選ぶ」で自分だけを選んでも、選ぶ所を閉じない */
  const [picking, setPicking] = useState(() => audienceOf() === 'some');
  /** 1 人だけになっていても、抜けた人あてのままなら、選び直せるようにする */
  const [isStray] = useState(() => people.length === 1 && audienceOf() !== 'me');
  if (people.length < 2 && !isStray) return null;
  const audience = to !== 'all' && picking ? 'some' : audienceOf();
  const present =
    to === 'all' ? [] : to.filter((id) => people.some((each) => each.accountId === id));
  return (
    <>
      <Radios
        legend="だれに"
        value={audience}
        options={[
          ['me', '自分'],
          ['all', '全員'],
          ['some', '人を選ぶ'],
        ]}
        onChange={(chosen) => {
          setPicking(chosen === 'some');
          onChange({ to: chosen === 'all' ? 'all' : [accountId] });
        }}
      />
      {audience === 'some' && (
        <fieldset className="chips">
          <legend>知らせる人</legend>
          {people.map((person) => (
            <label key={person.accountId}>
              <input
                {...nameOf(field('to'))}
                type="checkbox"
                checked={present.includes(person.accountId)}
                onChange={({ target }) => {
                  onChange({ to: toggled(present, person.accountId, target.checked) });
                }}
              />
              <span>{personText(person, people)}</span>
            </label>
          ))}
        </fieldset>
      )}
    </>
  );
}

const nameOf = ({ name, invalid, problemId }: FieldState) => ({
  name,
  ...(invalid && { 'aria-describedby': problemId }),
});

const toggled = <T,>(chosen: readonly T[], item: T, isChosen: boolean): readonly T[] =>
  isChosen
    ? [...chosen.filter((each) => each !== item), item]
    : chosen.filter((each) => each !== item);
