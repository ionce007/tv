// ==============================================================================
// chart/indicators/smc/adapter.ts —— SMC 计算链（重构 Step 3：自 KLineChart 迁入）
// —— 职责：ChartDataRow[] + indicatorParams → 计算参数 / bars / 染色门控（纯计算，无 React）
// —— 迁移保真：参数解析与 bar 映射与原 KLineChart 内联实现逐行等价
//  渲染裁决（Step 6 后核正）：实际渲染链 = KLineChart 内 SmcDrawPrimitive（useSmcChain  buildSmcDraw  updateData）；休眠平行件 SMCOverlay.tsx 已删除（死文件清理）
//    原 KLineChart 内 SmcDrawPrimitive 绘制轨退役，本链只保留 K 线染色数据源
// ==============================================================================
import { computeSMC } from "../../../analysis/smc";
import type { SmcBar, SmcResult } from "../../../analysis/smc";
import type { ChartDataRow } from "../../types";

/** computeSMC 的参数类型（从实现签名派生，避免复制类型定义产生漂移） */
export type SmcComputeParams = Parameters<typeof computeSMC>[1];

/** indicatorParams → 计算参数（原 smcComputeParams useMemo 体，逐行等价） */
export function buildSmcComputeParams(
  indicatorParams: Record<string, string>,
): SmcComputeParams {
  return {
    swingsLength: Math.max(
      10,
      Number(indicatorParams.smc_swings_length ?? 50) || 50,
    ),
    confluenceFilter: indicatorParams.smc_confluence === "on",
    obFilter: (String(indicatorParams.smc_ob_filter ?? "ATR") === "累计平均波幅"
      ? "cmr"
      : "atr") as "cmr" | "atr",
    obMitigation: (String(
      indicatorParams.smc_ob_mitigation ?? "最高/最低价",
    ) === "收盘价"
      ? "close"
      : "hl") as "close" | "hl",
    eqLength: Math.max(1, Number(indicatorParams.smc_eq_length ?? 3) || 3),
    eqThreshold: Number(indicatorParams.smc_eq_threshold ?? 0.1),
    fvgAutoThreshold: indicatorParams.smc_fvg_auto_threshold !== "off",
  };
}

/** 图表数据行 → SMC 计算用 bar（原 smcBars useMemo 体，逐行等价） */
export function buildSmcBars(rows: ChartDataRow[]): SmcBar[] {
  return rows.map((d) => ({
    time: Math.floor(
      Date.parse(`${String(d.trade_date).substring(0, 10)}T00:00:00Z`) / 1000,
    ),
    open: Number(d.open) || 0,
    high: Number(d.high) || 0,
    low: Number(d.low) || 0,
    close: Number(d.close) || 0,
  }));
}

/** K 线染色门控（原 smcBias effect 体内联判断，逐行等价） */
export function gateSmcBias(
  result: SmcResult,
  enabled: boolean,
  indicatorParams: Record<string, string>,
): Int8Array | null {
  return enabled &&
    String(indicatorParams["smc_color_candles"] ?? "off") === "on"
    ? result.candleBias
    : null;
}
