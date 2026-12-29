import {
  agentText,
  CARE_UNITS,
  checkLink,
  DEADLINE_ACTIONS,
  DOCUMENT_TYPES,
  FUEL_TYPES,
  isSameName,
  isVisible,
  type Kind,
  MAX_CARE_DISTANCE,
  MAX_CARE_EVERY,
  MAX_CARE_NAME_LENGTH,
  MAX_CARE_RECORDS,
  MAX_CARE_TASKS,
  MAX_DEADLINES,
  MAX_FETCH_URL_LENGTH,
  MAX_FILLS,
  MAX_HISTORY,
  MAX_LINKS,
  MAX_LITERS,
  MAX_LOAN_RATE,
  MAX_NOTE_LENGTH,
  MAX_ODOMETER,
  MAX_PAYMENTS,
  MAX_PERIOD_MONTHS,
  MAX_PRICE,
  MAX_PURCHASE_NOTE_LENGTH,
  MAX_PURCHASES,
  MAX_QUANTITY,
  MAX_SHOP_LENGTH,
  MAX_SHORT_NOTE_LENGTH,
  MAX_STOCKS,
  MAX_TEXT_LENGTH,
  MAX_UNIT_LENGTH,
  MAX_URL_LENGTH,
  MAX_VEHICLE_TEXT_LENGTH,
  MAX_WARRANTY_MONTHS,
  MIN_FILLS,
  MIN_QUANTITY,
  oneLine,
  parseCalendarDate,
  percentOfRate,
  rateOfPercent,
  readLinkUrl,
  readFetchUrl,
} from '@torisetsu/domain/library';
import { isSignalTime, MAX_AGAIN, readRound } from '@torisetsu/domain/reminder';
import * as z from 'zod';
import { idWithError } from '../encoding/index.ts';

// MCP (Model Context Protocol) の、受け取るものの形。画面は使わない

/** 新しい版が、要求ごとに `params._meta` に入れるもの */
export const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  clientInfo: 'io.modelcontextprotocol/clientInfo',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  serverInfo: 'io.modelcontextprotocol/serverInfo',
} as const;

const clientInfoSchema = z.looseObject({ name: z.string(), version: z.string() });

/** 要求か通知。通知には `id` がない */
export const rpcMessageSchema = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.int()]).optional(),
  method: z.string(),
  params: z.looseObject({ _meta: z.looseObject({}).optional() }).optional(),
});

export const envelopeSchema = z.looseObject({
  [META.version]: z.string(),
  [META.capabilities]: z.looseObject({}),
  [META.clientInfo]: clientInfoSchema.optional(),
});

export const initializeParamsSchema = z.looseObject({
  protocolVersion: z.string(),
  capabilities: z.looseObject({}),
  clientInfo: clientInfoSchema,
});

export const listToolsParamsSchema = z.looseObject({ cursor: z.string().optional() });

export const callToolParamsSchema = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

// 道具の引数。間違いの文はエージェントに返すので、直し方を書き、渡された値は入れない

const QUERY = 'query は 200 文字までの文字列にしてください';
const DAYS = 'expiresWithinDays は 0 から 36500 までの整数にしてください';
const CURSOR = 'cursor は、前の結果にある文字列をそのまま渡してください';
const ID = 'id は、find_products が返した id を渡してください';

/** いつでも使える種類。「人」は、保管庫で許したときだけ (docs/stage-5.md の「エージェント」) */
const AGENT_KINDS = [
  'product',
  'car',
  'home',
  'contract',
  'supply',
] as const satisfies readonly Kind[];
const KIND = `kind は ${AGENT_KINDS.join('・')} のどれかにしてください`;
const kindSchema = z.enum(AGENT_KINDS, KIND);
/** エージェントに見せる種類の全部 */
export const PEOPLE_KINDS = [...AGENT_KINDS, 'person'] as const satisfies readonly Kind[];
const peopleKindSchema = z.enum(
  PEOPLE_KINDS,
  `kind は ${PEOPLE_KINDS.join('・')} のどれかにしてください`,
);

const VAULT = 'vault は、list_vaults が返した id を渡してください';
/** 共有の保管庫を使えるトークンにだけ、どの道具にも足す引数 */
export const vaultArgumentSchema = idWithError(VAULT)
  .optional()
  .describe('使う保管庫の id。list_vaults が返した id。渡さなければ、自分だけの保管庫');

export const listVaultsArgumentsSchema = z.strictObject({}, '使える引数はありません');

export const findProductsArgumentsSchema = z.strictObject(
  {
    query: z
      .string(QUERY)
      .max(200, QUERY)
      .optional()
      .describe(
        '探す言葉。空白で区切ると、すべてを含むものだけを返す。名前・呼び名・メーカー・型番・設置場所・メモ・公式サイト、種類・期限・支払い・書類・メンテの名前、買った記録とやった記録の店とメモから、全角と半角、大文字と小文字、ひらがなとカタカナ、ハイフンの有無を区別せずに探す',
      ),
    expiresWithinDays: z
      .int(DAYS)
      .min(0, DAYS)
      .max(36_500, DAYS)
      .optional()
      .describe(
        '期限か保証の終わりが、今日からこの日数以内に来るものだけを返す。自動で続くものは、次の日で見る。もう終わったものは入らないが、更新の手続きがまだのもの (renew) は、過ぎていても入る',
      ),
    kind: kindSchema
      .optional()
      .describe(
        'この種類だけを返す。product は製品、car は車、home は家、contract は契約、supply は消耗品',
      ),
    buySoon: z
      .boolean('buySoon は true か false にしてください')
      .optional()
      .describe('true なら、そろそろ買う目安の消耗品 (outlook の status が soon) だけを返す'),
    careSoon: z
      .boolean('careSoon は true か false にしてください')
      .optional()
      .describe(
        'true なら、そろそろやること (オイル交換など) のある車と家だけを返す。buySoon とは分けて呼ぶ',
      ),
    waitingForManual: z
      .boolean('waitingForManual は true か false にしてください')
      .optional()
      .describe('true なら、説明書がまだ付いていないものだけを返す'),
    cursor: z
      .string(CURSOR)
      .max(400, CURSOR)
      .optional()
      .describe('続きを読むとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
  },
  '使える引数は query・expiresWithinDays・kind・buySoon・careSoon・waitingForManual・cursor だけです',
);

/** 「人」を許した保管庫で使う */
export const findPeopleArgumentsSchema = findProductsArgumentsSchema.extend({
  kind: peopleKindSchema
    .optional()
    .describe(
      'この種類だけを返す。product は製品、car は車、home は家、contract は契約、supply は消耗品、person は人',
    ),
});

export const getProductArgumentsSchema = z.strictObject(
  { id: idWithError(ID).describe('製品の ID。find_products が返した id') },
  '使える引数は id だけです',
);

/** エージェントが 1 度に足せる保証の数 */
const MAX_NEW_WARRANTIES = 5;
/** 似ていても別のものだと言える製品の数 */
const MAX_NOT_DUPLICATES = 100;

/** 1 行の文。改行や、文字の向きを変える文字は、空白にする。見えない文字は落とし、それだけのものは断る */
const lineOf = (name: string, length = MAX_TEXT_LENGTH) => {
  const problem = `${name} は 1 文字以上 ${String(length)} 文字までの文字列にしてください`;
  return z
    .string(problem)
    .overwrite((text) => agentText(oneLine(text)).trim())
    .min(1, problem)
    .max(length, problem)
    .refine(isVisible, problem);
};
/** 改行とタブのほかの制御文字と、文字の向きを変える文字は、空白にする。見えない文字は落とす */
const plainNote = (text: string): string =>
  agentText(text.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]|\p{Bidi_Control}/gu, ' ')).trim();
const dateOf = (name: string) => {
  const problem = `${name} は、暦にある日を 2026-03-14 の形で渡してください`;
  return z.string(problem).refine((text) => parseCalendarDate(text) !== undefined, problem);
};
const PRICE = `price は 0 から ${String(MAX_PRICE)} までの整数にしてください`;
const NOTE = `note は 1 文字以上 ${String(MAX_NOTE_LENGTH)} 文字までの文字列にしてください`;
const WARRANTIES = `warranties は ${String(MAX_NEW_WARRANTIES)} 個までの並びにしてください`;
const WARRANTY =
  'warranties の 1 つずつは type・startsOn・months・endsOn だけで書き、months か endsOn の片方だけを渡してください';
