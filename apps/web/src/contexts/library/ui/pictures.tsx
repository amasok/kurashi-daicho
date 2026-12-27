import type { ReactNode } from 'react';

// 絵と印。どれも飾りなので、読み上げない。
// 入口と設定の分は identity にある。コンテキストの間では、画面の部品を分け合わない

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
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="M16 16l4 4" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export function Icon({ name, size = 22 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICONS[name]}
    </svg>
  );
}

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

/** どれにも当てはまらないときの、箱 */
const BOX = (
  <>
    <path className="picture-body" d="M22 42l38-16 38 16v42L60 100 22 84z" />
    <path className="picture-accent" d="M22 42l38-16 38 16-38 16z" />
    <path d="M60 58v42M41 34l38 16v14" />
  </>
);

/** 製品の名前に合う絵 */
export function ProductPicture({ name, width }: { name: string; width: number }) {
  return (
    <svg
      aria-hidden="true"
      className="picture"
      width={width}
      height={Math.round((width * 110) / 120)}
      viewBox="0 0 120 110"
    >
      {PICTURES.find(([words]) => words.test(name))?.[1] ?? BOX}
    </svg>
  );
}
