// アプリと部屋のやりとりの形。どちらも、はじめに渡した口 (MessagePort) だけを通る

/** 1 度に 1 つだけ頼む */
export type RoomRequest =
  | { type: 'open'; bytes: Uint8Array }
  /** width は描く絵の横の画素数。大きすぎるときは、部屋が縮める */
  | { type: 'draw'; page: number; width: number };

/** 頼まれたファイル。一覧にないものは null */
export interface RoomFile {
  type: 'file';
  name: string;
  bytes: Uint8Array | null;
}

/** 部屋が返すはずのもの。アプリは、answers.ts で形を確かめてから使う */
export type RoomAnswer =
  | { type: 'opened'; pages: number }
  | {
      type: 'drawn';
      image: ImageBitmap;
      links: { url: string; box: [x: number, y: number, width: number, height: number] }[];
      /** 大きすぎるか壊れていて、出せなかった画像がある */
      incomplete: boolean;
    }
  | { type: 'failed'; reason: 'not-pdf' | 'password' | 'broken' }
  /** 文字の対応表・フォント・WebAssembly を、名前で頼む */
  | { type: 'need'; name: string };
