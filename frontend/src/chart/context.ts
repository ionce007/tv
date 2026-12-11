// ==============================================================================
// chart/context.ts —— 三 Context 契约（重构 Step 2）
// —— ChartInstanceContext：本步即接线（ChartProvider → KLineChartInner / useChartData）
// —— ChartDataContext / ChartConfigContext：契约先行，Step 3（指标 runner 注册表）
//    与 Step 4（参数层）开始消费，本步只定义不接线
// ==============================================================================
import { createContext, useContext } from "react";
import type { RefObject } from "react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import type { ChartDataRow, OverlaysState } from "./types";
import type { ThemeType } from "../themes";

/** 图表实例（ChartProvider 创建/销毁；消费方只读，width 随 ResizeObserver 更新） */
export type ChartInstance = {
  chart: IChartApi;
  candleSeries: ISeriesApi<"Candlestick">;
  containerEl: HTMLDivElement;
  width: number;
};

export const ChartInstanceContext = createContext<ChartInstance | null>(null);

export function useChartInstance(): ChartInstance | null {
  return useContext(ChartInstanceContext);
}

// —— 以下为 Step 3+ 契约（本步不接线，勿在 Step 2 消费）——

export type ChartDataValue = {
  dataRef: RefObject<ChartDataRow[]>;
  dataVersion: number;
  loading: boolean;
  loadingHistory: boolean;
  loadHistory: () => Promise<void>;
};
export const ChartDataContext = createContext<ChartDataValue | null>(null);

export type ChartConfigValue = {
  paramsRef: RefObject<Record<string, string>>;
  overlaysRef: RefObject<OverlaysState>;
  themeRef: RefObject<ThemeType>;
};
export const ChartConfigContext = createContext<ChartConfigValue | null>(null);
