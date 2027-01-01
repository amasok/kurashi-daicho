import { type AgentLoosening, countryName } from '@torisetsu/domain/agent';
import { type ReactNode, useState } from 'react';
import type { HouseholdChange } from '../application/ports.ts';
import type { KeyChange } from '../application/state.ts';
import type { ScreenProps } from './entry.tsx';
import { deviceName } from './messages.ts';
import { BackBar, Heading, ProblemText } from './parts.tsx';
import { RecoveryKeyForm, UnlockMethods } from './unlock.tsx';

/** 鍵を変える前に、何が起きるかを伝え、鍵を開いてもらう */
export function KeyUnlockScreen({ identity, view, state }: ScreenProps<'key-unlock'>) {
  const [method, setMethod] = useState<'recovery-key' | null>(null);
  if (method === 'recovery-key') {
    return (
      <RecoveryKeyForm
        state={state}
        onBack={() => {
          setMethod(null);
        }}
        onSubmit={(recoveryKey) => {
          void identity.keys.open({ recoveryKey });
        }}
      />
    );
  }
  const { title, heading, body } = describe(view.change, view.canUsePasskey);
  return (
    <>
      <BackBar
        title={title}
        onBack={() => {
          void identity.keys.leave();
        }}
      />
      <main className="column screen">
        <Heading>{heading}</Heading>
        {body}
        <UnlockMethods
          canUsePasskey={view.canUsePasskey}
          busy={state.busy}
          onPasskey={() => {
            void identity.keys.open('passkey');
          }}
          onRecoveryKey={() => {
            setMethod('recovery-key');
          }}
        />
        <ProblemText problem={state.problem} />
      </main>
    </>
  );
}

