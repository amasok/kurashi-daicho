import type { ReactNode } from 'react';

// 絵と印。どれも飾りなので、読み上げない

const ICONS = {
  back: <path d="M15 5l-7 7 7 7" />,
  mail: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M4 8l8 6 8-6" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c1-9 15-9 16 0" />
    </>
  ),
  key: (
    <>
      <circle cx="8" cy="12" r="4" />
      <path d="M12 12h9M18 12v4" />
    </>
  ),
  add: <path d="M12 5v14M5 12h14" />,
  check: <path d="M5 12l5 5 9-10" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  share: <path d="M8 10H6v11h12V10h-2M12 15V3M8 7l4-4 4 4" />,
  forward: <path d="M9 5l7 7-7 7" />,
  yen: <path d="M6 4l6 8 6-8M12 12v8M7 13h10M7 17h10" />,
  hidden: (
    <>
      <path d="M3 12c5-8 13-8 18 0-5 8-13 8-18 0z" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M4 4l16 16" />
    </>
  ),
  list: <path d="M5 6h14M5 12h14M5 18h14" />,
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
  device: (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2" />
      <path d="M11 18h2" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16M9 3v4M15 3v4" />
    </>
  ),
  trash: <path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5" />,
  agent: (
    <>
      <path d="M5 6h14v10h-7l-4 4v-4H5z" />
      <path d="M9 11h.01M15 11h.01" />
    </>
  ),
  offline: (
    <path d="M4 4l16 16M8 9a8 8 0 0 0-3 2M12 8a10 10 0 0 1 7 3M9 14a4 4 0 0 1 5 0M12 18h.01" />
  ),
  link: <path d="M5 12a10 10 0 0 1 14 0M8 15.5a5.5 5.5 0 0 1 8 0M12 19h.01" />,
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

const PICTURES = {
  riceCooker: (
    <>
      <path className="picture-body" d="M20 46h80v32a14 14 0 0 1-14 14H34a14 14 0 0 1-14-14z" />
      <path className="picture-accent" d="M20 46c0-18 16-27 40-27s40 9 40 27z" />
      <path d="M50 19c0-6 20-6 20 0" />
      <path d="M12 50h8M100 50h8" />
      <rect className="picture-body" x="42" y="57" width="36" height="14" rx="3" />
      <path d="M48 64h12M42 80h8M56 80h8M70 80h8" />
    </>
  ),
  washer: (
    <>
      <rect className="picture-body" x="24" y="10" width="72" height="88" rx="6" />
      <path d="M24 28h72" />
      <circle className="picture-body" cx="60" cy="62" r="25" />
      <circle className="picture-accent" cx="60" cy="62" r="17" />
      <path d="M46 64c6-6 10 5 15 0s9 2 13-1" />
      <path d="M32 19h16" />
      <circle cx="84" cy="19" r="4" />
      <path d="M32 98v4M88 98v4" />
    </>
  ),
  humidifier: (
    <>
      <path className="picture-body" d="M38 46h44l8 48a5 5 0 0 1-5 6H35a5 5 0 0 1-5-6z" />
      <path className="picture-accent" d="M34 72h52l4 22a5 5 0 0 1-5 6H35a5 5 0 0 1-5-6z" />
      <path d="M50 46v-6h20v6" />
      <path d="M54 32c-6-6 5-10 0-18M66 32c-6-6 5-10 0-18" />
      <circle cx="60" cy="59" r="4" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export function Picture({ name, width }: { name: keyof typeof PICTURES; width: number }) {
  return (
    <svg
      aria-hidden="true"
      className="picture"
      width={width}
      height={Math.round((width * 110) / 120)}
      viewBox="0 0 120 110"
    >
      {PICTURES[name]}
    </svg>
  );
}
