import {
  checkLink,
  DOCUMENT_TYPES,
  MAX_LINKS,
  MAX_FETCH_URL_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_PRICE,
  MAX_TEXT_LENGTH,
  MAX_URL_LENGTH,
  MAX_WARRANTY_MONTHS,
  oneLine,
  parseCalendarDate,
  readLinkUrl,
  readFetchUrl,
} from '@torisetsu/domain/library';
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

export const findProductsArgumentsSchema = z.strictObject(
  {
    query: z
      .string(QUERY)
      .max(200, QUERY)
      .optional()
      .describe(
        '探す言葉。空白で区切ると、すべてを含むものだけを返す。名前・呼び名・メーカー・型番・メモ・公式サイトから、全角と半角、大文字と小文字、ひらがなとカタカナ、ハイフンの有無を区別せずに探す',
      ),
    expiresWithinDays: z
      .int(DAYS)
      .min(0, DAYS)
      .max(36_500, DAYS)
      .optional()
      .describe('保証が、今日からこの日数以内に切れるものだけを返す。もう切れたものは入らない'),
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
  '使える引数は query・expiresWithinDays・waitingForManual・cursor だけです',
);

export const getProductArgumentsSchema = z.strictObject(
  { id: idWithError(ID).describe('製品の ID。find_products が返した id') },
  '使える引数は id だけです',
);

/** エージェントが 1 度に足せる保証の数 */
const MAX_NEW_WARRANTIES = 5;
/** 似ていても別のものだと言える製品の数 */
const MAX_NOT_DUPLICATES = 100;

/** 1 行の文。改行や、文字の向きを変える文字は、空白にする。見えない文字だけのものは断る */
const lineOf = (name: string) => {
  const problem = `${name} は 1 文字以上 ${String(MAX_TEXT_LENGTH)} 文字までの文字列にしてください`;
  return z
    .string(problem)
    .overwrite((text) => oneLine(text).trim())
    .min(1, problem)
    .max(MAX_TEXT_LENGTH, problem)
    .refine(isVisible, problem);
};
/** 改行とタブのほかの制御文字と、文字の向きを変える文字は、空白にする */
const plainNote = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]|\p{Bidi_Control}/gu, ' ')
    .trim();
const dateOf = (name: string) => {
  const problem = `${name} は、暦にある日を 2026-03-14 の形で渡してください`;
  return z.string(problem).refine((text) => parseCalendarDate(text) !== undefined, problem);
};
const PRICE = `price は 0 から ${String(MAX_PRICE)} までの整数にしてください`;
/** 目に見える文字があるか。見えない文字だけにすると、空にしたのと同じになる */
const isVisible = (text: string): boolean =>
  text.isWellFormed() &&
  /[^\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Co}\s\u2800\u{1D159}]/u.test(text);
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
const siteUrlSchema = z
  .string(SITE_URL)
  .overwrite((url) => readLinkUrl(url).url ?? url)
  .refine((url) => readLinkUrl(url).url !== undefined, SITE_URL);

const manualUrlSchema = z
  .string(MANUAL_URL)
  .refine((url) => readFetchUrl(url) !== undefined, MANUAL_URL)
  .optional()
  .describe(
    '説明書の PDF そのものの URL。説明書のページではなく、PDF を直接開けるもの。メーカーの公式のサイトから探し、推し量って作らない。使えるかをその場で確かめ、使えれば、次に人がアプリを開いたときに保存する',
  );

export const addProductArgumentsSchema = z.strictObject(
  {
    name: lineOf('name').describe('製品の名前。「炊飯器」のような種類だけでもよい'),
    nickname: lineOf('nickname')
      .optional()
      .describe('呼び名。「寝室のエアコン」のように、同じ種類が何台もあるときに付ける'),
    maker: lineOf('maker').optional().describe('メーカー'),
    model: lineOf('model').optional().describe('型番。分からなければ渡さない'),
    purchasedOn: dateOf('purchasedOn').optional().describe('購入日。2026-03-14 の形'),
    price: priceSchema.optional().describe('購入価格。税込みの円'),
    note: noteSchema.optional().describe('メモ'),
    siteUrl: siteUrlSchema
      .optional()
      .describe(
        'メーカーの公式サイトにある、この製品のページの URL。検索の結果や店のページではなく、公式のものを探し、推し量って作らない。開けるかは確かめない。次に人がアプリを開いたときに、ページの代表の画像を製品の写真にする',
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
  '使える引数は name・nickname・maker・model・purchasedOn・price・note・siteUrl・warranties・links・manualUrl・notDuplicateOf・cursor だけです',
);

const VERSION = 'version は、get_product か find_products が返した version を渡してください';
const WARRANTY_CHANGE =
  'warranties の 1 つずつは id・type・startsOn・months・endsOn だけで書いてください。直すなら id を、足すなら id を付けずに type を渡し、months と endsOn は片方だけにしてください';
const LINK_CHANGE =
  'links の 1 つずつは id・type・name・url だけで書いてください。直すなら id を、足すなら id を付けずに type・name・url のすべてを渡してください';
const ITEM_ID = (name: string) => `${name} は、get_product が返した id を渡してください`;
const REMOVED = (name: string) =>
  `${name} は、get_product が返した id を ${String(MAX_LINKS)} 個まで並べてください`;
const REPEATED = '同じ id の保証やリンクは、1 度の呼び出しで 1 回だけ使ってください';

const versionSchema = z
  .int(VERSION)
  .min(1, VERSION)
  .describe('読んだときの version。その後に変わっていたら、書かずに、いまの中身を返す');
const removedSchema = (name: string) =>
  z
    .array(idWithError(REMOVED(name)), REMOVED(name))
    .max(MAX_LINKS, REMOVED(name))
    .optional();
const EMPTIES = 'null は空にする (「削除」の許可が要る)';

/** 渡さなかった項目は変えない。`null` は「空にする」 */
export const updateProductArgumentsSchema = z
  .strictObject(
    {
      id: idWithError(ID).describe('直す製品の id'),
      version: versionSchema,
      name: lineOf('name').optional().describe('製品の名前。空にはできない'),
      nickname: lineOf('nickname').nullable().optional().describe(`呼び名。${EMPTIES}`),
      maker: lineOf('maker').nullable().optional().describe(`メーカー。${EMPTIES}`),
      model: lineOf('model').nullable().optional().describe(`型番。${EMPTIES}`),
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
          `メーカーの公式サイトにある、この製品のページの URL。推し量って作らない。製品の写真がまだなければ、次に人がアプリを開いたときに、ページの代表の画像を写真にする。いまの写真は替えない。${EMPTIES}`,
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
      manualUrl: manualUrlSchema,
      removeWarrantyIds:
        removedSchema('removeWarrantyIds').describe('消す保証の id (「削除」の許可が要る)'),
      removeLinkIds:
        removedSchema('removeLinkIds').describe('外すリンクの id (「削除」の許可が要る)'),
    },
    '使える引数は id・version・name・nickname・maker・model・purchasedOn・price・note・siteUrl・warranties・links・manualUrl・removeWarrantyIds・removeLinkIds だけです',
  )
  .refine(({ warranties = [], links = [], removeWarrantyIds = [], removeLinkIds = [] }) => {
    const isDistinct = (items: readonly { id?: string | undefined }[], removed: string[]) => {
      const ids = [...items.flatMap(({ id }) => id ?? []), ...removed];
      return new Set(ids).size === ids.length;
    };
    return isDistinct(warranties, removeWarrantyIds) && isDistinct(links, removeLinkIds);
  }, REPEATED);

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
