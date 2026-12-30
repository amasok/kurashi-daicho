import { type CalendarDate, parseCalendarDate } from '@torisetsu/domain/library';
import { isUsdSen } from '@torisetsu/domain/rates';
import * as z from 'zod';

const dateSchema = z
  .string()
  .refine((text): text is CalendarDate => parseCalendarDate(text) !== undefined);

/**
 * サーバーが取ったドル円を、いつも全部返す。どの日が要るかを受け取らないのは、買った日をサーバーに知らせないため
 */
export const ratesResponseSchema = z.object({
  /** 日付と、1 ドルが何銭か。日付の順 */
  usd: z.array(z.tuple([dateSchema, z.number().refine(isUsdSen)])),
});
export type RatesResponse = z.infer<typeof ratesResponseSchema>;
