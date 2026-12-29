import type { Quote } from '@torisetsu/domain/library';
import type { TradeMark } from '../application/trade-input.ts';
import { LineChart } from './car-chart.tsx';
import { priceText } from './messages.ts';
import './car-log.css';

export interface AssetChartProps {
  readonly title: string;
  /** 古い順 */
  readonly quotes: readonly Quote[];
  /** 買った日と、売った日 */
  readonly marks?: readonly TradeMark[];
}

/** 値段の移り変わり。値段を入れた日だけを、点にする。同じ中身の表は、画面の「値段の記録」にある */
export const AssetChart = ({ title, quotes, marks }: AssetChartProps) => (
  <LineChart
    title="値段の移り変わり（円）"
    points={quotes.map(({ on, price }) => ({ id: on, on, value: price }))}
    textOf={priceText}
    head={title}
    marks={marks}
    // 何年もの間には、何倍にもなる
    keepsAll
  />
);
