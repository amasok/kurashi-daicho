import { Component, type ReactNode } from 'react';
import { BackBar, Heading } from './parts.tsx';

interface Props {
  /** 変わったら、もう一度描く */
  readonly path: string;
  /** 1 つの記録の画面か */
  readonly isRecord: boolean;
  readonly onBack: () => void;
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
    const { isRecord, onBack, children } = this.props;
    if (!this.state.failed) return children;
    return (
      <>
        <BackBar onBack={onBack} />
        <main className="column screen">
          <Heading>この{isRecord ? '記録' : '画面'}を開けませんでした</Heading>
          <p className="text">記録は消えていません。戻ると、ほかの記録は使えます。</p>
        </main>
      </>
    );
  }
}