function describe(
  change: KeyChange,
  canUsePasskey: boolean,
): { title: string; heading: ReactNode; body: ReactNode } {
  switch (change.kind) {
    case 'add-passkey':
      return {
        title: 'パスキーを足す',
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: (
          <p className="text">
            新しいパスキーでも中身を開けるようにするには、おおもとの鍵が要ります。この鍵は端末に置いていないので、足すときだけ開きます。
          </p>
        ),
      };
    case 'remove-passkey':
      return {
        title: 'パスキーを消す',
        heading: (
          <>
            {deviceName(change.label)}の
            <br />
            パスキーを消す
          </>
        ),
        body: (
          <>
            <p className="text">
              このパスキーで始めたログインは、この端末もほかの端末も切れます。パスキーがなくなっても、メールのコードと復旧キーで入れます。
            </p>
            <p className="note">確かめるために、鍵を開いてください。開くと、すぐに消します。</p>
          </>
        ),
      };
    case 'replace-recovery-key':
      return {
        title: '復旧キーを作り直す',
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: (
          <p className="text">
            {canUsePasskey
              ? 'いまの復旧キーをなくしていたら、パスキーで開いてください。'
              : '作り直すには、いまの復旧キーが要ります。'}
            新しい復旧キーを控えて確かめるまでは、いまのものがそのまま使えます。
          </p>
        ),
      };
    case 'remove-device':
      return {
        title: '端末を外す',
        heading: (
          <>
            {deviceName(change.label)}を
            <br />
            外す
          </>
        ),
        body: (
          <>
            <p className="text">
              その端末のログインは、すぐに切れます。その端末にある鍵は、次につながったときに消えます。つながらない間は残ります。
            </p>
            <p className="note">確かめるために、鍵を開いてください。開くと、すぐに外します。</p>
          </>
        ),
      };
    case 'restore-account':
      return {
        title: 'アカウントを元に戻す',
        heading: (
          <>
            このアカウントに
            <br />
            戻す
          </>
        ),
        body: (
          <>
            <p className="text">
              メールアドレスを、このアカウントに戻します。作り直したほうは見ることだけができるようになり、30
              日後に消えます。
            </p>
            <p className="note">確かめるために、鍵を開いてください。開くと、すぐに戻します。</p>
          </>
        ),
      };
    case 'change-email':
      return {
        title: 'メールアドレスを変える',
        heading: (
          <>
            最後に、鍵を
            <br />
            開いてください
          </>
        ),
        body: (
          <>
            <p className="text">
              <strong className="email">{change.email}</strong>{' '}
              に変えます。製品、書類、パスキー、復旧キー、ほかの端末のログインは、そのまま使えます。前のアドレスではログインできなくなり、前のアドレスにも知らせを送ります。
            </p>
            <p className="aside">
              パスキーの一覧に出る名前は、端末によっては前のアドレスのままです。そのまま使えます。
            </p>
            <p className="note">確かめるために、鍵を開いてください。開くと、すぐに変えます。</p>
          </>
        ),
      };
    case 'add-person':
      return {
        title: '使える人を足す',
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: (
          <>
            <p className="text">
              <strong className="email">{change.email}</strong>{' '}
              の人が、このアプリに登録できるようにします。相手には、メールを送りません。
            </p>
            <p className="note">確かめるために、鍵を開いてください。開くと、すぐに足します。</p>
          </>
        ),
      };
    case 'approve-waiting':
      return {
        title: '使えるようにする',
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: (
          <>
            <p className="text">
              <strong className="email">{change.email}</strong>{' '}
              の人が、このアプリに登録できるようにします。本人に、メールで知らせます。
            </p>
            <p className="note">
              確かめるために、鍵を開いてください。開くと、すぐに使えるようにします。
            </p>
          </>
        ),
      };
    case 'withdraw':
      return {
        title: '退会する',
        heading: '退会する',
        body: (
          <>
            <p className="text">
              すべての端末がすぐに使えなくなり、30 日後に、製品も書類もすべて消えます。
              {change.unsent.length > 0 && 'まだ送っていない変更は、いま消えます。'}
            </p>
            <p className="note">確かめるために、鍵を開いてください。開くと、すぐに退会します。</p>
          </>
        ),
      };
    case 'connect-agent':
      return {
        title: 'エージェントをつなぐ',
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: (
          <p className="text">
            「{change.agent.name}
            」が製品の記録を開けるように、鍵を渡す文字列を作ります。開くと、すぐに作ります。
          </p>
        ),
      };
    case 'allow-agents':
      return {
        title: ALLOW_AGENTS.title,
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: <p className="text">{ALLOW_AGENTS.text}</p>,
      };
    case 'loosen-agent': {
      const { title, text } = loosenAgent(change.change);
      return {
        title,
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: (
          <p className="text">
            「{change.name}」{text}
          </p>
        ),
      };
    }
    case 'household':
      return {
        title: HOUSEHOLD[change.change.kind].title,
        heading: (
          <>
            先に、鍵を
            <br />
            開いてください
          </>
        ),
        body: <p className="text">{HOUSEHOLD[change.change.kind].text}</p>,
      };
    case 'end-other-sessions':
      return {
        title: 'ほかの端末をログアウト',
        heading: (
          <>
            ほかの端末を
            <br />
            すべてログアウト
          </>
        ),
        body: (
          <>
            <p className="text">
              いまのログインだけを残します。つないでいる AI
              のエージェントも、すべて止まります。覚えた端末は、メールのコードを入れると、また開けます。なくした端末は、設定の一覧から外してください。
            </p>
            <p className="note">
              確かめるために、鍵を開いてください。開くと、すぐにログアウトします。
            </p>
          </>
        ),
      };
  }
}

const ALLOW_AGENTS = {
  title: 'エージェントに使わせる',
  text: 'エージェントに使わせてよいかを決めるときは、鍵を開いて確かめます。開くと、すぐに許します。',
};

