// ==============================================================================
// chart/indicators/wyckoff/view.ts —— Wyckoff 链输出侧（重构 Step 3：自 KLineChart 迁入）
// —— 职责：WyckoffResult → 三个消费端的视图数据（纯计算，无 React）：
//    ① draw    → WyckoffChartPrimitive（zigzag 段 + 标签）
//    ② columns → 副图直方图 series 数据点
//    ③ dash*   → WyckoffDashboardPrimitive（面板行/配色/位置/字号）
// —— 迁移保真：与原 KLineChart 内联实现逐行等价；active = 副图开启
// ==============================================================================
import {
  formatAmount,
  formatChange,
  readTagOf,
  readTextOf,
  READ_OPPOSITION,
  READ_DRYING,
  READ_HARMONY,
  READ_EASE,
} from "../../../analysis/wyckoffWave";
import type { WyckoffResult } from "../../../analysis/wyckoffWave";
import { themes } from "../../../themes";
import type { ThemeType } from "../../../themes";
import type {
  ChartDataRow,
  WyckoffDashRow,
  WyckoffDashColors,
  WyckoffDashPosition,
} from "../../types";
import {
  WYCKOFF_LABEL_SIZE_MAP,
  WYCKOFF_DASH_SIZE_MAP,
  WYCKOFF_DASH_POS_MAP,
} from "../../theme/palette";
import { hexToRgba, safeColor } from "../../utils/color";
import type {
  WyckoffDrawData,
  WyckoffDrawSegment,
  WyckoffDrawLabel,
} from "../../overlays/wyckoff/WyckoffChartPrimitive";

/** 副图直方图数据点（time = YYYY-MM-DD） */
export type WyckoffColumnPoint = {
  time: string;
  value: number;
  color: string;
};

/** 副图直方图数据点（原推送 effect 内 columns 段，逐行等价；inactive 返回空） */
export function buildWyckoffColumns(
  result: WyckoffResult,
  rows: ChartDataRow[],
  indicatorParams: Record<string, string>,
  active: boolean,
): WyckoffColumnPoint[] {
  if (!active) return [];
  const bull = safeColor(
    String(indicatorParams["wyckoff_bull_color"] ?? ""),
    "#089981",
  );
  const bear = safeColor(
    String(indicatorParams["wyckoff_bear_color"] ?? ""),
    "#f23645",
  );
  const shade =
    String(indicatorParams["wyckoff_shade_columns"] ?? "on") === "on";
  const points: WyckoffColumnPoint[] = [];
  for (const c of result.columns) {
    const row = rows[c.idx];
    if (!row) continue;
    points.push({
      time: String(row.trade_date).substring(0, 10),
      value: c.volume,
      color: hexToRgba(
        c.dir === 1 ? bull : bear,
        shade ? 0.3 + 0.7 * c.intensity : 1,
      ),
    });
  }
  return points;
}

/** zigzag 绘制数据（原 wyckoffDraw useMemo 体，逐行等价） */
export function buildWyckoffDraw(
  result: WyckoffResult,
  indicatorParams: Record<string, string>,
  active: boolean,
): WyckoffDrawData {
  const empty: WyckoffDrawData = { segments: [], labels: [] };
  if (!active) return empty;
  const r = result;
  const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
  const bull = safeColor(P("wyckoff_bull_color", ""), "#089981");
  const bear = safeColor(P("wyckoff_bear_color", ""), "#f23645");
  const showZig = P("wyckoff_show_zigzag", "on") === "on";
  const showProv = P("wyckoff_show_provisional", "on") === "on";
  const showLabels = P("wyckoff_show_labels", "on") === "on";
  const fullDetail =
    P("wyckoff_label_detail", "成交量") === "成交量 + 推进幅度 + 时长";
  const tagReads = P("wyckoff_tag_reads", "on") === "on";
  const labelSize = WYCKOFF_LABEL_SIZE_MAP[P("wyckoff_label_size", "小")] ?? 11;
  const zigW = Math.max(
    1,
    Math.min(5, Math.floor(Number(P("wyckoff_zigzag_width", "2")) || 2)),
  );
  const segments: WyckoffDrawSegment[] = [];
  const labels: WyckoffDrawLabel[] = [];
  for (const w of r.completed) {
    const color = w.dir === 1 ? bull : bear;
    if (showZig) {
      segments.push({
        startIdx: w.startIdx,
        startPrice: w.startPrice,
        endIdx: w.endIdx,
        endPrice: w.endPrice,
        color,
        width: zigW,
        dotted: false,
      });
    }
    if (showLabels) {
      const lines: string[] = [formatAmount(w.volume)];
      if (fullDetail) {
        const pp =
          w.startPrice > 0
            ? ((w.endPrice - w.startPrice) / w.startPrice) * 100
            : null;
        lines.push(`${formatChange(pp)} · ${w.duration} 根`);
      }
      const tag = tagReads ? readTagOf(w.readCode) : "";
      if (tag) lines.push(tag);
      labels.push({
        idx: w.endIdx,
        price: w.endPrice,
        lines,
        color,
        size: labelSize,
        above: w.dir === 1,
        alpha: 1,
      });
    }
  }
  if (showProv && r.live) {
    const color = r.live.dir === 1 ? bull : bear;
    if (showZig) {
      segments.push({
        startIdx: r.live.startIdx,
        startPrice: r.live.startPrice,
        endIdx: r.live.extremeIdx,
        endPrice: r.live.extremePrice,
        color,
        width: 1,
        dotted: true,
      });
    }
    if (showLabels) {
      labels.push({
        idx: r.live.extremeIdx,
        price: r.live.extremePrice,
        lines: [formatAmount(r.live.volumeSoFar)],
        color,
        size: labelSize,
        above: r.live.dir === 1,
        alpha: 0.7,
      });
    }
  }
  return { segments, labels };
}

