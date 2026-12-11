// src/chart/indicators/profitunity/runner.ts —— 4/6b：hook 编排（返回面 v5：六字段）
// 镜像 wyckoff/runner.ts 结构：各产物独立 memo + 返回对象整体 memo。
// ⑥ 三规则：rows 按值传入；compute 直连 analysis 不经 adapter；active 仅门控视图产物、计算无条件执行。
// 与 WYCKOFF 的两点保真差异：active 由调用方传入（PFT 真值是 overlays.profitunity，非 subIndicators）；
// 无 dashColors（PFT_DASH_COLORS 是 palette 静态常量，组件直接 import）。
// zone 修正：组件 effect 门控是 on && zone_bars（KLineChart 2107），active 进 zone memo。
import { useMemo } from "react";
import { computeProfitunity } from "../../../analysis/profitunity";
import type { ChartDataRow } from "../../types";
import { buildPftBars, parsePftIndicatorParams } from "./adapter";
import {
  buildPftDraw,
  buildPftZone,
  buildPftDashRows,
  isPftDashShown,
  getPftDashPos,
  getPftDashFontPx,
} from "./view";

export interface UseProfitunityArgs {
  rows: ChartDataRow[];
  indicatorParams: Record<string, string>;
  /** 展示激活（组件传 overlays.profitunity）；仅门控视图产物，不门控计算 */
  active: boolean;
}

export const useProfitunity = ({ rows, indicatorParams, active }: UseProfitunityArgs) => {
  const pftParams = useMemo(() => parsePftIndicatorParams(indicatorParams), [indicatorParams]);
  const bars = useMemo(() => buildPftBars(rows), [rows]);
  const result = useMemo(() => computeProfitunity(bars, pftParams), [bars, pftParams]);

  // 门控组合镜像组件 effect（KLineChart 2107：on && zone_bars）
  const zone = useMemo(
    () =>
      buildPftZone(
        result,
        active && String(indicatorParams["profitunity_zone_bars"] ?? "on") === "on",
      ),
    [result, indicatorParams, active],
  );
  const draw = useMemo(
    () => buildPftDraw(result, pftParams, indicatorParams, active),
    [result, pftParams, indicatorParams, active],
  );
  const showDash = isPftDashShown(indicatorParams);
  const dashRows = useMemo(
    () => buildPftDashRows(result, indicatorParams, active, showDash),
    [result, indicatorParams, active, showDash],
  );
  const dashPos = useMemo(() => getPftDashPos(indicatorParams), [indicatorParams]);
  const dashFontPx = useMemo(() => getPftDashFontPx(indicatorParams), [indicatorParams]);

  return useMemo(
    () => ({ result, zone, draw, dashRows, dashPos, dashFontPx }),
    [result, zone, draw, dashRows, dashPos, dashFontPx],
  );
};