const WARRANTY_TYPE = 'warranties の type は maker か extended にしてください';
const MONTHS = `warranties の months は 1 から ${String(MAX_WARRANTY_MONTHS)} までの整数にしてください`;
const LINKS = `links は ${String(MAX_LINKS)} 個までの並びにしてください`;
const LINK = 'links の 1 つずつは type・name・url だけで書き、どれも渡してください';
const LINK_TYPE = `links の type は ${DOCUMENT_TYPES.join('・')} のどれかにしてください`;
const LINK_URL = `links の url は https:// で始まり、ユーザー名やパスワードの入っていない、${String(MAX_URL_LENGTH)} 文字までの URL にしてください`;
const SITE_URL = `siteUrl は https:// で始まり、ユーザー名やパスワードの入っていない、${String(MAX_URL_LENGTH)} 文字までの URL にしてください`;
const MANUAL_URL = `manualUrl は https:// で始まり、だれでも開けるサイトにある PDF の、${MAX_FETCH_URL_LENGTH.toLocaleString('en-US')} 文字までの URL にしてください。IP アドレス・ポート番号・ユーザー名の入ったものは使えません`;
const NOT_DUPLICATES = `notDuplicateOf は、add_product が similar で返した id を ${String(MAX_NOT_DUPLICATES)} 個まで並べてください`;

const priceSchema = z.int(PRICE).min(0, PRICE).max(MAX_PRICE, PRICE);
const noteSchema = z
  .string(NOTE)
  .overwrite(plainNote)
  .min(1, NOTE)
  .max(MAX_NOTE_LENGTH, NOTE)
  .refine(isVisible, NOTE);
const warrantyTypeSchema = z
  .enum(['maker', 'extended'], WARRANTY_TYPE)
  .describe('maker はメーカーの保証、extended は延長保証');
const monthsSchema = z
  .int(MONTHS)
  .min(1, MONTHS)
  .max(MAX_WARRANTY_MONTHS, MONTHS)
  .describe('保証の長さ (月)。1 年なら 12');
const endsOnSchema = dateOf('warranties の endsOn').describe('保証の終わりの日');
const linkTypeSchema = z
  .enum(DOCUMENT_TYPES, LINK_TYPE)
  .describe('manual は説明書、warranty は保証書、receipt はレシート');
const linkNameSchema = lineOf('links の name').describe('画面に出す名前');
const linkUrlSchema = z
  .string(LINK_URL)
  .refine((url) => readLinkUrl(url).url !== undefined, LINK_URL)
  .describe('https:// で始まる URL。開けるかは確かめない');

/** 形をそろえてから残す。違うときは、そのまま断る */
const pageUrlOf = (problem: string) =>
  z
    .string(problem)
    .overwrite((url) => readLinkUrl(url).url ?? url)
    .refine((url) => readLinkUrl(url).url !== undefined, problem);
const siteUrlSchema = pageUrlOf(SITE_URL);

const manualUrlSchema = z
  .string(MANUAL_URL)
  .refine((url) => readFetchUrl(url) !== undefined, MANUAL_URL)
  .optional()
  .describe(
    '説明書の PDF そのものの URL。説明書のページではなく、PDF を直接開けるもの。メーカーの公式のサイトから探し、推し量って作らない。使えるかをその場で確かめ、使えれば、次に人がアプリを開いたときに保存する',
  );

const DEADLINES = `deadlines は ${String(MAX_DEADLINES)} 個までの並びにしてください`;
const DEADLINE =
  'deadlines の 1 つずつは name・action・dueOn・months だけで書き、name・action・dueOn はどれも渡してください。months は、auto なら必ず渡し、end なら渡さないでください';
const DEADLINE_ACTION = `deadlines の action は ${DEADLINE_ACTIONS.join('・')} のどれかにしてください`;
const DEADLINE_MONTHS = `deadlines の months は 1 から ${String(MAX_PERIOD_MONTHS)} までの整数にしてください`;
const PAYMENTS = `payments は ${String(MAX_PAYMENTS)} 個までの並びにしてください`;
const PAYMENT =
  'payments の 1 つずつは name・amount・every・startsOn・loan だけで書き、name・amount・every はどれも渡してください';
const AMOUNT = (name: string) => `${name} は 0 から ${String(MAX_PRICE)} までの整数にしてください`;
const EVERY = (name: string) =>
  `${name} は 1 から ${String(MAX_PERIOD_MONTHS)} までの整数にしてください`;
const CANCELLATION = 'cancellation は web・url・phone・fee・note だけで書いてください';
const CANCELLATION_WEB = 'cancellation の web は true か false にしてください';
const CANCELLATION_URL = `cancellation の url は https:// で始まり、ユーザー名やパスワードの入っていない、${String(MAX_URL_LENGTH)} 文字までの URL にしてください`;

/** `auto` は長さがなければ進められず、`end` には次がない */
const isTermGiven = ({
  action,
  months,
}: {
  action?: string | undefined;
  months?: number | undefined;
}): boolean =>
  action === 'auto' ? months !== undefined : action !== 'end' || months === undefined;

const deadlineNameSchema = lineOf('deadlines の name').describe(
  '期限の名前。「車検」「契約の更新」など。証明書や会員の番号は入れない',
);
const deadlineActionSchema = z
  .enum(DEADLINE_ACTIONS, DEADLINE_ACTION)
  .describe(
    'renew は手続きして更新する (車検など)、auto は手続きしなくても自動で続く (月額の契約など)、end は終わるだけ',
  );
const deadlineDueOnSchema = dateOf('deadlines の dueOn');
const deadlineMonthsSchema = z
  .int(DEADLINE_MONTHS)
  .min(1, DEADLINE_MONTHS)
  .max(MAX_PERIOD_MONTHS, DEADLINE_MONTHS);
const paymentNameSchema =
  lineOf('payments の name').describe('支払いの名前。「月額」「任意保険」など');
const amountOf = (name: string) =>
  z.int(AMOUNT(name)).min(0, AMOUNT(name)).max(MAX_PRICE, AMOUNT(name));
const paymentAmountSchema = amountOf('payments の amount').describe('1 回に払う額。税込みの円');
const everyOf = (name: string) =>
  z.int(EVERY(name)).min(1, EVERY(name)).max(MAX_PERIOD_MONTHS, EVERY(name));
const everySchema = everyOf('payments の every').describe(
  '何か月ごとに払うか。毎月なら 1、毎年なら 12',
);
const priceStartsOnSchema = dateOf('payments の startsOn');
const LOAN =
  'payments の loan は balance・on・ratePercent だけで書き、直すときも 3 つとも渡してください';
const LOAN_RATE = `loan の ratePercent は 0 から ${String(percentOfRate(MAX_LOAN_RATE))} までの、小数 3 桁までの数にしてください`;
const loanSchema = z
  .strictObject(
    {
      balance: amountOf('loan の balance').describe('その日の残高。円'),
      on: dateOf('loan の on').describe(
        'いつの時点の残高か。今日までの日。この日の返済は済んだものとして、次の回から数える',
      ),
      ratePercent: z
        .number(LOAN_RATE)
        .min(0, LOAN_RATE)
        .max(percentOfRate(MAX_LOAN_RATE), LOAN_RATE)
        .refine((percent) => percentOfRate(rateOfPercent(percent)) === percent, LOAN_RATE)
        .describe('年利 (%)。1.3 % なら 1.3'),
    },
    LOAN,
  )
  .describe(
    'ローンの返済なら、銀行の返済予定表にある残高と金利。元金・利息・残りの目安を、アプリが計算する。推し量って渡さない。金利が変わったか、繰り上げて返したら、新しい残高・日・金利を渡す。前の値は残らない',
  );
const cancellationSchemas = {
  web: z.boolean(CANCELLATION_WEB).describe('Web で解約できるか'),
  url: pageUrlOf(CANCELLATION_URL).describe('解約の手続きのページの URL。推し量って作らない'),
  phone: lineOf('cancellation の phone').describe('解約の電話番号'),
  fee: lineOf('cancellation の fee', MAX_SHORT_NOTE_LENGTH).describe(
    '違約金。「2 年以内は 1 万円」のような文',
  ),
  note: lineOf('cancellation の note', MAX_SHORT_NOTE_LENGTH).describe('解約のメモ'),
};

const QUANTITY = (name: string) =>
  `${name} は ${String(MIN_QUANTITY)} から ${String(MAX_QUANTITY)} までの数にしてください`;
const quantityOf = (name: string) =>
  z.number(QUANTITY(name)).min(MIN_QUANTITY, QUANTITY(name)).max(MAX_QUANTITY, QUANTITY(name));
const unitOf = (name: string) => lineOf(name, MAX_UNIT_LENGTH);
/** 家にある量。なくなっていれば 0 */
const leftOf = (name: string) => {
  const problem = `${name} は 0 (なくなった) か、${String(MIN_QUANTITY)} から ${String(MAX_QUANTITY)} までの数にしてください`;
  return z
    .number(problem)
    .max(MAX_QUANTITY, problem)
    .refine((left) => left === 0 || left >= MIN_QUANTITY, problem);
};
const STOCK = 'stock は quantity・unit・on だけで書き、quantity は必ず渡してください';
const STANDARD = 'standard は quantity・unit だけで書き、quantity は必ず渡してください';

const CARE_ID = (name: string) => `${name} は、get_product が返した id を渡してください`;
/** やることと、やった記録の ID。ほかの ID より短い */
const careIdOf = (error: string) => z.string(error).regex(/^[0-9a-f-]{12,36}$/, error);
const INTERVAL = (name: string) =>
  `${name}の every は 1 から ${String(MAX_CARE_EVERY.month)} (unit が week なら ${String(MAX_CARE_EVERY.week)}) まで、distance は 1 から ${String(MAX_CARE_DISTANCE)} までの整数、unit は ${CARE_UNITS.join('・')} のどれかにして、every と unit は一緒に渡してください`;