/** 信息面板显隐开关（原 wyckoffShowDash 派生，逐行等价） */
export function isWyckoffDashShown(
  indicatorParams: Record<string, string>,
): boolean {
  return String(indicatorParams["wyckoff_show_dash"] ?? "on") === "on";
}

/** 信息面板行（原 wyckoffDashRows useMemo 体，逐行等价） */
export function buildWyckoffDashRows(
  result: WyckoffResult,
  indicatorParams: Record<string, string>,
  active: boolean,
  showDash: boolean,
): WyckoffDashRow[] {
  if (!active || !showDash) return [];
  const r = result;
  const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
  const bull = safeColor(P("wyckoff_bull_color", ""), "#089981");
  const bear = safeColor(P("wyckoff_bear_color", ""), "#f23645");
  const mode = P("wyckoff_threshold_mode", "ATR 倍数");
  const thresholdModeText =
    mode === "百分比"
      ? `${P("wyckoff_percent", "1")}%`
      : mode === "点数"
        ? `${P("wyckoff_points", "10")} 点`
        : `${P("wyckoff_atr_mult", "2")} × ATR ${P("wyckoff_atr_length", "14")}`;
  const thr = r.thresholdValue != null ? ` ≈ ${r.thresholdValue.toFixed(2)}` : "";
  const rows: WyckoffDashRow[] = [
    {
      label: "波动与成交量",
      value: `反转阈值: ${thresholdModeText}${thr}`,
      header: true,
    },
  ];
  const readColor = (code: number, dir: 1 | -1): string | undefined => {
    if (code === READ_OPPOSITION || code === READ_DRYING)
      return dir === 1 ? bear : bull;
    if (code === READ_HARMONY || code === READ_EASE)
      return dir === 1 ? bull : bear;
    return undefined;
  };
  const live = r.live;
  if (live) {
    const dirColor = live.dir === 1 ? bull : bear;
    rows.push({
      label: "当前波动（进行中）",
      value: `${live.dir === 1 ? "多头波动" : "空头波动"} · ${live.duration} 根`,
      valueColor: dirColor,
    });
    rows.push({
      label: "成交量（截至当前）",
      value: formatAmount(live.volumeSoFar),
    });
    rows.push({
      label: "推进幅度",
      value: `${formatChange(live.progressPct)} (${live.progress.toFixed(2)})`,
    });
    rows.push({
      label: live.dir === 1 ? "对比前一段多头波动" : "对比前一段空头波动",
      value: `成交量 ${formatChange(r.liveVolumeChangePct)} / 推进幅度 ${formatChange(r.liveProgressChangePct)} / 时长 ${formatChange(r.liveDurationChangePct)}`,
    });
    rows.push({
      label: live.dir === 1 ? "对比上一段空头波动" : "对比上一段多头波动",
      value:
        r.oppositeRatio != null
          ? `成交量为其 ${r.oppositeRatio.toFixed(2)} 倍`
          : "-",
    });
    rows.push({
      label: "当前波动解读",
      value: readTextOf(r.liveReadCode),
      valueColor: readColor(r.liveReadCode, live.dir),
    });
  } else {
    rows.push(
      { label: "当前波动（进行中）", value: "-" },
      { label: "成交量（截至当前）", value: "-" },
      { label: "推进幅度", value: "-" },
      { label: "对比前一段波动", value: "-" },
      { label: "对比上一段反向波动", value: "-" },
      { label: "当前波动解读", value: "-" },
    );
  }
  const lw = r.lastWave;
  if (lw) {
    const tag = readTagOf(lw.readCode);
    rows.push({
      label: "上一段已完成波动",
      value: `${lw.dir === 1 ? "多头波动" : "空头波动"} · ${formatAmount(lw.volume)}${tag ? ` · ${tag}` : ""}`,
      valueColor: readColor(lw.readCode, lw.dir),
    });
  } else {
    rows.push({ label: "上一段已完成波动", value: "-" });
  }
  return rows;
}

/** 信息面板配色（原 wyckoffDashColors useMemo 体，逐行等价） */
export function buildWyckoffDashColors(theme: ThemeType): WyckoffDashColors {
  const c = themes[theme];
  return {
    bg: hexToRgba(c.background, 0.85),
    border: hexToRgba(c.textColor, 0.18),
    label: c.textColor,
    value: hexToRgba(c.textColor, 0.72),
    headerBg: "rgba(91,156,246,0.18)",
    headerText: c.textColor,
  };
}

/** 面板位置（原 wyckoffDashPos 派生，逐行等价） */
export function getWyckoffDashPos(
  indicatorParams: Record<string, string>,
): WyckoffDashPosition {
  return (WYCKOFF_DASH_POS_MAP[
    String(indicatorParams["wyckoff_dash_pos"] ?? "右上")
  ] ?? "top-right") as WyckoffDashPosition;
}

/** 面板字号（原 wyckoffDashFontPx 派生，逐行等价） */
export function getWyckoffDashFontPx(
  indicatorParams: Record<string, string>,
): number {
  return (
    WYCKOFF_DASH_SIZE_MAP[String(indicatorParams["wyckoff_dash_size"] ?? "小")] ??
    10
  );
}
