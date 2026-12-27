/**
 * 通知を送った結果
 * - `sent`: 通知のサービスが受け取った
 * - `gone`: 宛先がもうない。消してよい
 * - `retry`: 混んでいる、止まっている、時間切れ。後で送り直す
 * - `refused`: 要求か署名が断られた。鍵の設定まちがいのこともある
 */
export type PushOutcome = 'sent' | 'gone' | 'retry' | 'refused';

export interface PushSender {
  /** 中身のない通知を 1 つ送る。失敗しても例外にしない */
  readonly send: (endpoint: string) => Promise<PushOutcome>;
}
