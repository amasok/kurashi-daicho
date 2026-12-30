import { Component, type ReactNode } from 'react';
import { BackBar, Heading } from './parts.tsx';

/**
 * どこを包むか
 * - `record`: 1 つの記録の画面
 * - `screen`: 戻る道のある、ほかの画面
 * - `top`: 期限・一覧・お金の並び
 * - `settings`: 設定から先の画面
 * - `library`: 記録の画面のすべて。横に並べる前の計算で失敗したとき
 * - `app`: アプリのすべて
 */
type Place = 'record' | 'screen' | 'top' | 'settings' | 'library' | 'app';

const RELOAD = '「読み直す」を押すと、アプリが新しくなって、開けることがあります。';
const OTHERS = 'メニューのほかの画面は使えます。';
const TEXTS: Record<Place, { readonly title: string; readonly text: string }> = {
  record: {
    title: 'この記録を開けませんでした',
    text: '記録は消えていません。戻ると、ほかの記録は使えます。',
  },
  screen: {
    title: 'この画面を開けませんでした',
    text: '記録は消えていません。戻ると、ほかの記録は使えます。',
  },
  top: {
    title: 'この画面を開けませんでした',
    text: `記録は消えていません。${OTHERS}${RELOAD}`,
  },
  settings: {
    title: '設定の画面を開けませんでした',
    text: `記録は消えていません。${OTHERS}${RELOAD}`,
  },
  library: {
    title: '記録の画面を開けませんでした',
    text: `記録は消えていません。設定は使えます。${RELOAD}`,
  },
  app: {
    title: 'アプリを開けませんでした',
    text: `保存した記録は消えていません。${RELOAD}`,
  },
};

interface Props {
  /** 変わったら、もう一度描く */
  readonly path: string;
  readonly place: Place;
  /** 戻る道。なければ、読み直すボタンを出す */
  readonly onBack?: () => void;
  /** 描けなかったときも出す、つながりなどの知らせ */
  readonly bars?: ReactNode;
  /** 描けなかったときだけ、読み直す前に伝えること */
  readonly note?: ReactNode;
  readonly children: ReactNode;
}
interface State {
  readonly path: string;
  readonly failed: boolean;
}

/**
 * 描く途中で例外が出ても、アプリ全体は消さず、戻る道を残す。細工した記録や、壊れた記録のため。
 * 例外には記録の中身が入りうるので、受け取らず、どこにも送らない
 */
export class ScreenBoundary extends Component<Props, State> {
  override state: State = { path: this.props.path, failed: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps({ path }: Props, state: State): State | null {
    return path === state.path ? null : { path, failed: false };
  }

  override render(): ReactNode {
    const { place, onBack, bars, note, children } = this.props;
    if (!this.state.failed) return children;
    const { title, text } = TEXTS[place];
    // 並びは、もう main か section の中にある
    const Column = place === 'top' ? 'div' : 'main';
    return (
      <>
        {bars}
        {onBack && <BackBar onBack={onBack} />}
        <Column className="column screen">
          {/* 並びは、入力している画面の横にも出る。フォーカスを奪わない */}
          {place === 'top' ? <h1 className="heading">{title}</h1> : <Heading>{title}</Heading>}
          <p className="text">{text}</p>
          {note}
          {!onBack && (
            <button
              type="button"
              className="button"
              onClick={() => {
                window.location.reload();
              }}
            >
              読み直す
            </button>
          )}
        </Column>
      </>
    );
  }
}
