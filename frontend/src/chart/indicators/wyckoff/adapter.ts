// ==============================================================================
// chart/indicators/wyckoff/adapter.ts —— Wyckoff 链输入侧（重构 Step 3：自 KLineChart 迁入）
// —— 职责：ChartDataRow[] + indicatorParams → WyckoffBar[] / WyckoffComputeParams
// —— 迁移保真：与原 KLineChart 内联实现逐行等价；纯计算，无 React
// ==============================================================================
import type {
  WyckoffBar,
  WyckoffComputeParams,
} from "../../../analysis/wyckoffWave";
import type { ChartDataRow } from "../../types";

/** 图表数据行 → Wyckoff 计算用 bar（原 wyckoffBars useMemo 体，逐行等价） */
export function buildWyckoffBars(rows: ChartDataRow[]): WyckoffBar[] {
  return rows.map((d) => ({
    time: Math.floor(
      Date.parse(`${String(d.trade_date).substring(0, 10)}T00:00:00Z`) / 1000,
    ),
    open: Number(d.open) || 0,
    high: Number(d.high) || 0,
    low: Number(d.low) || 0,
    close: Number(d.close) || 0,
    volume: Number(d.vol) || 0,
  }));
}

/** indicatorParams → 计算参数（原 wyckoffComputeParams useMemo 体，逐行等价） */
export function buildWyckoffComputeParams(
  indicatorParams: Record<string, string>,
): WyckoffComputeParams {
  const numOr = (v: unknown, d: number) => {
    const x = Number(v);
    return Number.isFinite(x) ? x : d;
  };
  const modeStr = String(
    indicatorParams["wyckoff_threshold_mode"] ?? "ATR 倍数",
  );
  return {
    thresholdMode:
      modeStr === "百分比" ? "percent" : modeStr === "点数" ? "points" : "atr",
    atrMult: numOr(indicatorParams["wyckoff_atr_mult"], 2),
    atrLength: Math.max(
      1,
      Math.floor(numOr(indicatorParams["wyckoff_atr_length"], 14)),
    ),
    percentThreshold: numOr(indicatorParams["wyckoff_percent"], 1),
    pointsThreshold: numOr(indicatorParams["wyckoff_points"], 10),
    source:
      String(indicatorParams["wyckoff_source"] ?? "影线") === "收盘价"
        ? "close"
        : "wicks",
    tolerance: Math.max(0, numOr(indicatorParams["wyckoff_tolerance"], 0)),
  };
}
