// src/chart/indicators/profitunity/adapter.ts —— 定稿（4/6a）：rows→bars 映射 + indicatorParams→ProfitunityParams 直转
// v1 的 toPftBars/PftUiParams/parsePftParams/computePft 已退役：参数无 snake 中间层（组件 1847–1877 直转）；
// compute 由 runner 直连 analysis（镜像 wyckoff/runner.ts）。
import type { ChartDataRow } from "../../types";
import type { ProfitunityParams } from "../../../analysis/profitunity";

/** rows → 计算用 bar 数组。逐字段等价组件 pftBars memo（KLineChart 1838–1846）：Number 强转 + || 0 兜底；volume 取 d.vol */
export const buildPftBars = (rows: ChartDataRow[]) =>
  rows.map((d) => ({
    open: Number(d.open) || 0,
    high: Number(d.high) || 0,
    low: Number(d.low) || 0,
    close: Number(d.close) || 0,
    volume: Number(d.vol) || 0,
  }));

/** indicatorParams(string) → ProfitunityParams。逐行等价组件 pftParams memo（KLineChart 1847–1877）：
 *  intOr = floor + isFinite && >= 0（负数/NaN 回默认值，非钳制）；angulation 外层 max(0, ·)。
 *  成员序对齐接口声明序（analysis/profitunity.ts 25–36）。 */
export const parsePftIndicatorParams = (indicatorParams: Record<string, string>): ProfitunityParams => {
  const P = (k: string, d: string): string => String(indicatorParams[k] ?? d);
  const intOr = (v: string, d: number): number => {
    const x = Math.floor(Number(v));
    return Number.isFinite(x) && x >= 0 ? x : d;
  };
  const fltOr = (v: string, d: number): number => {
    const x = Number(v);
    return Number.isFinite(x) ? x : d;
  };
  const side = P("profitunity_side", "双向");
  return {
    jawLen: intOr(P("profitunity_jaw_len", "13"), 13),
    jawOff: intOr(P("profitunity_jaw_off", "8"), 8),
    teethLen: intOr(P("profitunity_teeth_len", "8"), 8),
    teethOff: intOr(P("profitunity_teeth_off", "5"), 5),
    lipsLen: intOr(P("profitunity_lips_len", "5"), 5),
    lipsOff: intOr(P("profitunity_lips_off", "3"), 3),
    side: side === "仅多" ? "long" : side === "关闭" ? "off" : "both",
    useWm1: P("profitunity_use_wm1", "on") === "on",
    angulation: Math.max(0, fltOr(P("profitunity_angulation", "1"), 1)),
    useWm2: P("profitunity_use_wm2", "on") === "on",
    useWm3: P("profitunity_use_wm3", "on") === "on",
    zoneFilter: P("profitunity_zone_filter", "on") === "on",
    exitMode: P("profitunity_exit_mode", "收盘穿越牙齿线") === "反向分形" ? "fractal" : "teeth",
  };
};
