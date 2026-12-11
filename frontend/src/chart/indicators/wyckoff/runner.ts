// ==============================================================================
// chart/indicators/wyckoff/runner.ts —— Wyckoff 链 hook（重构 Step 3）
// —— rows 以【值】传入（非 ref）：chart/ 严格层启用 react-hooks/refs，渲染期不得读
//    ref.current；数据层每次发布更换数组 identity，memo 触发时机与原 dataVersion 依赖一致
// —— 计算无条件执行（与原实现一致）：active 仅门控 draw / columns / dashRows 三个视图产物
// —— result 一并返回：组件侧仍需镜像到 wyckoffResultRef 供图例（refreshWatermarkText）读取
// ==============================================================================
import { useMemo } from "react";
import { computeWyckoffWave } from "../../../analysis/wyckoffWave";
import type { WyckoffResult } from "../../../analysis/wyckoffWave";
import type { ThemeType } from "../../../themes";
import type {
  ChartDataRow,
  WyckoffDashRow,
  WyckoffDashColors,
  WyckoffDashPosition,
} from "../../types";
import type { WyckoffDrawData } from "../../overlays/wyckoff/WyckoffChartPrimitive";
import { buildWyckoffBars, buildWyckoffComputeParams } from "./adapter";
import {
  buildWyckoffColumns,
  buildWyckoffDraw,
  buildWyckoffDashRows,
  buildWyckoffDashColors,
  getWyckoffDashPos,
  getWyckoffDashFontPx,
  isWyckoffDashShown,
} from "./view";
import type { WyckoffColumnPoint } from "./view";

export type UseWyckoffChainArgs = {
  rows: ChartDataRow[];
  indicatorParams: Record<string, string>;
  /** = subIndicators.includes("wyckoff") */
  active: boolean;
  theme: ThemeType;
};

export type WyckoffChainResult = {
  result: WyckoffResult;
  draw: WyckoffDrawData;
  columns: WyckoffColumnPoint[];
  dashRows: WyckoffDashRow[];
  dashColors: WyckoffDashColors;
  dashPos: WyckoffDashPosition;
  dashFontPx: number;
};

export function useWyckoffChain(args: UseWyckoffChainArgs): WyckoffChainResult {
  const bars = useMemo(() => buildWyckoffBars(args.rows), [args.rows]);
  const computeParams = useMemo(
    () => buildWyckoffComputeParams(args.indicatorParams),
    [args.indicatorParams],
  );
  const result = useMemo(
    () => computeWyckoffWave(bars, computeParams),
    [bars, computeParams],
  );
  const draw = useMemo(
    () => buildWyckoffDraw(result, args.indicatorParams, args.active),
    [result, args.indicatorParams, args.active],
  );
  const columns = useMemo(
    () =>
      buildWyckoffColumns(result, args.rows, args.indicatorParams, args.active),
    [result, args.rows, args.indicatorParams, args.active],
  );
  const dashRows = useMemo(
    () =>
      buildWyckoffDashRows(
        result,
        args.indicatorParams,
        args.active,
        isWyckoffDashShown(args.indicatorParams),
      ),
    [result, args.indicatorParams, args.active],
  );
  const dashColors = useMemo(
    () => buildWyckoffDashColors(args.theme),
    [args.theme],
  );
  const dashPos = useMemo(
    () => getWyckoffDashPos(args.indicatorParams),
    [args.indicatorParams],
  );
  const dashFontPx = useMemo(
    () => getWyckoffDashFontPx(args.indicatorParams),
    [args.indicatorParams],
  );
  return useMemo(
    () => ({
      result,
      draw,
      columns,
      dashRows,
      dashColors,
      dashPos,
      dashFontPx,
    }),
    [result, draw, columns, dashRows, dashColors, dashPos, dashFontPx],
  );
}
