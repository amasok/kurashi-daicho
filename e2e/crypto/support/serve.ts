import { build } from 'vite';
import { type RecordingServer, start } from '../../room/support/server.ts';

/** page.ts を 1 つにまとめて、空の頁と一緒に配る */
export async function startCryptoPage(): Promise<RecordingServer> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    build: {
      write: false,
      lib: { entry: new URL('page.ts', import.meta.url).pathname, formats: ['es'] },
    },
  });
  const outputs = [result].flat().flatMap((bundle) => ('output' in bundle ? bundle.output : []));
  const script = outputs.find((output) => output.type === 'chunk');
  if (!script) throw new Error('ビルドがない');
  return start(
    {},
    {
      '/': ['text/html', '<!doctype html><title>鍵</title>'],
      '/page.js': ['text/javascript', script.code],
    },
  );
}
