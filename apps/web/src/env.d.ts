declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** アプリの名前。環境ごとのマニフェスト (public/) から、ビルドが入れる (vite.config.ts) */
  readonly APP_NAME: string;
}

/** PDF を描く部屋の部品。配るときの名前とハッシュは、ビルドで決まる (vite.config.ts) */
declare const __PDF_ROOM__: {
  readonly code: { readonly url: string; readonly integrity: string };
  readonly files: { readonly url: string; readonly integrity: string };
};
