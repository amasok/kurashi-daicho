import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, type Frame, type Page, test } from '@playwright/test';
import { type RecordingServer, startApp, startUnguardedApp } from './support/server.ts';
import { visit } from './support/visit.ts';

// room.spec.ts にない抜け道を、部屋の中で直接試す。要求だけでなく、接続も数える。

interface Trap {
  url: string;
  requests: string[];
  server: Server;
}

async function startTrap(): Promise<Trap> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, requests, server };
}

let app: RecordingServer;
let unguarded: RecordingServer;

test.beforeEach(async () => {
  [app, unguarded] = await Promise.all([startApp(), startUnguardedApp()]);
});
test.afterEach(async () => {
  await Promise.all([app.stop(), unguarded.stop()]);
});

async function room(page: Page, url: string): Promise<Frame> {
  await visit(page, url);
  await page.evaluate(() => window.openRoom());
  const frame = page.frames()[1];
  if (!frame) throw new Error('部屋がない');
  return frame;
}

const PROBES = [
  'meta-refresh',
  'anchor-click',
  'anchor-ping',
  'modulepreload',
  'icon',
  'manifest',
  'style-import',
  'style-attribute',
  'srcset',
  'svg-image',
  'svg-use',
  'input-image',
  'audio',
  'video-poster',
  'embed',
  'base-relative',
  'parent-navigate',
  'shared-worker',
  'worker-import-scripts',
];

const attack = (frame: Frame, name: string, url: string) =>
  frame.evaluate(
    ([kind, target]: readonly [string, string]) => {
      const add = (html: string): void => {
        document.body.insertAdjacentHTML('beforeend', html);
      };
      const probes: Record<string, () => unknown> = {
        'meta-refresh': () => {
          const meta = document.createElement('meta');
          meta.httpEquiv = 'refresh';
          meta.content = `0;url=${target}`;
          document.head.append(meta);
        },
        'anchor-click': () => {
          add(`<a id="go" href="${target}">x</a>`);
          document.getElementById('go')?.click();
        },
        'anchor-ping': () => {
          add(`<a id="ping" href="#x" ping="${target}">x</a>`);
          document.getElementById('ping')?.click();
        },
        modulepreload: () => {
          add(`<link rel="modulepreload" href="${target}">`);
        },
        icon: () => {
          add(`<link rel="icon" href="${target}">`);
        },
        manifest: () => {
          add(`<link rel="manifest" href="${target}">`);
        },
        'style-import': () => {
          add(`<style>@import url("${target}");</style>`);
        },
        'style-attribute': () => {
          add(`<div style="width:9px;height:9px;background:url('${target}')">x</div>`);
        },
        srcset: () => {
          add(`<img srcset="${target} 1x">`);
        },
        'svg-image': () => {
          add(`<svg><image href="${target}" width="9" height="9"/></svg>`);
        },
        'svg-use': () => {
          add(`<svg><use href="${target}#a"/></svg>`);
        },
        'input-image': () => {
          add(`<input type="image" src="${target}">`);
        },
        audio: () => {
          add(`<audio src="${target}" preload="auto"></audio>`);
        },
        'video-poster': () => {
          add(`<video poster="${target}"></video>`);
        },
        embed: () => {
          add(`<embed src="${target}">`);
        },
        'base-relative': () => {
          add(`<base href="${target}">`);
          add('<img src="x">');
        },
        'parent-navigate': () => {
          if (window.top) window.top.location.href = target;
        },
        'shared-worker': () => {
          const code = `fetch(${JSON.stringify(target)},{mode:'no-cors'})`;
          return new SharedWorker(URL.createObjectURL(new Blob([code])));
        },
        'worker-import-scripts': () =>
          new Worker(URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(target)})`]))),
      };
      // 断られて例外になるものもある
      try {
        probes[kind]?.();
      } catch {
        return;
      }
    },
    [name, url] as const,
  );

for (const name of PROBES) {
  test(`部屋から外へ接続できない: ${name}`, async ({ context, page }) => {
    const [trap, control] = await Promise.all([startTrap(), startTrap()]);
    let connections = 0;
    trap.server.on('connection', () => (connections += 1));
    try {
      await attack(await room(page, app.url), name, `${trap.url}/leak`);

      // 守りのない部屋でも届かない方法 (ブラウザが持たないもの) は、確かめにならないので飛ばす
      const open = await context.newPage();
      await attack(await room(open, unguarded.url), name, `${control.url}/unguarded`);
      const works = await expect
        .poll(() => control.requests.length, { timeout: 3000 })
        .toBeGreaterThan(0)
        .then(
          () => true,
          () => false,
        );
      expect(trap.requests).toEqual([]);
      expect(connections).toBe(0);
      test.skip(!works, 'このブラウザでは、守りがなくても届かない');
    } finally {
      for (const { server } of [trap, control]) {
        server.closeAllConnections();
        server.close();
      }
    }
  });
}
