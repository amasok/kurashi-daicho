/**
 * 部屋の HTML。URL で読まずに srcdoc に入れる (docs/stage-3.md の「ファイルを開く」)。
 *
 * アプリの CSP を引き継ぐうえに、部屋だけの厳しいものを足す。通信は 1 つも許さない。
 */
export function roomHtml(code: string, hash: string): string {
  const policy = `default-src 'none'; script-src '${hash}' 'wasm-unsafe-eval'; worker-src blob:`;
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><body><script type="module">${code}</script>`;
}