const intervalOf = (error: string) => ({
  every: z.int(error).min(1, error).max(MAX_CARE_EVERY.week, error),
  unit: z.enum(CARE_UNITS, error),
  distance: z.int(error).min(1, error).max(MAX_CARE_DISTANCE, error),
});
/** `every` と `unit` は、どちらも値か、どちらも null か、どちらもなし */
const isInterval = ({
  every,
  unit,
}: {
  readonly every?: number | null | undefined;
  readonly unit?: (typeof CARE_UNITS)[number] | null | undefined;
}): boolean => (every && unit ? every <= MAX_CARE_EVERY[unit] : every === unit);
const INTERVAL_NOTE =
  '間隔は every と unit (「6」と「month」で 6 か月ごと) か、車なら distance (km)。両方なら早いほう';
const ODOMETER = (name: string) =>
  `${name} は 0 から ${String(MAX_ODOMETER)} までの整数にしてください`;
const odometerOf = (name: string) =>
  z.int(ODOMETER(name)).min(0, ODOMETER(name)).max(MAX_ODOMETER, ODOMETER(name));

const CARE = `care は ${String(MAX_CARE_TASKS)} 個までの並びで、1 つずつは name・every・unit・distance だけで書き、name は必ず渡し、同じ名前を 2 つ入れないでください`;
const CARE_INTERVAL = INTERVAL('care ');
const careInterval = intervalOf(CARE_INTERVAL);
const careNameSchema = lineOf('care の name', MAX_CARE_NAME_LENGTH);

const VEHICLE =
  'vehicle は firstRegistered・grade・color・odometer・fuel・tank・tire・oil・oilQuantity・battery・wiper だけで書いてください';
const FIRST_REGISTERED = 'vehicle の firstRegistered は、年と月を 2026-03 の形で渡してください';
const FUEL = `vehicle の fuel は ${FUEL_TYPES.join('・')} のどれかにしてください`;
const vehicleTextOf = (name: string) => lineOf(`vehicle の ${name}`, MAX_VEHICLE_TEXT_LENGTH);
const litersOf = (name: string) => {
  const problem = `vehicle の ${name} は 0 より大きく ${String(MAX_LITERS)} までの数にしてください`;
  return z.number(problem).gt(0, problem).max(MAX_LITERS, problem);
};
const vehicleSchemas = {
  firstRegistered: z
    .string(FIRST_REGISTERED)
    .refine((text) => parseCalendarDate(`${text}-01`) !== undefined, FIRST_REGISTERED)
    .describe('初度登録の年月。2026-03 の形'),
  grade: vehicleTextOf('grade').describe('グレード'),
  color: vehicleTextOf('color'),
  odometer: odometerOf('vehicle の odometer').describe('買ったときの走行距離 (km)。いまのではない'),
  fuel: z.enum(FUEL_TYPES, FUEL).describe('premium はハイオク、diesel は軽油'),
  tank: litersOf('tank').describe('タンクの容量 (L)'),
  tire: vehicleTextOf('tire').describe('タイヤのサイズ'),
  oil: vehicleTextOf('oil').describe('オイルの粘度'),
  oilQuantity: litersOf('oilQuantity').describe('オイルの量 (L)'),
  battery: vehicleTextOf('battery').describe('バッテリーの型'),
  wiper: vehicleTextOf('wiper').describe('ワイパーのサイズ'),
};