/** `text` は、エージェントの名前の後に続ける */
function loosenAgent(change: AgentLoosening): { readonly title: string; readonly text: string } {
  switch (change.change) {
    case 'resume':
      return {
        title: 'エージェントを再開する',
        text: 'が、また製品の記録を読めるようになります。設定し直しは要りません。開くと、すぐに再開します。',
      };
    case 'idle':
      return {
        title: '止まるまでの日数を変える',
        text: 'が止まるまでの日数を長くするときは、鍵を開いて確かめます。開くと、すぐに変えます。',
      };
    case 'assets':
      return {
        title: '資産を見せる範囲を広げる',
        text:
          change.scope === 'all'
            ? 'に、資産をすべて見せます。数・買値・持ち主・口座と、現金・預金と MMF の残高も読めるようになります。心当たりがなければ、戻ってください。開くと、すぐに変えます。'
            : 'が、資産の名前と値段を見て、値段などを更新できるようになります。数・買値・持ち主・口座と、現金・預金と MMF は見せません。心当たりがなければ、戻ってください。開くと、すぐに変えます。',
      };
    case 'allow-country':
      return {
        title: '使える国を増やす',
        text: `を、${countryName(change.country)}からも使えるようにします。心当たりがなければ、戻ってください。開くと、すぐに変えます。`,
      };
    case 'anywhere':
      return {
        title: 'どの国からでも使えるようにする',
        text: 'を、どの国からでも使えるようにします。文字列が漏れたときに、ほかの国の人にも使われます。開くと、すぐに変えます。',
      };
  }
}

const HOUSEHOLD: Record<HouseholdChange['kind'], { title: string; text: string }> = {
  create: {
    title: '保管庫を作る',
    text: '共有の保管庫のための鍵を、新しく作ります。開くと、すぐに保管庫を作ります。',
  },
  invite: {
    title: '人を招く',
    text: '招く人だけが開けるリンクを作ります。開くと、すぐにリンクを見せます。',
  },
  'invite-by-name': {
    title: '人を招く',
    text: '招く人だけが開けるように、保管庫の鍵を包みます。開くと、すぐに招きます。',
  },
  'open-invite': {
    title: '届いた招待',
    text: 'だれからの招待かは、鍵を開くと見られます。開いただけでは、まだ受けません。',
  },
  join: {
    title: '保管庫に参加する',
    text: '保管庫の鍵を受け取るための鍵を用意します。開くと、すぐに申し込みます。',
  },
  review: {
    title: '参加の申し込み',
    text: '申し込んだ人の名前は、鍵を開くと見られます。開いただけでは、まだ認めません。',
  },
  rotate: {
    title: '鍵を入れ替える',
    text: '新しい鍵を作り、残す人だけに渡します。開くと、すぐに入れ替えます。',
  },
  raise: {
    title: 'できることを変える',
    text: '「編集できる」にするには、鍵を開いて確かめます。開くと、すぐに変えます。',
  },
  'allow-agents': ALLOW_AGENTS,
  disband: {
    title: '保管庫をなくす',
    text: '保管庫をなくす前に、鍵を開いて確かめます。開くと、すぐになくします。',
  },
  'take-over': {
    title: 'オーナーを引き受ける',
    text: '引き受ける前に、鍵を開いて確かめます。開いても、まだ替わりません。いまのオーナーが替えると、あなたがオーナーになります。',
  },
  'hand-over': {
    title: 'オーナーを替える',
    text: '新しいオーナーを全員に伝えるために、鍵を開きます。開くと、すぐに替えます。',
  },
  'choose-successor': {
    title: 'あとを頼む人',
    text: '選んだことを、あなたの鍵で保管庫に書きます。開くと、すぐに変えます。オーナーは替わりません。',
  },
  'offer-takeover': {
    title: '引き継ぎを申し出る',
    text: '申し出る前に、鍵を開いて確かめます。開くと、すぐに申し出ます。まだオーナーは替わりません。',
  },
  'complete-takeover': {
    title: 'オーナーになる',
    text: 'オーナーが替わることを全員に伝えるために、鍵を開きます。開くと、すぐに替えます。',
  },
  open: {
    title: '共有の保管庫を開く',
    text: 'この端末では、はじめに 1 度だけ、パスキーか復旧キーが要ります。',
  },
};
