/** 数を数える、時間の区切り */
export interface CountingPeriod {
  /** 区切りの名前。同じ区切りの間は変わらない */
  readonly name: string;
  /** 区切りが終わる日時 */
  readonly endsAt: number;
}

const TEN_MINUTES = 600_000;

/** 1 日と 1 か月は UTC で区切る。送信サービスが数を戻す時刻にそろえるため */
export function countingPeriods(
  now: number,
): Record<'tenMinutes' | 'day' | 'month', CountingPeriod> {
  const date = new Date(now);
  const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
  const iso = date.toISOString();
  const tenMinutes = Math.floor(now / TEN_MINUTES);
  return {
    tenMinutes: { name: `10m:${String(tenMinutes)}`, endsAt: (tenMinutes + 1) * TEN_MINUTES },
    day: { name: `day:${iso.slice(0, 10)}`, endsAt: Date.UTC(year, month, day + 1) },
    month: { name: `month:${iso.slice(0, 7)}`, endsAt: Date.UTC(year, month + 1) },
  };
}
