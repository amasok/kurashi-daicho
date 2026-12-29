import { type CalendarDate, parseCalendarDate } from '@torisetsu/domain/library';
import { follows, isUsdSen, type UsdRate, usdSenOf } from '@torisetsu/domain/rates';

// 1 日 1 回、ドル円を取って残す (docs/assets.md の「種類の分け直しとドル建て」)。相手の返事は信用しない

export interface RateSource {
  /** その日の参照レートの XML。取れないか、大きすぎれば undefined */
  readonly daily: () => Promise<string | undefined>;
}

export interface RateStore {
  readonly latest: () => Promise<UsdRate | undefined>;
  /** 同じ日のものがあれば、前のまま */
  readonly add: (rate: UsdRate) => Promise<void>;
  /** 全部。日付の順 */
  readonly list: () => Promise<readonly UsdRate[]>;
}

/** 決まった形だけを読む。XML として解釈しないので、参照や宣言は何も起こさない */
const DAY = /<Cube time=(['"])(\d{4}-\d{2}-\d{2})\1>([^]*?)<\/Cube>/g;
const RATE = /<Cube currency=(['"])(USD|JPY)\1 rate=(['"])(\d{1,4}(?:\.\d{1,6})?)\3\/>/g;

/** @returns 形が違うか、日付か値が範囲の外なら undefined。日か通貨が 2 つあっても、どちらかを選ばない */
export function readDailyRate(xml: string): UsdRate | undefined {
  const [day, ...otherDays] = xml.matchAll(DAY);
  const on = parseCalendarDate(day?.[2] ?? '');
  if (!on || otherDays.length > 0) return undefined;
  const rates = [...(day?.[3] ?? '').matchAll(RATE)];
  const [usd, jpy] = ['USD', 'JPY'].map((name) => rates.filter((rate) => rate[2] === name));
  if (usd?.length !== 1 || jpy?.length !== 1) return undefined;
  const sen = usdSenOf({ usd: Number(usd[0]?.[4]), jpy: Number(jpy[0]?.[4]) });
  return sen === undefined ? undefined : { on, sen };
}

/**
 * 取って残す。使えない返事なら何も書かず、次の日にまた試す
 * @returns `unchanged` は、休みの日で、前と同じ日のもの
 */
export async function takeDailyRate(
  source: RateSource,
  store: RateStore,
  now: number,
): Promise<'taken' | 'unchanged' | 'refused'> {
  const xml = await source.daily();
  const rate = xml === undefined ? undefined : readDailyRate(xml);
  const today = new Date(now).toISOString().slice(0, 10) as CalendarDate;
  if (!rate || rate.on > today) return 'refused';
  const latest = await store.latest();
  if (rate.on === latest?.on) return 'unchanged';
  if (latest ? !follows(latest, rate) : !isUsdSen(rate.sen)) return 'refused';
  await store.add(rate);
  return 'taken';
}