export const addProductArgumentsSchema = z.strictObject(
  {
    kind: kindSchema
      .optional()
      .describe(
        'product は製品、car は車、home は家、contract は契約 (サブスクリプション・保険・回線など)、supply は消耗品 (洗剤・電池など、買い足すもの)。渡さなければ製品。後から変えられない。種類によって、使えない項目がある',
      ),
    name: lineOf('name').describe('名前。製品なら「炊飯器」のような呼び方だけでもよい'),
    nickname: lineOf('nickname')
      .optional()
      .describe('呼び名。「寝室のエアコン」のように、同じ種類が何台もあるときに付ける'),
    maker: lineOf('maker').optional().describe('メーカー'),
    model: lineOf('model').optional().describe('型番。分からなければ渡さない'),
    place: lineOf('place').optional().describe('設置場所。「キッチン」「2 階の寝室」など'),
    purchasedOn: dateOf('purchasedOn').optional().describe('購入日。2026-03-14 の形'),
    price: priceSchema.optional().describe('購入価格。税込みの円'),
    note: noteSchema.optional().describe('メモ'),
    siteUrl: siteUrlSchema
      .optional()
      .describe(
        'メーカーの公式サイトにある、この製品か車種のページの URL。検索の結果や店のページではなく、公式のものを探し、推し量って作らない。開けるかは確かめない。次に人がアプリを開いたときに、ページの代表の画像を製品の写真にする',
      ),
    warranties: z
      .array(
        z
          .strictObject(
            {
              type: warrantyTypeSchema,
              startsOn: dateOf('warranties の startsOn')
                .optional()
                .describe('保証の始まりの日。渡さなければ購入日から数える'),
              months: monthsSchema.optional(),
              endsOn: endsOnSchema.optional(),
            },
            WARRANTY,
          )
          .refine(
            ({ months, endsOn }) => (months === undefined) !== (endsOn === undefined),
            WARRANTY,
          ),
        WARRANTIES,
      )
      .max(MAX_NEW_WARRANTIES, WARRANTIES)
      .optional()
      .describe('保証。1 つずつ、months か endsOn の片方だけを渡す'),
    deadlines: z
      .array(
        z
          .strictObject(
            {
              name: deadlineNameSchema,
              action: deadlineActionSchema,
              dueOn: deadlineDueOnSchema.describe('次の期限の日。2026-03-14 の形'),
              months: deadlineMonthsSchema
                .optional()
                .describe(
                  '次の期限までの長さ (月)。2 年ごとなら 24。auto なら必ず渡す。renew で渡さなければ、名前と種類で決まる長さがあれば入る',
                ),
            },
            DEADLINE,
          )
          .refine(isTermGiven, DEADLINE),
        DEADLINES,
      )
      .max(MAX_DEADLINES, DEADLINES)
      .optional()
      .describe('期限。製品の保証は、ここではなく warranties に入れる'),
    payments: z
      .array(
        z.strictObject(
          {
            name: paymentNameSchema,
            amount: paymentAmountSchema,
            every: everySchema,
            startsOn: priceStartsOnSchema
              .optional()
              .describe(
                'この金額になった日。渡さなければ今日。ローンなら、返済の日をここから数えるので、この金額で返済した日を必ず渡す',
              ),
            loan: loanSchema.optional(),
          },
          PAYMENT,
        ),
        PAYMENTS,
      )
      .max(MAX_PAYMENTS, PAYMENTS)
      .optional()
      .describe('続けて払うもの。1 回だけの購入の額は price に入れる'),
    cancellation: z
      .strictObject(
        {
          web: cancellationSchemas.web.optional(),
          url: cancellationSchemas.url.optional(),
          phone: cancellationSchemas.phone.optional(),
          fee: cancellationSchemas.fee.optional(),
          note: cancellationSchemas.note.optional(),
        },
        CANCELLATION,
      )
      .optional()
      .describe('解約のしかた。契約だけで使える'),
    standard: z
      .strictObject(
        {
          quantity: quantityOf('standard の quantity'),
          unit: unitOf('standard の unit').optional().describe('「kg」「本」など'),
        },
        STANDARD,
      )
      .optional()
      .describe('1 回に買う標準の量。消耗品だけで使える'),
    stock: z
      .strictObject(
        {
          quantity: leftOf('stock の quantity'),
          unit: unitOf('stock の unit').optional().describe('渡さなければ標準の単位'),
          on: dateOf('stock の on').optional().describe('数えた日。渡さなければ今日'),
        },
        STOCK,
      )
      .optional()
      .describe('いま家にある量。消耗品だけで使える。人が数えたときだけ渡す'),
    care: z
      .array(
        z
          .strictObject(
            {
              name: careNameSchema,
              every: careInterval.every.optional(),
              unit: careInterval.unit.optional(),
              distance: careInterval.distance.optional(),
            },
            CARE,
          )
          .refine(isInterval, CARE_INTERVAL),
        CARE,
      )
      .max(MAX_CARE_TASKS, CARE)
      .refine(
        (tasks) =>
          tasks.every(({ name }, index) =>
            tasks.slice(0, index).every((other) => !isSameName(other.name, name)),
          ),
        CARE,
      )
      .optional()
      .describe(
        `定期メンテ。「オイル交換」のように繰り返しやること。車と家だけで使える。${INTERVAL_NOTE}。やった記録は、足した後に record_care で入れる`,
      ),
    vehicle: z
      .strictObject(
        {
          firstRegistered: vehicleSchemas.firstRegistered.optional(),
          grade: vehicleSchemas.grade.optional(),
          color: vehicleSchemas.color.optional(),
          odometer: vehicleSchemas.odometer.optional(),
          fuel: vehicleSchemas.fuel.optional(),
          tank: vehicleSchemas.tank.optional(),
          tire: vehicleSchemas.tire.optional(),
          oil: vehicleSchemas.oil.optional(),
          oilQuantity: vehicleSchemas.oilQuantity.optional(),
          battery: vehicleSchemas.battery.optional(),
          wiper: vehicleSchemas.wiper.optional(),
        },
        VEHICLE,
      )
      .optional()
      .describe('車両情報。車だけで使える'),
    links: z
      .array(
        z
          .strictObject(
            {
              type: linkTypeSchema,
              name: linkNameSchema,
              url: linkUrlSchema,
            },
            LINK,
          )
          .refine((link) => checkLink(link) !== undefined, LINK),
        LINKS,
      )
      .max(MAX_LINKS, LINKS)
      .optional()
      .describe('よそに置いてある書類へのリンク。中身は写さず、URL だけを残す'),
    manualUrl: manualUrlSchema,
    notDuplicateOf: z
      .array(idWithError(NOT_DUPLICATES), NOT_DUPLICATES)
      .max(MAX_NOT_DUPLICATES, NOT_DUPLICATES)
      .optional()
      .describe(
        '似ていても別のものだと、人に確かめた製品の id。似たものを返されたときだけ、そのすべてを並べる',
      ),
    cursor: z
      .string(CURSOR)
      .max(400, CURSOR)
      .optional()
      .describe('比べる続きをするとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
  },
  '使える引数は kind・name・nickname・maker・model・place・purchasedOn・price・note・siteUrl・warranties・deadlines・payments・cancellation・standard・stock・care・vehicle・links・manualUrl・notDuplicateOf・cursor だけです',
);

/** 「人」を許した保管庫で使う */
export const addPersonArgumentsSchema = addProductArgumentsSchema.extend({
  kind: peopleKindSchema
    .optional()
    .describe(
      'product は製品、car は車、home は家、contract は契約 (サブスクリプション・保険・回線など)、supply は消耗品 (洗剤・電池など、買い足すもの)、person は人 (運転免許証・パスポートなどの期限)。渡さなければ製品。後から変えられない。種類によって、使えない項目がある。person に入れられるのは、name・nickname・deadlines だけ',
    ),
});

const PURCHASE_TARGET = 'id か name の、どちらか片方だけを渡してください';
const PURCHASE_ID_ONLY = 'createIfMissing と cursor は、name と一緒に使ってください';
const PURCHASE_PRICE =
  'price は、推し量らずに、人に 1 度聞いてください。聞いても分からなければ、price の代わりに priceUnknown を true にしてください';
const PURCHASE_PRICE_BOTH = 'price と priceUnknown は、どちらか片方だけを渡してください';
const PURCHASE_UNIT = 'unit は quantity と一緒に渡してください';
const PURCHASE_DUPLICATES = `notDuplicateOf は、record_purchase が duplicates で返した id を ${String(MAX_PURCHASES)} 個まで並べてください`;

/** 値の決まりは `packages/domain` の `purchases.ts` と同じ */
export const recordPurchaseArgumentsSchema = z
  .strictObject(
    {
      id: idWithError(ID).optional().describe('消耗品の id。分かっていれば、name の代わりに渡す'),
      name: lineOf('name').optional().describe('消耗品の名前か呼び名。「洗剤」など'),
      price: priceSchema
        .optional()
        .describe('払った額の合計。税込みの円。分からなければ、人に 1 度聞く'),
      priceUnknown: z
        .boolean('priceUnknown は true か false にしてください')
        .optional()
        .describe('人に聞いても金額が分からなかったときだけ true。金額を空で記録する'),
      on: dateOf('on').optional().describe('買った日。2026-03-14 の形。渡さなければ今日'),
      quantity: quantityOf('quantity')
        .optional()
        .describe('買った量。いつもと同じなら渡さない。標準の量が入る'),
      unit: unitOf('unit')
        .optional()
        .describe('量の単位。「kg」「本」など。渡さなければ標準の単位'),
      shop: lineOf('shop', MAX_SHOP_LENGTH).optional().describe('買った店'),
      note: lineOf('note', MAX_PURCHASE_NOTE_LENGTH).optional().describe('この買い物のメモ'),
      createIfMissing: z
        .boolean('createIfMissing は true か false にしてください')
        .optional()
        .describe(
          'true なら、同じ名前も似た名前もないときに、消耗品の登録も一緒に行う。渡した量は、標準の量にもなる。人に確かめてから付ける',
        ),
      notDuplicateOf: z
        .array(idWithError(PURCHASE_DUPLICATES), PURCHASE_DUPLICATES)
        .max(MAX_PURCHASES, PURCHASE_DUPLICATES)
        .optional()
        .describe(
          '別の買い物だと、人に確かめた記録の id。duplicates を返されたときだけ、そのすべてを並べる',
        ),
      cursor: z
        .string(CURSOR)
        .max(400, CURSOR)
        .optional()
        .describe('探す続きをするとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
    },
    '使える引数は id・name・price・priceUnknown・on・quantity・unit・shop・note・createIfMissing・notDuplicateOf・cursor だけです',
  )
  .refine(({ id, name }) => (id === undefined) !== (name === undefined), PURCHASE_TARGET)
  .refine(
    ({ id, createIfMissing, cursor }) =>
      id === undefined || (createIfMissing !== true && cursor === undefined),
    PURCHASE_ID_ONLY,
  )
  .refine(({ price, priceUnknown }) => price !== undefined || priceUnknown, PURCHASE_PRICE)
  .refine(({ price, priceUnknown }) => price === undefined || !priceUnknown, PURCHASE_PRICE_BOTH)
  .refine(({ quantity, unit }) => unit === undefined || quantity !== undefined, PURCHASE_UNIT);

/** 値の決まりは `packages/domain` の `stocks.ts` と同じ */
export const recordStockArgumentsSchema = z
  .strictObject(
    {
      id: idWithError(ID).optional().describe('消耗品の id。分かっていれば、name の代わりに渡す'),
      name: lineOf('name').optional().describe('消耗品の名前か呼び名'),
      quantity: leftOf('quantity').describe('数えた日の終わりに家にある量。なくなっていれば 0'),
      unit: unitOf('unit').optional().describe('量の単位。渡さなければ標準の単位'),
      on: dateOf('on').optional().describe('数えた日。渡さなければ今日'),
      cursor: z
        .string(CURSOR)
        .max(400, CURSOR)
        .optional()
        .describe('探す続きをするとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
    },
    '使える引数は id・name・quantity・unit・on・cursor だけです',
  )
  .refine(({ id, name }) => (id === undefined) !== (name === undefined), PURCHASE_TARGET)
  .refine(
    ({ id, cursor }) => id === undefined || cursor === undefined,
    'cursor は、name と一緒に使ってください',
  );

const CARE_TARGET =
  'id か name の、どちらか片方だけと、taskId か task の、どちらか片方だけを渡してください';
const CARE_NAME_ONLY = 'cursor は name と、createTask は task と一緒に使ってください';
const CARE_CREATE = 'createTask は every・unit・distance だけで書いてください';
const CARE_CREATE_INTERVAL = INTERVAL('createTask ');
const createInterval = intervalOf(CARE_CREATE_INTERVAL);
const CARE_DUPLICATES = `notDuplicateOf は、record_care が duplicates で返した id を ${String(MAX_CARE_RECORDS)} 個まで並べてください`;

/** 値の決まりは `packages/domain` の `care.ts` と同じ */
export const recordCareArgumentsSchema = z
  .strictObject(
    {
      id: idWithError(ID).optional().describe('車か家の id。分かっていれば、name の代わりに渡す'),
      name: lineOf('name').optional().describe('車か家の名前か呼び名'),
      taskId: careIdOf(CARE_ID('taskId'))
        .optional()
        .describe('やることの id。分かっていれば、task の代わりに渡す'),
      task: lineOf('task', MAX_CARE_NAME_LENGTH)
        .optional()
        .describe('やったことの名前。「オイル交換」など'),
      on: dateOf('on').optional().describe('やった日。2026-03-14 の形。渡さなければ今日'),
      price: priceSchema.optional().describe('払った額。税込みの円。払っていなければ渡さない'),
      shop: lineOf('shop', MAX_SHOP_LENGTH).optional().describe('頼んだ店'),
      odometer: odometerOf('odometer')
        .optional()
        .describe('やったときの走行距離 (km)。車だけで使える'),
      note: lineOf('note', MAX_PURCHASE_NOTE_LENGTH).optional().describe('この 1 回のメモ'),
      createTask: z
        .strictObject(
          {
            every: createInterval.every.optional(),
            unit: createInterval.unit.optional(),
            distance: createInterval.distance.optional(),
          },
          CARE_CREATE,
        )
        .refine(isInterval, CARE_CREATE_INTERVAL)
        .optional()
        .describe(
          `渡すと、同じ名前も似た名前もないときに、やることも一緒に作る。人に確かめてから付ける。${INTERVAL_NOTE}。決めないなら {} (目安は出ない)`,
        ),
      odometerChecked: z
        .boolean('odometerChecked は true か false にしてください')
        .optional()
        .describe('odometerMismatch を返され、odometer が正しいと人に確かめたときだけ true'),
      notDuplicateOf: z
        .array(careIdOf(CARE_DUPLICATES), CARE_DUPLICATES)
        .max(MAX_CARE_RECORDS, CARE_DUPLICATES)
        .optional()
        .describe(
          '同じ日の別の 1 回だと、人に確かめた記録の id。duplicates を返されたときだけ、そのすべてを並べる',
        ),
      cursor: z
        .string(CURSOR)
        .max(400, CURSOR)
        .optional()
        .describe('探す続きをするとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
    },
    '使える引数は id・name・taskId・task・on・price・shop・odometer・note・createTask・odometerChecked・notDuplicateOf・cursor だけです',
  )
  .refine(
    ({ id, name, taskId, task }) =>
      (id === undefined) !== (name === undefined) &&
      (taskId === undefined) !== (task === undefined),
    CARE_TARGET,
  )
  .refine(
    ({ id, taskId, createTask, cursor }) =>
      (id === undefined || cursor === undefined) &&
      (taskId === undefined || createTask === undefined),
    CARE_NAME_ONLY,
  );

const FUEL_TARGET =
  'id か name の、どちらか片方だけと、price か quantity の、少なくとも片方を渡してください';
const FUEL_NAME_ONLY = 'cursor は name と一緒に使ってください';
const FUEL_DUPLICATES = `notDuplicateOf は、record_fuel が duplicates で返した id を ${String(MAX_FILLS)} 個まで並べてください`;
const fillLitersOf = (name: string) => {
  const problem = `${name} は ${String(MIN_QUANTITY)} から ${String(MAX_LITERS)} までの数にしてください`;
  return z.number(problem).min(MIN_QUANTITY, problem).max(MAX_LITERS, problem);
};
const fullOf = (name: string) => z.boolean(`${name} は true か false にしてください`);

/** 値の決まりは `packages/domain` の `fuel.ts` と同じ */
export const recordFuelArgumentsSchema = z
  .strictObject(
    {
      id: idWithError(ID).optional().describe('車の id。分かっていれば、name の代わりに渡す'),
      name: lineOf('name').optional().describe('車の名前か呼び名'),
      on: dateOf('on').optional().describe('給油した日。2026-03-14 の形。渡さなければ今日'),
      price: priceSchema.optional().describe('払った額の合計。税込みの円。1 L の値段ではない'),
      quantity: fillLitersOf('quantity').optional().describe('入れた量 (L)'),
      odometer: odometerOf('odometer')
        .optional()
        .describe('給油したときの走行距離 (km)。車の累計で、前の給油からの距離ではない'),
      full: fullOf('full')
        .optional()
        .describe(
          '満タンにしたなら true、していなければ false。人に確かめ、分からなければ渡さない。推し量って true にすると、燃費が狂う',
        ),
      shop: lineOf('shop', MAX_SHOP_LENGTH).optional().describe('給油した店'),
      note: lineOf('note', MAX_PURCHASE_NOTE_LENGTH).optional().describe('この 1 回のメモ'),
      odometerChecked: z
        .boolean('odometerChecked は true か false にしてください')
        .optional()
        .describe('odometerMismatch を返され、odometer が正しいと人に確かめたときだけ true'),
      notDuplicateOf: z
        .array(careIdOf(FUEL_DUPLICATES), FUEL_DUPLICATES)
        .max(MAX_FILLS, FUEL_DUPLICATES)
        .optional()
        .describe(
          '別の 1 回だと、人に確かめた給油の id。duplicates を返されたときだけ、そのすべてを並べる',
        ),
      cursor: z
        .string(CURSOR)
        .max(400, CURSOR)
        .optional()
        .describe('探す続きをするとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
    },
    '使える引数は id・name・on・price・quantity・odometer・full・shop・note・odometerChecked・notDuplicateOf・cursor だけです',
  )
  .refine(
    ({ id, name, price, quantity }) =>
      (id === undefined) !== (name === undefined) &&
      (price !== undefined || quantity !== undefined),
    FUEL_TARGET,
  )
  .refine(({ id, cursor }) => id === undefined || cursor === undefined, FUEL_NAME_ONLY);

const VERSION = 'version は、get_product か find_products が返した version を渡してください';
const WARRANTY_CHANGE =
  'warranties の 1 つずつは id・type・startsOn・months・endsOn だけで書いてください。直すなら id を、足すなら id を付けずに type を渡し、months と endsOn は片方だけにしてください';
const LINK_CHANGE =
  'links の 1 つずつは id・type・name・url だけで書いてください。直すなら id を、足すなら id を付けずに type・name・url のすべてを渡してください';
const ITEM_ID = (name: string) => `${name} は、get_product が返した id を渡してください`;
const REMOVED = (name: string, count: number) =>
  `${name} は、get_product が返した id を ${String(count)} 個まで並べてください`;
const REPEATED =
  '同じ id の保証・リンク・期限・支払い・更新と金額の記録・買った記録・家にある量・やること・やった記録・給油は、1 度の呼び出しで 1 回だけ使ってください。期限を直すのと renew も、分けて呼んでください';

const versionSchema = z
  .int(VERSION)
  .min(1, VERSION)
  .describe('読んだときの version。その後に変わっていたら、書かずに、いまの中身を返す');
const removedSchema = (name: string, count = MAX_LINKS) =>
  z
    .array(idWithError(REMOVED(name, count)), REMOVED(name, count))
    .max(count, REMOVED(name, count))
    .optional();
const DEADLINE_CHANGE =
  'deadlines の 1 つずつは id・name・action・dueOn・months だけで書いてください。直すなら id を、足すなら id を付けずに name・action・dueOn を渡してください。months は、足すものが auto なら必ず渡し、end なら渡さないでください';
const PAYMENT_CHANGE =
  'payments の 1 つずつは id・name・amount・every・startsOn・deadlineId・stoppedOn・loan だけで書いてください。直すなら id を、足すなら id を付けずに name・amount・every を渡してください。startsOn は、amount か every と一緒に渡してください。日付の入れ間違いだけを直すなら、history の on を渡してください';
/** 1 度に直せる、更新と金額の記録の数。直すたびに、同じ記録がないかを見比べるので、少なくする */
const MAX_HISTORY_CHANGES = 5;
const HISTORIES = `history は ${String(MAX_HISTORY_CHANGES)} 個までの並びにして、多ければ分けて呼んでください`;
const HISTORY_CHANGE =
  'history の 1 つずつは id・on・amount・every だけで書き、id は必ず渡してください。金額が変わったときは、history ではなく payments の amount を渡してください';
const RENEW =
  'renew は配列にせず、1 回に 1 つだけ渡してください。使えるのは deadlineId・dueOn・on・amount・note で、deadlineId と dueOn はどちらも渡してください';
/** 1 度に直せる、買った記録と、家にある量の、それぞれの数。1 つ直すたびに記録全体の大きさを測るので、多いと CPU の枠を超える */
const MAX_PURCHASE_CHANGES = 5;
const PURCHASES = `purchases は ${String(MAX_PURCHASE_CHANGES)} 個までの並びにして、多ければ分けて呼んでください`;
const PURCHASE_CHANGE =
  'purchases の 1 つずつは id・on・price・quantity・unit・shop・note だけで書き、id は必ず渡してください。買った記録を足すときは、record_purchase を使ってください';
const STOCKS = `stocks は ${String(MAX_PURCHASE_CHANGES)} 個までの並びにして、多ければ分けて呼んでください`;
const STOCK_CHANGE =
  'stocks の 1 つずつは id・on・quantity・unit だけで書き、id は必ず渡してください。家にある量を足すときは、record_stock を使ってください';
/** 1 度に直せる、やることと、やった記録の数。どちらも、買った記録と同じ理由で少なくする */
const MAX_CARE_CHANGES = 5;
const CARES = `care は ${String(MAX_CARE_CHANGES)} 個までの並びにして、多ければ分けて呼んでください`;
const CARE_CHANGE =
  'care の 1 つずつは id・name・every・unit・distance だけで書いてください。直すなら id を、足すなら id を付けずに name を渡してください';
const CARE_LOG = `careLog は ${String(MAX_CARE_CHANGES)} 個までの並びにして、多ければ分けて呼んでください`;
const CARE_LOG_CHANGE =
  'careLog の 1 つずつは id・taskId・on・price・shop・odometer・note だけで書き、id は必ず渡してください。やった記録を足すときは、record_care を使ってください';
const removedShortSchema = (name: string, count: number) =>
  z
    .array(careIdOf(REMOVED(name, count)), REMOVED(name, count))
    .max(count, REMOVED(name, count))
    .optional();
const FUELS = `fuel は ${String(MAX_CARE_CHANGES)} 個までの並びにして、多ければ分けて呼んでください`;
const FUEL_CHANGE =
  'fuel の 1 つずつは id・on・price・quantity・odometer・full・shop・note だけで書き、id は必ず渡してください。給油を足すときは、record_fuel を使ってください';
/** どれも、1 つ直すたびに記録の全部の大きさを測る。一緒に受け取ると、CPU の枠を超える */
const FUEL_ALONE = 'fuel は、care・careLog と分けて呼んでください';
const DISPOSAL_NOTE = 'disposalNote は、disposedOn の日付と一緒に渡してください';
const EMPTIES = 'null は空にする (「削除」の許可が要る)';

/** 渡さなかった項目は変えない。`null` は「空にする」 */
export const updateProductArgumentsSchema = z
  .strictObject(
    {
      id: idWithError(ID).describe('直すものの id'),
      version: versionSchema,
      name: lineOf('name').optional().describe('名前。空にはできない'),
      nickname: lineOf('nickname').nullable().optional().describe(`呼び名。${EMPTIES}`),
      maker: lineOf('maker').nullable().optional().describe(`メーカー。${EMPTIES}`),
      model: lineOf('model').nullable().optional().describe(`型番。${EMPTIES}`),
      place: lineOf('place').nullable().optional().describe(`設置場所。${EMPTIES}`),
      purchasedOn: dateOf('purchasedOn')
        .nullable()
        .optional()
        .describe(`購入日。2026-03-14 の形。${EMPTIES}`),
      price: priceSchema.nullable().optional().describe(`購入価格。税込みの円。${EMPTIES}`),
      note: noteSchema
        .nullable()
        .optional()
        .describe(`メモ。全体を書き換えるので、書き足すときは、いまの内容も入れる。${EMPTIES}`),
      siteUrl: siteUrlSchema
        .nullable()
        .optional()
        .describe(
          `メーカーの公式サイトにある、この製品か車種のページの URL。推し量って作らない。製品の写真がまだなければ、次に人がアプリを開いたときに、ページの代表の画像を写真にする。いまの写真は替えない。${EMPTIES}`,
        ),
      warranties: z
        .array(
          z
            .strictObject(
              {
                id: idWithError(ITEM_ID('warranties の id'))
                  .optional()
                  .describe('直す保証の id。付けなければ、新しく足す'),
                type: warrantyTypeSchema.optional(),
                startsOn: dateOf('warranties の startsOn')
                  .nullable()
                  .optional()
                  .describe(`保証の始まりの日。なければ購入日から数える。${EMPTIES}`),
                months: monthsSchema.optional(),
                endsOn: endsOnSchema.optional(),
              },
              WARRANTY_CHANGE,
            )
            .refine(({ id, type, startsOn, months, endsOn }) => {
              const ends = Number(months !== undefined) + Number(endsOn !== undefined);
              return id === undefined
                ? type !== undefined && startsOn !== null && ends === 1
                : ends <= 1;
            }, WARRANTY_CHANGE),
          WARRANTIES,
        )
        .max(MAX_NEW_WARRANTIES, WARRANTIES)
        .optional()
        .describe('直すか足す保証だけを並べる。並べなかった保証は、そのまま残る'),
      links: z
        .array(
          z
            .strictObject(
              {
                id: idWithError(ITEM_ID('links の id'))
                  .optional()
                  .describe('直すリンクの id。付けなければ、新しく足す'),
                type: linkTypeSchema.optional(),
                name: linkNameSchema.optional(),
                url: linkUrlSchema.optional(),
              },
              LINK_CHANGE,
            )
            .refine(
              ({ id, type, name, url }) =>
                id !== undefined || ![type, name, url].includes(undefined),
              LINK_CHANGE,
            ),
          LINKS,
        )
        .max(MAX_LINKS, LINKS)
        .optional()
        .describe('直すか足すリンクだけを並べる。並べなかったリンクは、そのまま残る'),
      deadlines: z
        .array(
          z
            .strictObject(
              {
                id: idWithError(ITEM_ID('deadlines の id'))
                  .optional()
                  .describe('直す期限の id。付けなければ、新しく足す'),
                name: deadlineNameSchema.optional(),
                action: deadlineActionSchema.optional(),
                dueOn: deadlineDueOnSchema
                  .optional()
                  .describe(
                    '期限の日。間違いを直すときに渡す。手続きが済んで次へ進めるときは、ここではなく renew を使う',
                  ),
                months: deadlineMonthsSchema
                  .optional()
                  .describe('次の期限までの長さ (月)。action を end にすると、なくなる'),
              },
              DEADLINE_CHANGE,
            )
            .refine(
              ({ id, name, action, dueOn, months }) =>
                id === undefined
                  ? ![name, action, dueOn].includes(undefined) && isTermGiven({ action, months })
                  : action !== 'end' || months === undefined,
              DEADLINE_CHANGE,
            ),
          DEADLINES,
        )
        .max(MAX_DEADLINES, DEADLINES)
        .optional()
        .describe('直すか足す期限だけを並べる。並べなかった期限は、そのまま残る'),
      payments: z
        .array(
          z
            .strictObject(
              {
                id: idWithError(ITEM_ID('payments の id'))
                  .optional()
                  .describe(
                    '直すときは必ず付ける、支払いの id。付けなければ、新しい支払いとして足す',
                  ),
                name: paymentNameSchema.optional(),
                amount: paymentAmountSchema.optional(),
                every: everySchema.optional(),
                startsOn: priceStartsOnSchema
                  .optional()
                  .describe(
                    'この金額になった日。渡さなければ今日。前に入れた日の間違いは、ここではなく history の on で直す。前の金額は、記録 (history) に残る。ローンなら、返済の日をここから数えるので、この金額ではじめて返済する日を必ず渡す',
                  ),
                deadlineId: idWithError(ITEM_ID('payments の deadlineId'))
                  .nullable()
                  .optional()
                  .describe(`更新と一緒に払うものなら、その期限の id。${EMPTIES}`),
                stoppedOn: dateOf('payments の stoppedOn')
                  .nullable()
                  .optional()
                  .describe(`払うのをやめた日。${EMPTIES}`),
                loan: loanSchema
                  .nullable()
                  .optional()
                  .describe(`${loanSchema.description ?? ''}。${EMPTIES}`),
              },
              PAYMENT_CHANGE,
            )
            .refine(({ id, name, amount, every, startsOn, deadlineId, stoppedOn, loan }) => {
              if (id === undefined) {
                return (
                  ![name, amount, every].includes(undefined) &&
                  deadlineId !== null &&
                  stoppedOn !== null &&
                  loan !== null
                );
              }
              return startsOn === undefined || amount !== undefined || every !== undefined;
            }, PAYMENT_CHANGE),
          PAYMENTS,
        )
        .max(MAX_PAYMENTS, PAYMENTS)
        .optional()
        .describe('直すか足す支払いだけを並べる。並べなかった支払いは、そのまま残る'),
      history: z
        .array(
          z.strictObject(
            {
              id: idWithError(HISTORY_CHANGE),
              on: dateOf('history の on')
                .optional()
                .describe(
                  '更新した日か、その金額になった日 (ローンなら、返済の日をここから数える)',
                ),
              amount: amountOf('history の amount')
                .optional()
                .describe('払った額。税込みの円。金額のある記録だけ'),
              every: everyOf('history の every')
                .optional()
                .describe('何か月ごとに払うか。続く支払いの金額の記録だけ'),
            },
            HISTORY_CHANGE,
          ),
          HISTORIES,
        )
        .max(MAX_HISTORY_CHANGES, HISTORIES)
        .optional()
        .describe(
          `入れ間違えた、更新と金額の記録を ${String(MAX_HISTORY_CHANGES)} 個まで並べ、渡した所だけを直す。金額の日付・ローンの返済の日の間違いも、ここで直す。前の値は残らない。値上げや値下げがあったときは、ここではなく payments の amount を渡す`,
        ),
      cancellation: z
        .strictObject(
          {
            web: cancellationSchemas.web.nullable().optional(),
            url: cancellationSchemas.url.nullable().optional(),
            phone: cancellationSchemas.phone.nullable().optional(),
            fee: cancellationSchemas.fee.nullable().optional(),
            note: cancellationSchemas.note.nullable().optional(),
          },
          CANCELLATION,
        )
        .nullable()
        .optional()
        .describe(`解約のしかた。契約だけで使える。渡した所だけが変わる。${EMPTIES}`),
      standard: z
        .strictObject(
          {
            quantity: quantityOf('standard の quantity'),
            unit: unitOf('standard の unit').nullable().optional().describe(`単位。${EMPTIES}`),
          },
          STANDARD,
        )
        .nullable()
        .optional()
        .describe(
          `1 回に買う標準の量。消耗品だけで使える。前の買った記録の量は変わらない。${EMPTIES}`,
        ),
      purchases: z
        .array(
          z.strictObject(
            {
              id: idWithError(PURCHASE_CHANGE),
              on: dateOf('purchases の on').optional(),
              price: amountOf('purchases の price').nullable().optional(),
              quantity: quantityOf('purchases の quantity')
                .nullable()
                .optional()
                .describe('null なら、単位もなくなる'),
              unit: unitOf('purchases の unit').nullable().optional(),
              shop: lineOf('purchases の shop', MAX_SHOP_LENGTH).nullable().optional(),
              note: lineOf('purchases の note', MAX_PURCHASE_NOTE_LENGTH).nullable().optional(),
            },
            PURCHASE_CHANGE,
          ),
          PURCHASES,
        )
        .max(MAX_PURCHASE_CHANGES, PURCHASES)
        .optional()
        .describe(
          `直す買った記録だけを ${String(MAX_PURCHASE_CHANGES)} 個まで並べ、渡した所だけが変わる。足すときは record_purchase を使う。${EMPTIES}`,
        ),
      stocks: z
        .array(
          z.strictObject(
            {
              id: careIdOf(STOCK_CHANGE),
              on: dateOf('stocks の on').optional(),
              quantity: leftOf('stocks の quantity').optional(),
              unit: unitOf('stocks の unit').nullable().optional(),
            },
            STOCK_CHANGE,
          ),
          STOCKS,
        )
        .max(MAX_PURCHASE_CHANGES, STOCKS)
        .optional()
        .describe('直す家にある量だけを、purchases と同じに並べる。足すときは record_stock を使う'),
      care: z
        .array(
          z
            .strictObject(
              {
                id: careIdOf(CARE_ID('care の id'))
                  .optional()
                  .describe('直すやることの id。付けなければ、新しく足す'),
                name: careNameSchema.optional(),
                every: careInterval.every.nullable().optional(),
                unit: careInterval.unit.nullable().optional(),
                distance: careInterval.distance.nullable().optional(),
              },
              CARE_CHANGE,
            )
            .refine(isInterval, CARE_INTERVAL)
            .refine(
              ({ id, name, every, distance }) =>
                id !== undefined || (name !== undefined && every !== null && distance !== null),
              CARE_CHANGE,
            ),
          CARES,
        )
        .max(MAX_CARE_CHANGES, CARES)
        .optional()
        .describe(
          `直すか足すやること (定期メンテ) だけを ${String(MAX_CARE_CHANGES)} 個まで並べる。車と家だけで使える。${INTERVAL_NOTE}。目安だけを止めるなら、消さずに間隔を null にする。${EMPTIES}`,
        ),
      careLog: z
        .array(
          z.strictObject(
            {
              id: careIdOf(CARE_LOG_CHANGE),
              taskId: careIdOf(CARE_ID('careLog の taskId')).optional(),
              on: dateOf('careLog の on').optional(),
              price: amountOf('careLog の price').nullable().optional(),
              shop: lineOf('careLog の shop', MAX_SHOP_LENGTH).nullable().optional(),
              odometer: odometerOf('careLog の odometer').nullable().optional(),
              note: lineOf('careLog の note', MAX_PURCHASE_NOTE_LENGTH).nullable().optional(),
            },
            CARE_LOG_CHANGE,
          ),
          CARE_LOG,
        )
        .max(MAX_CARE_CHANGES, CARE_LOG)
        .optional()
        .describe(
          `直すやった記録だけを ${String(MAX_CARE_CHANGES)} 個まで並べ、渡した所だけが変わる。足すときは record_care を使う。${EMPTIES}`,
        ),
      vehicle: z
        .strictObject(
          {
            firstRegistered: vehicleSchemas.firstRegistered.nullable().optional(),
            grade: vehicleSchemas.grade.nullable().optional(),
            color: vehicleSchemas.color.nullable().optional(),
            odometer: vehicleSchemas.odometer.nullable().optional(),
            fuel: vehicleSchemas.fuel.nullable().optional(),
            tank: vehicleSchemas.tank.nullable().optional(),
            tire: vehicleSchemas.tire.nullable().optional(),
            oil: vehicleSchemas.oil.nullable().optional(),
            oilQuantity: vehicleSchemas.oilQuantity.nullable().optional(),
            battery: vehicleSchemas.battery.nullable().optional(),
            wiper: vehicleSchemas.wiper.nullable().optional(),
          },
          VEHICLE,
        )
        .nullable()
        .optional()
        .describe(`車両情報。車だけで使える。渡した所だけが変わる。${EMPTIES}`),
      fuel: z
        .array(
          z.strictObject(
            {
              id: careIdOf(FUEL_CHANGE),
              on: dateOf('fuel の on').optional(),
              price: amountOf('fuel の price').nullable().optional(),
              quantity: fillLitersOf('fuel の quantity').nullable().optional(),
              odometer: odometerOf('fuel の odometer').nullable().optional(),
              full: fullOf('fuel の full').optional(),
              shop: lineOf('fuel の shop', MAX_SHOP_LENGTH).nullable().optional(),
              note: lineOf('fuel の note', MAX_PURCHASE_NOTE_LENGTH).nullable().optional(),
            },
            FUEL_CHANGE,
          ),
          FUELS,
        )
        .max(MAX_CARE_CHANGES, FUELS)
        .optional()
        .describe(
          `直す給油だけを ${String(MAX_CARE_CHANGES)} 個まで並べ、渡した所だけが変わる。care・careLog とは分けて呼ぶ。足すときは record_fuel を使う。${EMPTIES}`,
        ),
      renew: z
        .strictObject(
          {
            deadlineId: idWithError(ITEM_ID('renew の deadlineId')).describe('更新した期限の id'),
            dueOn: dateOf('renew の dueOn').describe(
              '次の期限の日。いまの dueOn に months を足した日。証書などに別の日があれば、その日',
            ),
            on: dateOf('renew の on').optional().describe('更新した日。渡さなければ今日'),
            amount: amountOf('renew の amount')
              .optional()
              .describe(
                '更新で払った額。税込みの円。渡さなければ、この期限と一緒に払う支払いの、いまの金額が入る',
              ),
            note: lineOf('renew の note', MAX_SHORT_NOTE_LENGTH).optional().describe('更新のメモ'),
          },
          RENEW,
        )
        .optional()
        .describe(
          '更新の手続きが済んだ期限 (action が renew のもの) を、次へ進め、記録 (history) を 1 つ足す',
        ),
      disposedOn: dateOf('disposedOn')
        .nullable()
        .optional()
        .describe(
          `手放した日。契約なら解約した日、消耗品なら買うのをやめた日。今日までの日。渡すと、期限のお知らせが止まり、期限とお金の合計から外れる。null は、使っているものに戻し、手放した記録も消す (「削除」の許可が要る)`,
        ),
      disposalNote: lineOf('disposalNote', MAX_SHORT_NOTE_LENGTH)
        .optional()
        .describe('解約したときのメモ。契約だけで使え、disposedOn の日付と一緒に渡す'),
      manualUrl: manualUrlSchema,
      removeWarrantyIds:
        removedSchema('removeWarrantyIds').describe('消す保証の id (「削除」の許可が要る)'),
      removeLinkIds:
        removedSchema('removeLinkIds').describe('外すリンクの id (「削除」の許可が要る)'),
      removeDeadlineIds: removedSchema('removeDeadlineIds').describe(
        '消す期限の id (「削除」の許可が要る)。更新の記録は残る',
      ),
      removePaymentIds: removedSchema('removePaymentIds').describe(
        '消す支払いの id (「削除」の許可が要る)。金額の記録も消える。払うのをやめただけなら、消さずに stoppedOn を渡す',
      ),
      removeHistoryIds: removedSchema('removeHistoryIds', MAX_HISTORY).describe(
        '消す記録の id (「削除」の許可が要る)',
      ),
      removePurchaseIds: removedSchema('removePurchaseIds', MAX_PURCHASES).describe(
        '消す買った記録の id (「削除」の許可が要る)',
      ),
      removeStockIds: removedShortSchema('removeStockIds', MAX_STOCKS).describe(
        '消す家にある量の id (「削除」の許可が要る)',
      ),
      removeCareIds: removedShortSchema('removeCareIds', MAX_CARE_TASKS).describe(
        '消すやることの id (「削除」の許可が要る)。やった記録も消える',
      ),
      removeCareLogIds: removedShortSchema('removeCareLogIds', MAX_CARE_RECORDS).describe(
        '消すやった記録の id (「削除」の許可が要る)',
      ),
      removeFuelIds: removedShortSchema('removeFuelIds', MIN_FILLS).describe(
        '消す給油の id (「削除」の許可が要る)',
      ),
    },
    '使える引数は id・version・name・nickname・maker・model・place・purchasedOn・price・note・siteUrl・warranties・deadlines・payments・history・cancellation・standard・purchases・stocks・care・careLog・vehicle・fuel・renew・links・disposedOn・disposalNote・manualUrl・removeWarrantyIds・removeLinkIds・removeDeadlineIds・removePaymentIds・removeHistoryIds・removePurchaseIds・removeStockIds・removeCareIds・removeCareLogIds・removeFuelIds だけです',
  )
  .refine((input) => {
    const {
      warranties = [],
      links = [],
      deadlines = [],
      payments = [],
      history = [],
      purchases = [],
      stocks = [],
      care = [],
      careLog = [],
      fuel = [],
      renew,
    } = input;
    const isDistinct = (
      items: readonly { id?: string | undefined }[],
      removed: readonly string[] = [],
    ) => {
      const ids = [...items.flatMap(({ id }) => id ?? []), ...removed];
      return new Set(ids).size === ids.length;
    };
    const renewed = renew ? [{ id: renew.deadlineId }] : [];
    return (
      isDistinct(warranties, input.removeWarrantyIds) &&
      isDistinct(links, input.removeLinkIds) &&
      isDistinct([...deadlines, ...renewed], input.removeDeadlineIds) &&
      isDistinct(payments, input.removePaymentIds) &&
      isDistinct(history, input.removeHistoryIds) &&
      isDistinct(purchases, input.removePurchaseIds) &&
      isDistinct(stocks, input.removeStockIds) &&
      isDistinct(care, input.removeCareIds) &&
      isDistinct(careLog, input.removeCareLogIds) &&
      isDistinct(fuel, input.removeFuelIds)
    );
  }, REPEATED)
  .refine(
    ({ fuel = [], care = [], careLog = [] }) =>
      fuel.length === 0 || care.length + careLog.length === 0,
    FUEL_ALONE,
  )
  .refine(
    ({ disposedOn, disposalNote }) => disposalNote === undefined || typeof disposedOn === 'string',
    DISPOSAL_NOTE,
  );

const NAME = 'name は、get_product が返した、いまの名前をそのまま渡してください';

export const deleteProductArgumentsSchema = z.strictObject(
  {
    id: idWithError(ID).describe('消す製品の id'),
    version: versionSchema,
    name: z
      .string(NAME)
      .min(1, NAME)
      .max(MAX_TEXT_LENGTH, NAME)
      .describe('消す製品の、いまの name。違うものを消さないように確かめる'),
  },
  '使える引数は id・version・name だけです',
);

// リマインダーの道具 (docs/stage-8.md の「権限」)

const REMINDER_ID = 'id は、find_reminders が返した id を渡してください';
const REMINDER_VERSION = 'version は、find_reminders が返した version を渡してください';
const REPEATS = ['once', 'daily', 'weekly', 'monthly'] as const;
const REPEAT = `repeat は ${REPEATS.join('・')} のどれかにしてください`;
const TIME = 'time は、15 分刻みの時刻を 07:15 の形で渡してください';
const WEEKDAYS =
  'weekdays は、0 (日曜) から 6 (土曜) までの整数を、重ねずに 1 つ以上並べてください';
const MONTH_DAY = 'day は 1 から 31 までの整数にしてください';
const TIMING =
  'repeat が once なら date を、weekly なら weekdays を、monthly なら day を、それだけ一緒に渡してください。daily には、どれも付けないでください';
const AGAIN = `again は 0 から ${String(MAX_AGAIN)} までの整数にしてください`;
const REMIND_TO = 'to は me か everyone にしてください';
const HIDES_TEXT = 'hidesText は true か false にしてください';
const ROUND = 'round は、find_reminders が返した pending か next を、そのまま渡してください';
const REMINDER_DUPLICATES = `notDuplicateOf は、add_reminder が similar で返した id を ${String(MAX_NOT_DUPLICATES)} 個まで並べてください`;

const reminderSchemas = {
  name: lineOf('name').describe(
    '通知に出す文。「植木に水をやる」のように短く書く。暗証番号やパスワードは入れない',
  ),
  note: noteSchema.describe('メモ。通知には出ない'),
  repeat: z
    .enum(REPEATS, REPEAT)
    .describe('once は 1 回だけ、daily は毎日、weekly は決まった曜日、monthly は毎月の決まった日'),
  time: z.string(TIME).refine(isSignalTime, TIME).describe('日本の時刻。15 分刻みで、07:15 の形'),
  date: dateOf('date').describe('once の日'),
  weekdays: z
    .array(z.int(WEEKDAYS).min(0, WEEKDAYS).max(6, WEEKDAYS), WEEKDAYS)
    .min(1, WEEKDAYS)
    .max(7, WEEKDAYS)
    .refine((days) => new Set(days).size === days.length, WEEKDAYS)
    .describe('weekly の曜日。0 が日曜、1 が月曜、6 が土曜'),
  day: z
    .int(MONTH_DAY)
    .min(1, MONTH_DAY)
    .max(31, MONTH_DAY)
    .describe('monthly の日。その日のない月は、月の終わりの日になる'),
  again: z
    .int(AGAIN)
    .min(0, AGAIN)
    .max(MAX_AGAIN, AGAIN)
    .describe('済むまで、1 時間おきに知らせ直す回数'),
  to: z
    .enum(['me', 'everyone'], REMIND_TO)
    .describe('知らせる相手。me はこのトークンの持ち主だけ、everyone は保管庫の全員'),
  hidesText: z.boolean(HIDES_TEXT).describe('true なら、通知に文を出さない'),
};

/** 繰り返しに要るものが、過不足なくあるか */
const isTimingGiven = ({
  repeat,
  date,
  weekdays,
  day,
}: {
  repeat?: (typeof REPEATS)[number] | undefined;
  date?: string | undefined;
  weekdays?: number[] | undefined;
  day?: number | undefined;
}): boolean =>
  (date !== undefined) === (repeat === 'once') &&
  (weekdays !== undefined) === (repeat === 'weekly') &&
  (day !== undefined) === (repeat === 'monthly');

export const findRemindersArgumentsSchema = z.strictObject(
  {
    query: z
      .string(QUERY)
      .max(200, QUERY)
      .optional()
      .describe('探す言葉。文とメモから探す。空白で区切ると、すべてを含むものだけを返す'),
    cursor: z
      .string(CURSOR)
      .max(400, CURSOR)
      .optional()
      .describe('続きを読むとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
  },
  '使える引数は query・cursor だけです',
);

export const addReminderArgumentsSchema = z
  .strictObject(
    {
      name: reminderSchemas.name,
      note: reminderSchemas.note.optional(),
      repeat: reminderSchemas.repeat,
      time: reminderSchemas.time,
      date: reminderSchemas.date.optional(),
      weekdays: reminderSchemas.weekdays.optional(),
      day: reminderSchemas.day.optional(),
      again: reminderSchemas.again
        .optional()
        .describe('済むまで、1 時間おきに知らせ直す回数。渡さなければ 1'),
      to: reminderSchemas.to
        .optional()
        .describe(
          '知らせる相手。me はこのトークンの持ち主だけ、everyone は保管庫の全員。渡さなければ me',
        ),
      hidesText: reminderSchemas.hidesText.optional(),
      notDuplicateOf: z
        .array(idWithError(REMINDER_DUPLICATES), REMINDER_DUPLICATES)
        .max(MAX_NOT_DUPLICATES, REMINDER_DUPLICATES)
        .optional()
        .describe('似ていても別のものだと、人に確かめたリマインダーの id'),
      cursor: z
        .string(CURSOR)
        .max(400, CURSOR)
        .optional()
        .describe('続きを比べるとき、前の結果の cursor を渡す。ほかの引数は前と同じにする'),
    },
    '使える引数は name・note・repeat・time・date・weekdays・day・again・to・hidesText・notDuplicateOf・cursor だけです',
  )
  .refine(isTimingGiven, TIMING);

export const updateReminderArgumentsSchema = z
  .strictObject(
    {
      id: idWithError(REMINDER_ID).describe('直すリマインダーの id'),
      version: z
        .int(REMINDER_VERSION)
        .min(1, REMINDER_VERSION)
        .describe('find_reminders が返した version'),
      name: reminderSchemas.name.optional(),
      note: reminderSchemas.note.nullable().optional().describe(`メモ。通知には出ない。${EMPTIES}`),
      repeat: reminderSchemas.repeat
        .optional()
        .describe(
          '繰り返しか日を変えるときに渡す。once は 1 回だけ、daily は毎日、weekly は決まった曜日、monthly は毎月の決まった日',
        ),
      time: reminderSchemas.time.optional(),
      date: reminderSchemas.date.optional(),
      weekdays: reminderSchemas.weekdays.optional(),
      day: reminderSchemas.day.optional(),
      again: reminderSchemas.again.optional(),
      to: reminderSchemas.to
        .optional()
        .describe(
          '知らせる相手。me はこのトークンの持ち主だけ、everyone は保管庫の全員。渡さなければ、アプリで選んだ人のまま変わらない',
        ),
      hidesText: reminderSchemas.hidesText.optional(),
    },
    '使える引数は id・version・name・note・repeat・time・date・weekdays・day・again・to・hidesText だけです',
  )
  .refine(isTimingGiven, TIMING);

export const completeReminderArgumentsSchema = z.strictObject(
  {
    id: idWithError(REMINDER_ID).describe('済んだリマインダーの id'),
    round: z
      .string(ROUND)
      .refine((text) => readRound(text) !== undefined, ROUND)
      .describe('済んだ回。find_reminders が返した pending。今日のこれからの回なら next'),
  },
  '使える引数は id・round だけです',
);
