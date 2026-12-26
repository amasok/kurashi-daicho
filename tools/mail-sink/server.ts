// 手元の動作確認と画面のテストで、メールの代わりに受け取る。外には送らず、メモリにだけ置く。
// Worker がここに送るのは、APP_ENV が local のときだけ (identity/infrastructure/mailer.ts)。
//
//   GET /emails?to=<アドレス>   届いたメールを、古い順に返す: [{ to: [...], subject, text }]
import { createServer } from 'node:http';

const HOST = '127.0.0.1';
const PORT = 8791;
const MAX_EMAILS = 200;

interface Email {
  to: string[];
  subject: string;
  text: string;
}

const emails: Email[] = [];

createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://${HOST}`);
  if (url.pathname !== '/emails') {
    response.writeHead(404).end();
  } else if (request.method === 'POST') {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const email = JSON.parse(Buffer.concat(chunks).toString()) as Email;
      emails.push(email);
      if (emails.length > MAX_EMAILS) emails.shift();
      console.log(`${email.to.join()}\n${email.text}\n`);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"id":"local"}');
    });
  } else {
    const to = url.searchParams.get('to');
    response
      .writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify(emails.filter((email) => to === null || email.to.includes(to))));
  }
}).listen(PORT, HOST, () => {
  console.log(`メールの受け皿: http://${HOST}:${String(PORT)}/emails`);
});
