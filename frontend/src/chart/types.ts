// ==============================================================================
// chart/ 共享类型（重构 Step 1 建立；Step 2 追加数据行类型）
// 本文件只允许 type-only import，保持零运行时副作用
// ==============================================================================
import type { ThemeType } from "../themes";

/** 副图指标 id（= indicatorParams 的 key 前缀） */
export type SubIndicatorType =
  | "volume"
  | "macd"
  | "kdj"
  | "cvd"
  | "delta"
  | "squeeze"
  | "wyckoff";

/** 主图叠加开关集合（app.tsx 持有，KLineChart 只读） */
export interface OverlaysState {
  sma: boolean;
  kama: boolean;
  boll: boolean;
  avwap: boolean;
  smc: boolean;
  profitunity: boolean;
  fibstop: boolean;
  liquidity: boolean;
}

/** KLineChart 对外 props（app.tsx 零改动） */
export interface KLineChartProps {
  symbol: string;
  theme: ThemeType;
  subIndicators: SubIndicatorType[];
  overlays: OverlaysState;
  anchorDate?: string;
  isVpvrVisible: boolean;
  stockName?: string;
  indicatorParams: Record<string, string>;
  adjustType: "qfq" | "hfq" | "none";
  onSwitchSymbol?: (direction: "up" | "down") => void;
  onOpenParams?: (targetIndicator: string) => void;
}

/** 指标标题图例分段（refreshWatermarkText 组装，IndicatorTitlePrimitive 绘制） */
export type TitlePart = { text: string; color?: string; target?: string };
/** ⚙ 齿轮热区（IndicatorTitlePrimitive 绘制时产出，容器点击命中检测用） */
export type GearZone = {
  target: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

/** 信息面板行（WyckoffDashboardPrimitive 通用面板，WYCK/PFT/LIQ 三处复用） */
export type WyckoffDashRow = {
  label: string;
  value?: string;
  valueColor?: string;
  header?: boolean;
  divider?: boolean;
};
export type WyckoffDashColors = {
  bg: string;
  border: string;
  label: string;
  value: string;
  headerBg: string;
  headerText: string;
};
export type WyckoffDashPosition =
  | "top-right"
  | "top-left"
  | "bottom-right"
  | "bottom-left";

// —— Step 2 追加：数据行类型（useChartData / 计算链 / 组件共用）——

/** 后端 K 线行（合并前） */
export interface KlineRow {
  trade_date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  vol: number;
  turnover_rate?: number;
  [key: string]: unknown;
}
/** 后端指标行（合并前） */
export interface IndicatorRow {
  trade_date: string;
  [key: string]: unknown;
}
/** K线 + 指标合并后的图表数据行（useChartData 发布，组件与计算链消费） */
export type ChartDataRow = KlineRow;
