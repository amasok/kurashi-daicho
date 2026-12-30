/** ログに出した行から、レートを取れなかった行を除く。テストでは外に出ないので、片付けを動かすといつも出る */
export const withoutRates = (calls: readonly (readonly unknown[])[]) =>
  calls.filter(([event]) => event !== 'rate_refused');
