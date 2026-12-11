/* eslint-disable max-lines, max-lines-per-function, react-hooks/refs, react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */
import { useEffect, useMemo, useRef, useState } from "react";
import { themes } from "../themes";
import { computeLiquidityFlow, formatLqdVolume } from "../analysis/liquidityFlow";
import type { LqdBar, LqdParams, LqdResult } from "../analysis/liquidityFlow";
import { fetchTickDayDelta } from "../services/tickData";
import type { useChartInstance } from "./context";
import type { useChartData } from "./data/useChartData";
import type { WyckoffDashColors, KLineChartProps, WyckoffDashRow , WyckoffDashPosition } from "./types";
import { hexToRgba, safeColor } from "./utils/color";
import { WYCKOFF_DASH_SIZE_MAP, WYCKOFF_DASH_POS_MAP, LQD_BUBBLE_RADIUS } from "./theme/palette";
import { WyckoffDashboardPrimitive } from "./ui/dashboardPrimitive";
import { LiquidityChartPrimitive } from "./overlays/liquidity/LiquidityChartPrimitive";
import type { LqdDrawData, LqdRectEl, LqdLineEl, LqdVSegEl, LqdPolyEl, LqdCircleEl, LqdTagEl } from "./overlays/liquidity/LiquidityChartPrimitive";

