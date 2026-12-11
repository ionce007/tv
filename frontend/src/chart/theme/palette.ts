// ==============================================================================
// chart/theme/palette.ts —— 全部配色/尺寸常量（从 KLineChart.tsx 原样外移）
// ==============================================================================
import type { WyckoffDashColors } from "../types";

// —— 副图 / 均线 ——
export const VOL_MA_COLORS = ["#ffeb3b", "#26c6da", "#e040fb"];
export const VOL_MA_DEFAULT = "5,10,20";
export const SMA_COLORS = ["orange", "cyan", "#e040fb", "#7e57c2"];
export const KAMA_COLORS = ["#ff9800", "#26c6da", "#ba68c8", "#fff176"];

// —— AVWAP ——
export const AVWAP_BULL = "#089981";
export const AVWAP_BEAR = "#f23645";
export const AVWAP_NEUTRAL = "#787b86";
export const AVWAP_BANDS_COLOR = "#787b86";

// —— SMC ——
export const SMC_BULL = "#089981";
export const SMC_BEAR = "#f23645";
export const SMC_MONO_BULL = "#b2b5be";
export const SMC_MONO_BEAR = "#5d606b";
export const SMC_MTF_BLUE = "#2157f3";
export const SMC_INTERNAL_OB_BULL = "rgba(49,121,245,0.20)";
export const SMC_INTERNAL_OB_BEAR = "rgba(247,124,128,0.20)";
export const SMC_SWING_OB_BULL = "rgba(24,72,204,0.20)";
export const SMC_SWING_OB_BEAR = "rgba(178,40,51,0.20)";
export const SMC_FVG_BULL = "rgba(0,255,104,0.30)";
export const SMC_FVG_BEAR = "rgba(255,0,8,0.30)";
export const SMC_SIZE_MAP: Record<string, number> = {
  极小: 10,
  小: 11,
  普通: 12,
};
export const smcKindText = (kind: string): string =>
  kind === "BOS" ? "结构破坏" : kind === "CHoCH" ? "性质转变" : kind;

// —— Wyckoff ——
export const WYCKOFF_LABEL_SIZE_MAP: Record<string, number> = {
  极小: 10,
  小: 11,
  普通: 12,
};
export const WYCKOFF_DASH_SIZE_MAP: Record<string, number> = {
  极小: 9,
  小: 10,
  普通: 12,
};
export const WYCKOFF_DASH_POS_MAP: Record<string, string> = {
  右上: "top-right",
  左上: "top-left",
  右下: "bottom-right",
  左下: "bottom-left",
};

// —— Profitunity 信息面板固定配色（Pine DASH_* 调色板） ——
export const PFT_DASH_COLORS: WyckoffDashColors = {
  bg: "#161616",
  border: "#2e2e2e",
  label: "#808080",
  value: "#dbdbdb",
  headerBg: "rgba(128,128,128,0.12)",
  headerText: "#dbdbdb",
};

// —— LIQ：气泡尺寸名 → 半径 ——
export const LQD_BUBBLE_RADIUS: Record<string, number> = {
  极小: 4,
  小: 6,
  普通: 9,
  大: 12,
  特大: 16,
};
