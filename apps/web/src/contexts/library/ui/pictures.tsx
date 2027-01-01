import {
  type Asset,
  isCrypto,
  isDollar,
  isGold,
  keepsBalance,
  type Kind,
} from '@torisetsu/domain/library';
import type { ReactNode } from 'react';
import { IconFrame } from '../../../shared/parts.tsx';

// 絵と印。どれも飾りなので、読み上げない。
// 入口と設定の分は identity にある。コンテキストの間で分け合う部品は、shared/ にあるものだけ

const ICONS = {
  back: <path d="M15 5l-7 7 7 7" />,
  forward: <path d="M9 5l7 7-7 7" />,
  add: <path d="M12 5v14M5 12h14" />,
  camera: (
    <>
      <path d="M4 8h4l2-3h4l2 3h4v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  download: <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />,
  offline: (
    <path d="M4 4l16 16M8 9a8 8 0 0 0-3 2M12 8a10 10 0 0 1 7 3M9 14a4 4 0 0 1 5 0M12 18h.01" />
  ),
  document: (
    <>
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4M9 12h6M9 16h6" />
    </>
  ),
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1" />
      <path d="M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1" />
    </>
  ),
  image: (
    <>
      <path d="M4 5h16v14H4z" />
      <path d="M4 16l5-5 4 4 3-3 4 4" />
      <circle cx="15" cy="9" r="1" />
    </>
  ),
  bell: <path d="M6 17V11a6 6 0 0 1 12 0v6l2 1H4zM10 21h4" />,
  fuel: (
    <>
      <path d="M5 20V6a2 2 0 0 1 2-2h5a2 2 0 0 1 2 2v14M3 20h13M8 8h3v3H8z" />
      <path d="M14 12h2v5a2 2 0 0 0 4 0V9l-3-3" />
    </>
  ),
  tool: (
    <path d="M14.5 6.5a4.5 4.5 0 0 0-5.9 5.9L4 17a2.1 2.1 0 0 0 3 3l4.6-4.6a4.5 4.5 0 0 0 5.9-5.9L15 12l-2.6-.4L12 9z" />
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="M16 16l4 4" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export const Icon = ({ name, size = 22 }: { name: keyof typeof ICONS; size?: number }) => (
  <IconFrame size={size}>{ICONS[name]}</IconFrame>
);

/** 名前の中の言葉から選ぶ。先にあるものから比べる */
const PICTURES: readonly (readonly [words: RegExp, picture: ReactNode])[] = [
  [
    /炊飯|炊はん|ジャー/,
    <>
      <path className="picture-body" d="M20 46h80v32a14 14 0 0 1-14 14H34a14 14 0 0 1-14-14z" />
      <path className="picture-accent" d="M20 46c0-18 16-27 40-27s40 9 40 27z" />
      <path d="M50 19c0-6 20-6 20 0" />
      <path d="M12 50h8M100 50h8" />
      <rect className="picture-body" x="42" y="57" width="36" height="14" rx="3" />
      <path d="M48 64h12M42 80h8M56 80h8M70 80h8" />
    </>,
  ],
  [
    /洗濯|乾燥機/,
    <>
      <rect className="picture-body" x="24" y="10" width="72" height="88" rx="6" />
      <path d="M24 28h72" />
      <circle className="picture-body" cx="60" cy="62" r="25" />
      <circle className="picture-accent" cx="60" cy="62" r="17" />
      <path d="M46 64c6-6 10 5 15 0s9 2 13-1" />
      <path d="M32 19h16" />
      <circle cx="84" cy="19" r="4" />
      <path d="M32 98v4M88 98v4" />
    </>,
  ],
  [
    /加湿/,
    <>
      <path className="picture-body" d="M38 46h44l8 48a5 5 0 0 1-5 6H35a5 5 0 0 1-5-6z" />
      <path className="picture-accent" d="M34 72h52l4 22a5 5 0 0 1-5 6H35a5 5 0 0 1-5-6z" />
      <path d="M50 46v-6h20v6" />
      <path d="M54 32c-6-6 5-10 0-18M66 32c-6-6 5-10 0-18" />
      <circle cx="60" cy="59" r="4" />
    </>,
  ],
  [
    /掃除|クリーナー/,
    <>
      <path className="picture-accent" d="M14 66v10c0 12 21 21 46 21s46-9 46-21V66" />
      <ellipse className="picture-body" cx="60" cy="66" rx="46" ry="22" />
      <ellipse cx="60" cy="61" rx="13" ry="6" />
      <path d="M82 74l8-3" />
      <path d="M8 38l8 6M60 28v9M112 38l-8 6" />
    </>,
  ],
  [
    /ドライヤー/,
    <>
      <path className="picture-body" d="M20 26h50a21 21 0 0 1 0 42H20z" />
      <path className="picture-accent" d="M20 26v42l-9 6V20z" />
      <circle cx="72" cy="47" r="11" />
      <path className="picture-body" d="M52 68l7 30h16l-5-30" />
      <path d="M62 78h6M67 98c0 8 12 8 14 2" />
    </>,
  ],
  [
    /ケトル|ポット/,
    <>
      <path className="picture-body" d="M36 26h44l8 58H28z" />
      <path className="picture-accent" d="M31 62h54l3 22H28z" />
      <path d="M40 26c0-10 36-10 36 0M36 34l-14-6 12 24M82 36c24-2 24 34 5 36M24 84h68v10H24z" />
    </>,
  ],
];

/** 製品のほかの種類で、名前の中の言葉から選ぶ */
const OTHER_PICTURES: readonly (readonly [words: RegExp, picture: ReactNode])[] = [
  [
    /給湯|ボイラー/,
    <>
      <rect className="picture-body" x="30" y="10" width="60" height="74" rx="6" />
      <path
        className="picture-accent"
        d="M60 34c12 12 14 18 14 24a14 14 0 0 1-28 0c0-6 6-8 6-14 4 2 6 4 8 8 2-6 2-12 0-18z"
      />
      <path d="M44 84v16M60 84v16M76 84v16M40 20h12" />
    </>,
  ],
  [
    /保険/,
    <>
      <path className="picture-body" d="M60 10l38 14v28c0 24-16 40-38 50-22-10-38-26-38-50V24z" />
      <path className="picture-accent" d="M60 26l24 9v18c0 15-9 26-24 33z" />
      <path d="M60 26v60" />
    </>,
  ],
  [
    /動画|音楽|配信/,
    <>
      <rect className="picture-body" x="12" y="20" width="96" height="62" rx="6" />
      <path className="picture-accent" d="M50 36l26 15-26 15z" />
      <path d="M42 96h36" />
    </>,
  ],
  [
    /パスポート|旅券/,
    <>
      <rect className="picture-accent" x="28" y="8" width="64" height="94" rx="6" />
      <circle className="picture-body" cx="60" cy="46" r="19" />
      <path d="M41 46h38M60 27c-11 10-11 28 0 38M60 27c11 10 11 28 0 38M46 82h28" />
    </>,
  ],
];

/** 種類ごとの、はじめの絵 */
const KIND_PICTURES: Partial<Record<Kind, ReactNode>> = {
  todo: (
    <>
      <path className="picture-body" d="M24 82V52a36 36 0 0 1 72 0v30l10 8H14z" />
      <path className="picture-accent" d="M24 66h72v16H24z" />
      <path d="M50 96a10 10 0 0 0 20 0M60 16V8" />
    </>
  ),
  car: (
    <>
      <path className="picture-body" d="M10 78V58l14-6 14-24h42l16 24 14 5v21z" />
      <path className="picture-accent" d="M32 52l10-17h15v17zM64 35h13l11 17H64z" />
      <circle className="picture-body" cx="34" cy="80" r="11" />
      <circle className="picture-body" cx="86" cy="80" r="11" />
      <path d="M10 66h8M103 66h7" />
    </>
  ),
  home: (
    <>
      <path className="picture-body" d="M26 48v50h68V48L60 20z" />
      <path className="picture-accent" d="M14 56l46-40 46 40-8 6-38-33-38 33z" />
      <path className="picture-body" d="M52 98V72h16v26" />
      <path d="M36 66h8v10h-8zM76 66h8v10h-8z" />
    </>
  ),
  asset: (
    <>
      <path className="picture-body" d="M16 98V44l26 14V44l26 14V20h36v78z" />
      <path className="picture-accent" d="M68 20h36v18H68z" />
      <path d="M28 74h10v10H28zM52 74h10v10H52zM80 52h12M80 66h12M80 80h12M8 98h104" />
    </>
  ),
  contract: (
    <>
      <path className="picture-body" d="M28 8h46l20 20v74H28z" />
      <path className="picture-accent" d="M74 8v20h20z" />
      <path d="M48 44l12 14 12-14M60 58v26M48 62h24M48 72h24" />
    </>
  ),
  person: (
    <>
      <rect className="picture-body" x="12" y="22" width="96" height="66" rx="8" />
      <rect className="picture-accent" x="22" y="34" width="30" height="42" rx="3" />
      <circle className="picture-body" cx="37" cy="49" r="7" />
      <path d="M26 74c2-14 20-14 22 0M62 40h34M62 54h34M62 68h20" />
    </>
  ),
  supply: (
    <>
      <path
        className="picture-body"
        d="M34 46c0-8 8-12 14-12h24c6 0 14 4 14 12v50a6 6 0 0 1-6 6H40a6 6 0 0 1-6-6z"
      />
      <path className="picture-accent" d="M34 58h52v28H34z" />
      <path className="picture-body" d="M50 34V22h20v12" />
      <path d="M46 22V12h28v10zM46 72h28" />
    </>
  ),
};

/** 金の延べ棒 */
const GOLD = (
  <>
    <path className="picture-accent" d="M10 88l10-34h80l10 34z" />
    <path className="picture-body" d="M20 54l12-20h56l12 20z" />
    <path d="M42 66h36M46 76h28" />
  </>
);

/** 暗号資産の、重ねたコイン */
const COIN = (
  <>
    <path className="picture-accent" d="M14 70v14a26 9 0 0 0 52 0V70z" />
    <ellipse className="picture-accent" cx="40" cy="70" rx="26" ry="9" />
    <circle className="picture-body" cx="74" cy="44" r="30" />
    <path d="M74 28l14 16-14 16-14-16z" />
  </>
);

/** 現金・預金と MMF の、通帳と硬貨 */
const bankbook = (sign: string) => (
  <>
    <rect className="picture-body" x="14" y="18" width="72" height="76" rx="6" />
    <path className="picture-accent" d="M14 34h72v14H14z" />
    <path d="M26 60h34M26 72h26" />
    <circle className="picture-accent" cx="86" cy="78" r="20" />
    <path d={sign} />
  </>
);
const YEN = 'M78 68l8 10 8-10M86 78v12M79 80h14';
const DOLLAR = 'M93 72c-2-3-12-4-13 1 0 6 13 4 13 10-1 6-12 5-14 1M86 65v26';

/** どれにも当てはまらないときの、箱 */
const BOX = (
  <>
    <path className="picture-body" d="M22 42l38-16 38 16v42L60 100 22 84z" />
    <path className="picture-accent" d="M22 42l38-16 38 16-38 16z" />
    <path d="M60 58v42M41 34l38 16v14" />
  </>
);

/** 種類と名前に合う絵 */
export function ProductPicture({
  name,
  kind = 'product',
  asset,
  width,
}: {
  name: string;
  kind?: Kind;
  /** 資産は、名前ではなく種類で選ぶ */
  asset?: Pick<Asset, 'type' | 'currency'> | undefined;
  width: number;
}) {
  // 「洗濯」のような製品の言葉は、契約や人の名前には当てはめない
  const pictures =
    kind === 'product'
      ? PICTURES
      : kind === 'home'
        ? [...PICTURES, ...OTHER_PICTURES]
        : kind === 'car' || kind === 'supply' || kind === 'asset' || kind === 'todo'
          ? []
          : OTHER_PICTURES;
  return (
    <svg
      aria-hidden="true"
      className="picture"
      width={width}
      height={Math.round((width * 110) / 120)}
      viewBox="0 0 120 110"
    >
      {kind === 'asset' && isGold(asset)
        ? GOLD
        : kind === 'asset' && isCrypto(asset)
          ? COIN
          : kind === 'asset' && keepsBalance(asset)
            ? bankbook(isDollar(asset) ? DOLLAR : YEN)
            : (pictures.find(([words]) => words.test(name))?.[1] ?? KIND_PICTURES[kind] ?? BOX)}
    </svg>
  );
}