// moved verbatim from KLineChart (stage-2): liquidity chain (bars/params/probe/draw/dash/push)
export function useLiquidity(props: {
  symbol: KLineChartProps["symbol"];
  overlays: KLineChartProps["overlays"];
  indicatorParams: KLineChartProps["indicatorParams"];
  loading: ReturnType<typeof useChartData>["loading"];
  dataVersion: ReturnType<typeof useChartData>["dataVersion"];
  dataRef: ReturnType<typeof useChartData>["dataRef"];
  chart: NonNullable<ReturnType<typeof useChartInstance>>["chart"] | null;
  theme: KLineChartProps["theme"];
}) {
  const {
    symbol,
    overlays,
    indicatorParams,
    loading,
    dataVersion,
    dataRef,
    chart,
    theme,
  } = props;

  const lqdPrimRef = useRef<LiquidityChartPrimitive | null>(null);
  const lqdDashPrimRef = useRef<WyckoffDashboardPrimitive | null>(null);
  const lqdResultRef = useRef<LqdResult | null>(null);

  // 逐笔 Delta 探测结果（null = 无逐笔数据，回落K线估算）
  const [tickDeltaMap, setTickDeltaMap] = useState<
    Map<string, { buy: number; sell: number }> | null
  >(null);

  // ============ 流动性结构与订单流 计算链 ============
  const lqdBars = useMemo<LqdBar[]>(() => {
    return dataRef.current.map((d) => ({
      date: String(d.trade_date).substring(0, 10),
      open: Number(d.open) || 0,
      high: Number(d.high) || 0,
      low: Number(d.low) || 0,
      close: Number(d.close) || 0,
      volume: Number(d.vol) || 0,
    }));
  }, [dataVersion]);
  const lqdParams = useMemo<LqdParams>(() => {
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const intOr = (v: string, d: number) => {
      const x = Math.floor(Number(v));
      return Number.isFinite(x) ? x : d;
    };
    const fltOr = (v: string, d: number) => {
      const x = Number(v);
      return Number.isFinite(x) ? x : d;
    };
    return {
      lookback: Math.max(50, intOr(P("liquidity_lookback", "300"), 300)),
      weighted: P("liquidity_weighted", "off") === "on",
      vaPercent: Math.min(
        100,
        Math.max(1, fltOr(P("liquidity_va_percent", "70"), 70)),
      ),
      smoothing: Math.min(
        10,
        Math.max(0, intOr(P("liquidity_smoothing", "3"), 3)),
      ),
      curveResolution: Math.min(
        10,
        Math.max(1, intOr(P("liquidity_curve_res", "2"), 2)),
      ),
      curvesOffset: Math.max(
        20,
        intOr(P("liquidity_curve_offset", "100"), 100),
      ),
      deltaEmaLen: Math.max(1, intOr(P("liquidity_delta_ema", "5"), 5)),
      volThreshold: Math.min(
        10,
        Math.max(0.5, fltOr(P("liquidity_vol_threshold", "2"), 2)),
      ),
    };
  }, [indicatorParams]);
  // 逐笔数据探测：挂载指标/数据变化/换股时尝试一次；接口不存在即回落K线估算
  // ★ 探测状态按股票记录：当前股票探测完成前不绘制 LIQ（消除「K线估算→逐笔」两段式闪变）
  const [tickProbe, setTickProbe] = useState<{
    symbol: string;
    settled: boolean;
  }>({ symbol: "", settled: false });
  const lqdProbeDone = tickProbe.symbol === symbol && tickProbe.settled;
  const lqdProbeDoneRef = useRef(false);
  lqdProbeDoneRef.current = lqdProbeDone; // 供闭包（图例）读取最新值

  const tickProbeKeyRef = useRef("");
  useEffect(() => {
    if (
      !overlays.liquidity ||
      !chart ||
      loading ||
      dataRef.current.length === 0
    )
      return;
    const first = String(dataRef.current[0].trade_date).substring(0, 10);
    const last = String(
      dataRef.current[dataRef.current.length - 1].trade_date,
    ).substring(0, 10);
    const key = `${symbol}|${first}|${last}`;
    if (tickProbeKeyRef.current === key) return; // ★ 同窗口（参数变化/同窗口重取）不重复请求
    tickProbeKeyRef.current = key;
    if (tickProbe.symbol !== symbol) {
      // ★ 换股：清空旧 map + 门控复位
      setTickDeltaMap(null);
      setTickProbe({ symbol, settled: false });
    }
    let cancelled = false;
    fetchTickDayDelta(symbol, first, last)
      .then((m) => {
        if (cancelled) return;
        setTickDeltaMap((prev) => {
          // ★ 合并而非清空：翻页不降级、不闪
          if (!m) return prev;
          const merged = new Map(prev ?? []);
          m.forEach((v, k) => merged.set(k, v));
          return merged;
        });
        setTickProbe({ symbol, settled: true });
      })
      .catch(() => {
        if (!cancelled) setTickProbe({ symbol, settled: true });
      });
    return () => {
      cancelled = true;
    };
    // tickProbe 仅用于换股判断，加入 deps 会造成探测循环，刻意省略
  }, [overlays.liquidity, chart, dataVersion, symbol, loading]);
  const lqdResult = useMemo(
    () => computeLiquidityFlow(lqdBars, lqdParams, tickDeltaMap),
    [lqdBars, lqdParams, tickDeltaMap],
  );
  lqdResultRef.current = lqdResult;
  const lqdDraw = useMemo<LqdDrawData>(() => {
    const empty: LqdDrawData = {
      baseIdx: 0,
      rects: [],
      hlines: [],
      vsegs: [],
      polys: [],
      circles: [],
      tags: [],
    };
    if (!overlays.liquidity || !lqdResult.hasData) return empty;
    if (!lqdProbeDone) return empty; // ★ 探测完成前不绘制：LIQ 只以最终形态出现一次
    const r = lqdResult;
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const bull = safeColor(P("liquidity_bull_color", ""), "#089981");
    const bear = safeColor(P("liquidity_bear_color", ""), "#f23645");
    const showHeatmap = P("liquidity_show_heatmap", "on") === "on";
    const heatTransp = Math.min(
      100,
      Math.max(0, Number(P("liquidity_heatmap_transp", "40")) || 40),
    );
    const showPoc = P("liquidity_show_poc", "on") === "on";
    const showVoid = P("liquidity_show_void", "on") === "on";
    const showVa = P("liquidity_show_va", "on") === "on";
    const showDelta = P("liquidity_show_delta", "on") === "on";
    const deltaIntensity = Math.min(
      100,
      Math.max(0, Number(P("liquidity_delta_intensity", "50")) || 50),
    );
    const showBubbles = P("liquidity_show_bubbles", "on") === "on";
    const tc = themes[theme];
    const fg = tc.textColor;
    const bg = tc.background;
    const rects: LqdRectEl[] = [];
    const hlines: LqdLineEl[] = [];
    const vsegs: LqdVSegEl[] = [];
    const polys: LqdPolyEl[] = [];
    const circles: LqdCircleEl[] = [];
    const tags: LqdTagEl[] = [];
    const endIdx = r.endIdx;
    const maxVolSafe = Math.max(0.1, Math.max(...r.smoothBins));
    const maxD = Math.max(0.1, r.maxD);
    // ① Delta 背景面板（仅 VA 区间内，止于曲线边缘，按强度渐变）
    if (showDelta) {
      const res = lqdParams.curveResolution;
      for (let k = 0; k < r.smoothBins.length; k++) {
        const dVal = r.dProfile[k];
        if (Math.abs(dVal) <= 0) continue;
        const bBot = r.lows + r.binStep * k;
        const bTop = bBot + r.binStep;
        if (bBot < r.val || bTop > r.vah) continue;
        const norm = Math.abs(dVal) / maxD;
        const alpha = Math.min(1, norm * (deltaIntensity / 100) * 0.85);
        if (alpha <= 0.01) continue;
        let xLimit = r.curveX[k];
        for (let s = 1; s < res && k + s < r.curveX.length; s++) {
          xLimit = Math.min(xLimit, r.curveX[k + s]);
        }
        const x2 = Math.floor(xLimit);
        if (x2 <= endIdx) continue;
        rects.push({
          x1: endIdx,
          x2,
          yTop: bTop,
          yBottom: bBot,
          fillColor: hexToRgba(dVal >= 0 ? bull : bear, alpha),
        });
      }
    }
    // ② 热力图 + 回看区外框
    if (showHeatmap) {
      for (let k = 0; k < r.smoothBins.length; k++) {
        const norm = r.smoothBins[k] / maxVolSafe;
        if (norm <= 0.01) continue;
        const bBot = r.lows + r.binStep * k;
        const bTop = bBot + r.binStep;
        const dyTr = heatTransp + (100 - heatTransp) * (1 - Math.pow(norm, 0.7));
        const alpha = Math.max(0, Math.min(1, 1 - dyTr / 100));
        if (alpha <= 0.01) continue;
        const base = bBot + r.binStep / 2 > r.mid ? bear : bull;
        rects.push({
          x1: r.startIdx,
          x2: endIdx,
          yTop: bTop,
          yBottom: bBot,
          fillColor: hexToRgba(base, alpha),
        });
      }
      rects.push({
        x1: r.startIdx,
        x2: endIdx,
        yTop: r.highs,
        yBottom: r.lows,
        borderColor: hexToRgba(fg, 0.3),
        dotted: true,
      });
    }
    // ③ POC 三层发光线
    if (showPoc) {
      hlines.push({
        x1: r.startIdx,
        x2: endIdx,
        y: r.pocPrice,
        color: hexToRgba("#ff9800", 0.15),
        width: 10,
      });
      hlines.push({
        x1: r.startIdx,
        x2: endIdx,
        y: r.pocPrice,
        color: hexToRgba("#ff9800", 0.4),
        width: 4,
      });
      hlines.push({
        x1: r.startIdx,
        x2: endIdx,
        y: r.pocPrice,
        color: "#ff9800",
        width: 1,
      });
    }
    // ④ VAH / VAL / mid 虚线（横贯回看区并延伸 1.3×offset，对齐参考图）
    if (showVa) {
      const xEnd = endIdx + lqdParams.curvesOffset * 1.3;
      hlines.push({
        x1: r.startIdx,
        x2: xEnd,
        y: r.vah,
        color: bear,
        width: 1,
        dotted: true,
      });
      hlines.push({
        x1: r.startIdx,
        x2: xEnd,
        y: r.val,
        color: bull,
        width: 1,
        dotted: true,
      });
      hlines.push({
        x1: endIdx,
        x2: xEnd,
        y: r.mid,
        color: hexToRgba(fg, 0.3),
        width: 1,
        dotted: true,
      });
    }
    // ⑤ Void 框
    if (showVoid && r.hasVoid) {
      rects.push({
        x1: endIdx + 2,
        x2: endIdx + 6,
        yTop: r.voidTop,
        yBottom: r.voidBot,
        fillColor: hexToRgba(fg, 0.1),
        borderColor: hexToRgba(fg, 0.3),
      });
    }
    // ⑥ 异常量气泡（三车道布局已在计算层完成）
    if (showBubbles) {
      const minName = P("liquidity_bubble_min", "极小");
      const maxName = P("liquidity_bubble_max", "特大");
      const names = ["极小", "小", "普通", "大", "特大"];
      let minIdx = names.indexOf(minName);
      let maxIdx = names.indexOf(maxName);
      if (minIdx < 0) minIdx = 0;
      if (maxIdx < 0) maxIdx = 4;
      if (minIdx > maxIdx) {
        const t = minIdx;
        minIdx = maxIdx;
        maxIdx = t;
      }
      for (const b of r.bubbles) {
        const idx = Math.min(maxIdx, Math.max(minIdx, b.sizeIdx));
        const rad = LQD_BUBBLE_RADIUS[names[idx]] ?? 8;
        const base = b.dir === 1 ? bull : bear;
        vsegs.push({
          x: b.x,
          y1: b.lineY1,
          y2: b.y,
          color: hexToRgba(base, 0.25),
          dashed: true,
        });
        if (b.glow) {
          circles.push({
            x: b.x,
            y: b.y,
            r: rad * 2.4,
            color: hexToRgba(base, 0.13),
          });
        }
        circles.push({
          x: b.x,
          y: b.y,
          r: rad,
          color: hexToRgba(base, b.alpha),
          text: b.text,
        });
      }
    }
    // ⑦ 累积平滑曲线：闭合填充 + 描边（spine 处显式汇合点）
    const res = lqdParams.curveResolution;
    const spineX = endIdx + lqdParams.curvesOffset;
    const midBin = Math.floor(r.smoothBins.length / 2);
    const priceOf = (k: number) => r.lows + r.binStep * k + r.binStep / 2;
    const upperPts: Array<{ x: number; y: number }> = [];
    for (let k = midBin; k < r.smoothBins.length; k += res) {
      upperPts.push({ x: r.curveX[k], y: priceOf(k) });
    }
    if (r.smoothBins.length > 0) {
      const lastK = r.smoothBins.length - 1;
      if (
        upperPts.length === 0 ||
        upperPts[upperPts.length - 1].x !== r.curveX[lastK]
      ) {
        upperPts.push({ x: r.curveX[lastK], y: priceOf(lastK) });
      }
    }
    const lowerPts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= midBin - 1; i += res) {
      const k = midBin - 1 - i;
      if (k >= 0) lowerPts.push({ x: r.curveX[k], y: priceOf(k) });
    }
    {
      const lastLowerK = 0;
      if (
        lowerPts.length === 0 ||
        lowerPts[lowerPts.length - 1].x !== r.curveX[lastLowerK]
      ) {
        lowerPts.push({ x: r.curveX[lastLowerK], y: priceOf(lastLowerK) });
      }
    }
    const upperFill = [
      { x: spineX, y: r.mid },
      ...upperPts,
      { x: spineX, y: r.highs },
    ];
    const lowerFill = [
      { x: spineX, y: r.mid },
      ...lowerPts,
      { x: spineX, y: r.lows },
    ];
    polys.push({ pts: upperFill, fill: hexToRgba(bear, 0.2) });
    polys.push({ pts: lowerFill, fill: hexToRgba(bull, 0.2) });
    // ★ 描边曲线：以 spine 处汇合点 (spineX, mid) 起点，对齐参考图形态
    polys.push({
      pts: [{ x: spineX, y: r.mid }, ...upperPts],
      stroke: bear,
      width: 2,
    });
    polys.push({
      pts: [{ x: spineX, y: r.mid }, ...lowerPts],
      stroke: bull,
      width: 2,
    });
    // ⑧ 标签（动态锚点）
    const xHeatmapEnd = endIdx;
    const xSpine = spineX;
    const xMid = endIdx + lqdParams.curvesOffset / 2;
    const xUpperTip = r.curveX[r.curveX.length - 1] ?? xSpine;
    const xLowerTip = r.curveX[0] ?? xSpine;
    const labelXUp =
      r.upperVolTotal === 0 || xUpperTip >= xSpine
        ? xHeatmapEnd
        : xUpperTip <= xMid
          ? xMid
          : xUpperTip;
    const labelXDn =
      r.lowerVolTotal === 0 || xLowerTip >= xSpine
        ? xHeatmapEnd
        : xLowerTip <= xMid
          ? xMid
          : xLowerTip;
    if (showPoc) {
      tags.push({
        x: endIdx + 2,
        y: r.pocPrice,
        text: "POC",
        bg: "#ff9800",
        fg: "#ffffff",
        size: 11,
        anchor: "left",
      });
    }
    if (showVoid && r.hasVoid) {
      tags.push({
        x: endIdx + 6,
        y: r.voidMid,
        text: "真空区",
        bg: hexToRgba(fg, 0.7),
        fg: bg,
        size: 11,
        anchor: "left",
      });
    }
    tags.push({
      x: labelXUp,
      y: r.highs,
      text: `上方量能: ${formatLqdVolume(r.upperVolTotal)}`,
      bg: bear,
      fg: "#ffffff",
      size: 11,
      anchor: labelXUp === xMid ? "top" : "right",
    });
    tags.push({
      x: labelXDn,
      y: r.lows,
      text: `下方量能: ${formatLqdVolume(r.lowerVolTotal)}`,
      bg: bull,
      fg: "#ffffff",
      size: 11,
      anchor: labelXDn === xMid ? "bottom" : "right",
    });
    return { baseIdx: endIdx, rects, hlines, vsegs, polys, circles, tags };
  }, [overlays.liquidity, lqdResult, lqdParams, indicatorParams, theme]);
  // 信息面板行（表头显示 Delta 数据源）
  const lqdShowDash =
    overlays.liquidity &&
    String(indicatorParams["liquidity_show_dash"] ?? "on") === "on";
  const lqdDashRows = useMemo<WyckoffDashRow[]>(() => {
    if (!lqdShowDash || !lqdResult.hasData || !lqdProbeDone) return [];
    const r = lqdResult;
    const bull = safeColor(
      String(indicatorParams["liquidity_bull_color"] ?? ""),
      "#089981",
    );
    const bear = safeColor(
      String(indicatorParams["liquidity_bear_color"] ?? ""),
      "#f23645",
    );
    const fx = (v: number) => v.toFixed(2);
    return [
      {
        label: "流动性深度",
        value: r.dataSource === "tick" ? "逐笔成交" : "K线估算",
        header: true,
      },
      { label: "POC 价格", value: fx(r.pocPrice) },
      { label: "距 POC", value: `${fx(r.distToPoc)}%` },
      { label: "VA 区间", value: `${fx(r.val)} - ${fx(r.vah)}` },
      { label: "", divider: true },
      { label: "Mass Skew", value: `${fx(r.skewRatio)}x` },
      {
        label: "上方占比",
        value: `${fx((r.upperVolTotal / Math.max(1, r.totalVol)) * 100)}%`,
        valueColor: bear,
      },
      {
        label: "下方占比",
        value: `${fx((r.lowerVolTotal / Math.max(1, r.totalVol)) * 100)}%`,
        valueColor: bull,
      },
      { label: "", divider: true },
      {
        label: "累计 Delta",
        value: formatLqdVolume(r.deltaAgg),
        valueColor: r.deltaAgg >= 0 ? bull : bear,
      },
      { label: "区间位置", value: `${fx(r.rangeLoc)}%` },
      { label: "总成交量", value: formatLqdVolume(r.totalVol) },
    ];
  }, [lqdShowDash, lqdResult, indicatorParams]);
  const lqdDashColors = useMemo<WyckoffDashColors>(() => {
    void theme;
    return {
      bg: "#161616",
      border: "#2e2e2e",
      label: "#808080",
      value: "#dbdbdb",
      headerBg: "rgba(128,128,128,0.12)",
      headerText: "#dbdbdb",
    };
  }, [theme]);
  const lqdDashPos = (WYCKOFF_DASH_POS_MAP[
    String(indicatorParams["liquidity_dash_pos"] ?? "右上")
  ] ?? "top-right") as WyckoffDashPosition;
  const lqdDashFontPx =
    WYCKOFF_DASH_SIZE_MAP[String(indicatorParams["liquidity_dash_size"] ?? "小")] ?? 10;
  // 流动性结构与订单流推送 effect
  useEffect(() => {
    if (!chart) return;
    lqdPrimRef.current?.updateData(lqdDraw);
    lqdDashPrimRef.current?.update(
      lqdDashRows,
      lqdDashColors,
      lqdDashPos,
      lqdDashFontPx,
    );
  }, [
    lqdDraw,
    lqdDashRows,
    lqdDashColors,
    lqdDashPos,
    lqdDashFontPx,
    overlays.liquidity,
    indicatorParams,
    chart,
    dataVersion,
  ]);

  return {
    lqdPrimRef,
    lqdDashPrimRef,
    lqdResultRef,
    lqdProbeDoneRef,
    lqdProbeDone,
  };
}

