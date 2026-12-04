// src/components/KLineChart.tsx
// ==============================================================================
// 修改说明（修复 流动性结构与订单流 右侧未渲染）:
// - ★ LqdDrawData 新增 baseIdx；LiquidityChartPrimitive 的 X() 改为
//   「基准索引坐标 + barSpacing 线性外推」——logicalToCoordinate 对超出数据范围
//   的未来逻辑索引返回 null，导致右侧曲线/Upper·Lower Vol 标签/VAH/VAL 延伸线/
//   Void 框/Delta 面板全部不渲染；线性外推对过去/未来索引统一成立
// - ★ 多边形绘制修复：填充与描边各自重建路径（旧实现 fill 后 beginPath 清空
//   路径再 stroke → 描边丢失）
// - 曲线在 spine 处显式加入汇合点（对齐参考图两曲线汇聚于竖直边）
// - VAH/VAL 虚线横贯回看区并向右延伸 1.3×offset；mid 线同步延伸
// ==============================================================================
import { useEffect, useMemo, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
} from "lightweight-charts";
import type {
  IChartApi,
  ISeriesApi,
  LogicalRange,
  MouseEventParams,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  IPrimitivePaneRenderer,
  Time,
  SeriesType,
  Logical,
} from "lightweight-charts";
import { themes } from "../themes";
import type { ThemeType } from "../themes";
import VolumeProfile from "./VolumeProfile";
import {
  computeSMC,
  applyPresentMode,
  computeMtfLevels,
} from "../analysis/smc";
import type { SmcBar, SmcResult, SmcMtfLevels } from "../analysis/smc";
import {
  computeWyckoffWave,
  formatAmount,
  formatChange,
  readTagOf,
  readTextOf,
  READ_OPPOSITION,
  READ_DRYING,
  READ_HARMONY,
  READ_EASE,
} from "../analysis/wyckoffWave";
import type {
  WyckoffBar,
  WyckoffComputeParams,
  WyckoffResult,
} from "../analysis/wyckoffWave";
import {
  computeProfitunity,
  fmtPftPct,
  fmtPftPrice,
} from "../analysis/profitunity";
import type {
  PftBar,
  ProfitunityParams,
  ProfitunityResult,
} from "../analysis/profitunity";
import { computeFibTrailingStop } from "../analysis/fibTrailingStop";
import type { FtsBar, FtsParams, FtsResult } from "../analysis/fibTrailingStop";
import {
  computeLiquidityFlow,
  formatLqdVolume,
} from "../analysis/liquidityFlow";
import type { LqdBar, LqdParams, LqdResult } from "../analysis/liquidityFlow";
import { fetchTickDayDelta } from "../services/tickData";

type SubIndicatorType =
  | "volume"
  | "macd"
  | "kdj"
  | "cvd"
  | "delta"
  | "squeeze"
  | "wyckoff";

interface OverlaysState {
  sma: boolean;
  kama: boolean;
  boll: boolean;
  avwap: boolean;
  smc: boolean;
  profitunity: boolean;
  fibstop: boolean;
  liquidity: boolean;
}

interface Props {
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

const hexToRgba = (hex: string, alpha: number): string => {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const safeColor = (v: string, dflt: string) =>
  /^#[0-9a-fA-F]{6}$/.test(String(v ?? "")) ? String(v) : dflt;

const VOL_MA_COLORS = ["#ffeb3b", "#26c6da", "#e040fb"];
const VOL_MA_DEFAULT = "5,10,20";

const SMA_COLORS = ["orange", "cyan", "#e040fb", "#7e57c2"];
const KAMA_COLORS = ["#ff9800", "#26c6da", "#ba68c8", "#fff176"];

const AVWAP_BULL = "#089981";
const AVWAP_BEAR = "#f23645";
const AVWAP_NEUTRAL = "#787b86";
const AVWAP_BANDS_COLOR = "#787b86";

const SMC_BULL = "#089981";
const SMC_BEAR = "#f23645";
const SMC_MONO_BULL = "#b2b5be";
const SMC_MONO_BEAR = "#5d606b";
const SMC_MTF_BLUE = "#2157f3";
const SMC_INTERNAL_OB_BULL = "rgba(49,121,245,0.20)";
const SMC_INTERNAL_OB_BEAR = "rgba(247,124,128,0.20)";
const SMC_SWING_OB_BULL = "rgba(24,72,204,0.20)";
const SMC_SWING_OB_BEAR = "rgba(178,40,51,0.20)";
const SMC_FVG_BULL = "rgba(0,255,104,0.30)";
const SMC_FVG_BEAR = "rgba(255,0,8,0.30)";
const SMC_SIZE_MAP: Record<string, number> = { 极小: 10, 小: 11, 普通: 12 };
const smcKindText = (kind: string): string =>
  kind === "BOS" ? "结构破坏" : kind === "CHoCH" ? "性质转变" : kind;

const WYCKOFF_LABEL_SIZE_MAP: Record<string, number> = {
  极小: 10,
  小: 11,
  普通: 12,
};
const WYCKOFF_DASH_SIZE_MAP: Record<string, number> = {
  极小: 9,
  小: 10,
  普通: 12,
};
const WYCKOFF_DASH_POS_MAP: Record<string, string> = {
  右上: "top-right",
  左上: "top-left",
  右下: "bottom-right",
  左下: "bottom-left",
};

// Profitunity 信息面板固定配色（Pine DASH_* 调色板）
const PFT_DASH_COLORS: WyckoffDashColors = {
  bg: "#161616",
  border: "#2e2e2e",
  label: "#808080",
  value: "#dbdbdb",
  headerBg: "rgba(128,128,128,0.12)",
  headerText: "#dbdbdb",
};

// 气泡尺寸名 → 半径（px）
const LQD_BUBBLE_RADIUS: Record<string, number> = {
  极小: 4,
  小: 6,
  普通: 9,
  大: 12,
  特大: 16,
};

const parseMultiLines = (
  params: Record<string, string>,
  prefix: string,
  defWins: number[],
): number[] => {
  const cnt = Math.min(
    4,
    Math.max(1, Math.floor(Number(params[`${prefix}_count`])) || 1),
  );
  const wins: number[] = [];
  for (let i = 1; i <= 4; i++) {
    const n = Math.floor(Number(params[`${prefix}_w${i}`]));
    if (Number.isFinite(n) && n >= 1 && !wins.includes(n)) wins.push(n);
  }
  for (const d of defWins) {
    if (wins.length >= cnt) break;
    if (!wins.includes(d)) wins.push(d);
  }
  return wins.slice(0, cnt);
};

const measurePaneTops = (
  container: HTMLElement,
  chart: IChartApi,
): number[] => {
  const containerRect = container.getBoundingClientRect();
  const canvases = Array.from(
    container.querySelectorAll("canvas"),
  ) as HTMLCanvasElement[];
  const tops: number[] = [];
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    if (r.width < containerRect.width * 0.5 || r.height < 40) continue;
    const top = r.top - containerRect.top;
    if (!tops.some((t) => Math.abs(t - top) < 3)) tops.push(top);
  }
  tops.sort((a, b) => a - b);
  if (tops.length === chart.panes().length) return tops;
  const fallback: number[] = [];
  try {
    let acc = 0;
    for (const p of chart.panes()) {
      fallback.push(acc);
      acc += p.getHeight();
    }
    return fallback;
  } catch {
    return tops.length > 0 ? tops : [0];
  }
};

// ============================================================
// 指标标题 Primitive（逐指标 ⚙ + 分段彩色排布）
// ============================================================
type TitlePart = { text: string; color?: string; target?: string };
type GearZone = {
  target: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

class IndicatorTitlePrimitive implements ISeriesPrimitive<Time> {
  private _parts: TitlePart[] = [];
  private _gearZones: GearZone[] = [];
  private _color: string = "#000";
  private _bgColor: string = "rgba(30, 34, 45, 0.85)";
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._requestUpdate = param.requestUpdate;
  }
  detached() {
    this._requestUpdate = undefined;
  }
  updateText(text: string) {
    this.updateParts(text ? [{ text }] : []);
  }
  updateParts(parts: TitlePart[]) {
    this._parts = parts;
    if (this._requestUpdate) this._requestUpdate();
  }
  updateColor(color: string) {
    this._color = color;
    if (this._requestUpdate) this._requestUpdate();
  }
  updateBgColor(bg: string) {
    this._bgColor = bg;
    if (this._requestUpdate) this._requestUpdate();
  }
  getGearZones(): GearZone[] {
    return this._gearZones;
  }
  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            try {
              target.useBitmapCoordinateSpace((scope: any) => {
                const ctx: CanvasRenderingContext2D = scope.context;
                const hpr: number = scope.horizontalPixelRatio || 1;
                const vpr: number = scope.verticalPixelRatio || 1;
                const FONT = `${Math.round(12 * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                const GEAR = "⚙️";
                const CHIP = { x: 3, y: 3, h: 19 };
                const PAD_X = 5,
                  GAP = 6,
                  SEG_GAP = 12;
                const BASELINE = 18;
                ctx.save();
                ctx.font = FONT;
                ctx.textBaseline = "alphabetic";
                const gearW = ctx.measureText(GEAR).width;
                const segW = self._parts.map(
                  (p) => ctx.measureText(p.text).width,
                );
                let endX = (CHIP.x + PAD_X) * hpr;
                self._parts.forEach((p, i) => {
                  if (p.target) endX += gearW + GAP * hpr;
                  endX +=
                    segW[i] + (i < self._parts.length - 1 ? SEG_GAP * hpr : 0);
                });
                const minEnd =
                  (CHIP.x + PAD_X) * hpr + gearW + GAP * hpr + PAD_X * hpr;
                endX = Math.max(endX + PAD_X * hpr, minEnd);
                if (self._parts.length > 0) {
                  ctx.fillStyle = self._bgColor;
                  const w = endX - CHIP.x * hpr;
                  ctx.beginPath();
                  const rr = (ctx as any).roundRect;
                  rr
                    ? rr.call(
                        ctx,
                        CHIP.x * hpr,
                        CHIP.y * vpr,
                        w,
                        CHIP.h * vpr,
                        3 * vpr,
                      )
                    : ctx.rect(CHIP.x * hpr, CHIP.y * vpr, w, CHIP.h * vpr);
                  ctx.fill();
                }
                const zones: GearZone[] = [];
                let cx = (CHIP.x + PAD_X) * hpr;
                self._parts.forEach((p, i) => {
                  if (p.target) {
                    ctx.fillStyle = self._color;
                    ctx.fillText(GEAR, cx, BASELINE * vpr);
                    zones.push({
                      target: p.target,
                      x1: cx / hpr - 3,
                      x2: (cx + gearW) / hpr + 3,
                      y1: CHIP.y - 2,
                      y2: CHIP.y + CHIP.h + 2,
                    });
                    cx += gearW + GAP * hpr;
                  }
                  ctx.fillStyle = p.color || self._color;
                  ctx.fillText(p.text, cx, BASELINE * vpr);
                  cx +=
                    segW[i] + (i < self._parts.length - 1 ? SEG_GAP * hpr : 0);
                });
                self._gearZones = zones;
                ctx.restore();
              });
            } catch (e) {
              console.warn("图例绘制异常（已忽略，不影响图表其它内容）", e);
            }
          },
        }),
      },
    ];
  }
}

// ============================================================
// SMC 绘制 Primitive
// ============================================================
type SmcDrawStructure = {
  startIdx: number;
  endIdx: number;
  level: number;
  dir: "bull" | "bear";
  internal: boolean;
  text: string;
  color: string;
  size: number;
};
type SmcDrawSwingPoint = {
  idx: number;
  price: number;
  text: string;
  color: string;
  size: number;
};
type SmcDrawOB = {
  startIdx: number;
  top: number;
  bottom: number;
  color: string;
  border: boolean;
};
type SmcDrawEqual = {
  idx1: number;
  price1: number;
  idx2: number;
  price2: number;
  kind: "EQH" | "EQL";
  color: string;
  size: number;
};
type SmcDrawFVG = {
  startIdx: number;
  extend: number;
  top: number;
  bottom: number;
  color: string;
};
type SmcDrawTrailing = {
  topIdx: number;
  top: number;
  bottomIdx: number;
  bottom: number;
  topStrong: boolean;
  bottomStrong: boolean;
  bull: string;
  bear: string;
};
type SmcDrawZone = {
  startIdx: number;
  top: number;
  bottom: number;
  kind: string;
  fill: string;
  text: string;
};
type SmcDrawMtf = { idx: number; price: number; label: string };
type SmcDrawData = {
  structures: SmcDrawStructure[];
  swingPoints: SmcDrawSwingPoint[];
  obs: SmcDrawOB[];
  equals: SmcDrawEqual[];
  fvgs: SmcDrawFVG[];
  trailing: SmcDrawTrailing | null;
  zones: SmcDrawZone[];
  mtf: SmcDrawMtf[];
};

class SmcDrawPrimitive implements ISeriesPrimitive<Time> {
  private _data: SmcDrawData | null = null;
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<SeriesType> | null = null;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }
  detached() {
    this._requestUpdate = undefined;
  }
  updateData(d: SmcDrawData) {
    this._data = d;
    if (this._requestUpdate) this._requestUpdate();
  }
  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const d = self._data;
              const chart = self._chart;
              const series = self._series;
              if (!d || !chart || !series) return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();
              const right: number =
                scope.bitmapSize && Number.isFinite(scope.bitmapSize.width)
                  ? scope.bitmapSize.width
                  : scope.mediaSize
                    ? scope.mediaSize.width * hpr
                    : 0;
              const X = (l: number): number | null => {
                try {
                  const c = ts.logicalToCoordinate(l as Logical);
                  return c == null || !Number.isFinite(c) ? null : c * hpr;
                } catch {
                  return null;
                }
              };
              const Y = (p: number): number | null => {
                if (!Number.isFinite(p)) return null;
                try {
                  const c = series.priceToCoordinate(p);
                  return c == null || !Number.isFinite(c) ? null : c * vpr;
                } catch {
                  return null;
                }
              };
              const font = (px: number) =>
                `${Math.round(px * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
              const label = (
                text: string,
                x: number | null,
                y: number | null,
                color: string,
                px: number,
                align: CanvasTextAlign = "center",
              ) => {
                if (x == null || y == null) return;
                ctx.font = font(px);
                ctx.textAlign = align;
                ctx.textBaseline = "middle";
                ctx.fillStyle = color;
                ctx.fillText(text, x, y);
              };
              const line = (
                x1: number | null,
                y1: number | null,
                x2: number | null,
                y2: number | null,
                color: string,
                dash?: number[],
              ) => {
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  return;
                ctx.save();
                ctx.strokeStyle = color;
                ctx.lineWidth = 1 * vpr;
                if (dash) ctx.setLineDash(dash.map((v) => v * hpr));
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                ctx.restore();
              };
              const rect = (
                x1: number | null,
                y1: number | null,
                x2: number | null,
                y2: number | null,
                fill: string,
                border?: string,
              ) => {
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  return;
                const l = Math.min(x1, x2),
                  r = Math.max(x1, x2);
                const t = Math.min(y1, y2),
                  b = Math.max(y1, y2);
                ctx.fillStyle = fill;
                ctx.fillRect(l, t, r - l, b - t);
                if (border) {
                  ctx.strokeStyle = border;
                  ctx.lineWidth = 1 * vpr;
                  ctx.strokeRect(l, t, r - l, b - t);
                }
              };
              for (const z of d.zones) {
                const x1 = X(z.startIdx),
                  yT = Y(z.top),
                  yB = Y(z.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                ctx.fillStyle = z.fill;
                ctx.fillRect(
                  x1,
                  Math.min(yT, yB),
                  right - x1,
                  Math.abs(yB - yT),
                );
                label(
                  z.kind,
                  right - 6 * hpr,
                  (yT + yB) / 2,
                  z.text,
                  10,
                  "right",
                );
              }
              for (const ob of d.obs) {
                const x1 = X(ob.startIdx),
                  yT = Y(ob.top),
                  yB = Y(ob.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                rect(
                  x1,
                  yT,
                  right,
                  yB,
                  ob.color,
                  ob.border ? ob.color : undefined,
                );
              }
              for (const f of d.fvgs) {
                const x1 = X(f.startIdx),
                  x2 = X(f.startIdx + f.extend);
                const yT = Y(f.top),
                  yB = Y(f.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                rect(x1, yT, x2 == null ? right : x2, yB, f.color);
              }
              for (const s of d.structures) {
                const x1 = X(s.startIdx),
                  x2 = X(s.endIdx),
                  y = Y(s.level);
                if (x1 == null || x2 == null || y == null) continue;
                line(x1, y, x2, y, s.color, s.internal ? [3, 3] : undefined);
                const off = (s.size / 2 + 3) * vpr;
                label(
                  s.text,
                  (x1 + x2) / 2,
                  s.dir === "bull" ? y - off : y + off,
                  s.color,
                  s.size,
                );
              }
              for (const e of d.equals) {
                const x1 = X(e.idx1),
                  y1 = Y(e.price1),
                  x2 = X(e.idx2),
                  y2 = Y(e.price2);
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  continue;
                line(x1, y1, x2, y2, e.color, [1, 3]);
                const eqText = e.kind === "EQH" ? "等高" : "等低";
                label(
                  eqText,
                  (x1 + x2) / 2,
                  e.kind === "EQH"
                    ? Math.min(y1, y2) - (e.size / 2 + 3) * vpr
                    : Math.max(y1, y2) + (e.size / 2 + 3) * vpr,
                  e.color,
                  e.size,
                );
              }
              if (d.trailing) {
                const t = d.trailing;
                const yT = Y(t.top),
                  yB = Y(t.bottom);
                const xT = X(t.topIdx),
                  xB = X(t.bottomIdx);
                if (yT != null) {
                  line(xT, yT, right, yT, t.bear);
                  label(
                    t.topStrong ? "强高点" : "弱高点",
                    right - 6 * hpr,
                    yT - 8 * vpr,
                    t.bear,
                    10,
                    "right",
                  );
                }
                if (yB != null) {
                  line(xB, yB, right, yB, t.bull);
                  label(
                    t.bottomStrong ? "强低点" : "弱低点",
                    right - 6 * hpr,
                    yB + 8 * vpr,
                    t.bull,
                    10,
                    "right",
                  );
                }
              }
              for (const p of d.swingPoints) {
                const x = X(p.idx),
                  y = Y(p.price);
                if (x == null || y == null) continue;
                const isTop = p.text === "HH" || p.text === "LH";
                label(
                  p.text,
                  x,
                  isTop
                    ? y - (p.size / 2 + 3) * vpr
                    : y + (p.size / 2 + 3) * vpr,
                  p.color,
                  p.size,
                );
              }
              for (const m of d.mtf) {
                const x1 = X(m.idx),
                  y = Y(m.price);
                if (x1 == null || y == null) continue;
                line(x1, y, right, y, SMC_MTF_BLUE);
                label(
                  m.label,
                  right - 6 * hpr,
                  y - 7 * vpr,
                  SMC_MTF_BLUE,
                  9,
                  "right",
                );
              }
            });
          },
        }),
      },
    ];
  }
}

// ============================================================
// Wyckoff 主图绘制 Primitive
// ============================================================
type WyckoffDrawSegment = {
  startIdx: number;
  startPrice: number;
  endIdx: number;
  endPrice: number;
  color: string;
  width: number;
  dotted: boolean;
};
type WyckoffDrawLabel = {
  idx: number;
  price: number;
  lines: string[];
  color: string;
  size: number;
  above: boolean;
  alpha: number;
};
type WyckoffDrawData = {
  segments: WyckoffDrawSegment[];
  labels: WyckoffDrawLabel[];
};

class WyckoffChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: WyckoffDrawData = { segments: [], labels: [] };
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<SeriesType> | null = null;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }
  detached() {
    this._requestUpdate = undefined;
  }
  updateData(d: WyckoffDrawData) {
    this._data = d;
    if (this._requestUpdate) this._requestUpdate();
  }
  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const d = self._data;
              if (!d.segments.length && !d.labels.length) return;
              const chart = self._chart;
              const series = self._series;
              if (!chart || !series) return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();
              const X = (l: number): number | null => {
                try {
                  const c = ts.logicalToCoordinate(l as Logical);
                  return c == null || !Number.isFinite(c) ? null : c * hpr;
                } catch {
                  return null;
                }
              };
              const Y = (p: number): number | null => {
                if (!Number.isFinite(p)) return null;
                try {
                  const c = series.priceToCoordinate(p);
                  return c == null || !Number.isFinite(c) ? null : c * vpr;
                } catch {
                  return null;
                }
              };
              for (const s of d.segments) {
                const x1 = X(s.startIdx),
                  y1 = Y(s.startPrice);
                const x2 = X(s.endIdx),
                  y2 = Y(s.endPrice);
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = Math.max(1, s.width) * vpr;
                if (s.dotted) ctx.setLineDash([2 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                ctx.restore();
              }
              for (const lb of d.labels) {
                const x = X(lb.idx),
                  y = Y(lb.price);
                if (x == null || y == null) continue;
                ctx.save();
                ctx.globalAlpha = lb.alpha;
                ctx.font = `${Math.round(lb.size * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillStyle = lb.color;
                const lh = lb.size * 1.3 * vpr;
                const nL = lb.lines.length;
                const off = 8 * vpr;
                lb.lines.forEach((line, i) => {
                  const yy = lb.above
                    ? y - off - (nL - i - 0.5) * lh
                    : y + off + (i + 0.5) * lh;
                  ctx.fillText(line, x, yy);
                });
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}

// ============================================================
// 信息面板（Dashboard）Primitive（含 divider 分隔线支持）
// ============================================================
type WyckoffDashRow = {
  label: string;
  value?: string;
  valueColor?: string;
  header?: boolean;
  divider?: boolean;
};
type WyckoffDashColors = {
  bg: string;
  border: string;
  label: string;
  value: string;
  headerBg: string;
  headerText: string;
};
type WyckoffDashPosition =
  | "top-right"
  | "top-left"
  | "bottom-right"
  | "bottom-left";

class WyckoffDashboardPrimitive implements ISeriesPrimitive<Time> {
  private _rows: WyckoffDashRow[] = [];
  private _colors: WyckoffDashColors | null = null;
  private _position: WyckoffDashPosition = "top-right";
  private _fontPx = 10;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._requestUpdate = param.requestUpdate;
  }
  detached() {
    this._requestUpdate = undefined;
  }
  update(
    rows: WyckoffDashRow[],
    colors: WyckoffDashColors,
    position: WyckoffDashPosition,
    fontPx: number,
  ) {
    this._rows = rows;
    this._colors = colors;
    this._position = position;
    this._fontPx = fontPx;
    if (this._requestUpdate) this._requestUpdate();
  }
  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const rows = self._rows;
              const colors = self._colors;
              if (!rows.length || !colors) return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const paneW: number =
                (scope.mediaSize?.width ??
                  (scope.bitmapSize?.width ?? 0) / hpr) * hpr;
              const paneH: number =
                (scope.mediaSize?.height ??
                  (scope.bitmapSize?.height ?? 0) / vpr) * vpr;
              if (paneW <= 0 || paneH <= 0) return;
              const fs = Math.max(8, Math.round(self._fontPx * vpr));
              ctx.save();
              ctx.font = `${fs}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
              const padX = Math.round(7 * vpr);
              const rowH = Math.round(self._fontPx * 1.75 * vpr);
              const gap = Math.round(10 * vpr);
              let labelW = 0,
                valueW = 0;
              for (const r of rows) {
                if (r.divider) continue;
                labelW = Math.max(labelW, ctx.measureText(r.label).width);
                valueW = Math.max(valueW, ctx.measureText(r.value ?? "").width);
              }
              const m = Math.round(8 * vpr);
              const tw = Math.min(
                labelW + valueW + gap + padX * 2,
                paneW - 2 * m,
              );
              const th = rows.length * rowH;
              let x0 = self._position.includes("right") ? paneW - m - tw : m;
              x0 = Math.max(m, x0);
              let y0 = self._position.startsWith("top") ? m : paneH - m - th;
              y0 = Math.max(m, y0);
              ctx.fillStyle = colors.bg;
              ctx.beginPath();
              const rr = (ctx as any).roundRect;
              rr
                ? rr.call(ctx, x0, y0, tw, th, 3 * vpr)
                : ctx.rect(x0, y0, tw, th);
              ctx.fill();
              ctx.strokeStyle = colors.border;
              ctx.lineWidth = 1 * vpr;
              ctx.stroke();
              if (rows[0]?.header) {
                ctx.fillStyle = colors.headerBg;
                ctx.fillRect(x0, y0, tw, rowH);
              }
              ctx.textBaseline = "middle";
              rows.forEach((r, i) => {
                const cy = y0 + i * rowH + rowH / 2;
                if (r.divider) {
                  ctx.strokeStyle = colors.border;
                  ctx.lineWidth = 1 * vpr;
                  ctx.beginPath();
                  ctx.moveTo(x0 + padX, cy);
                  ctx.lineTo(x0 + tw - padX, cy);
                  ctx.stroke();
                  return;
                }
                ctx.textAlign = "left";
                ctx.fillStyle = r.header ? colors.headerText : colors.label;
                ctx.fillText(r.label, x0 + padX, cy);
                ctx.textAlign = "right";
                ctx.fillStyle = r.valueColor ?? colors.value;
                ctx.fillText(r.value ?? "", x0 + tw - padX, cy);
              });
              ctx.restore();
            });
          },
        }),
      },
    ];
  }
}

// ============================================================
// Profitunity 主图绘制 Primitive
// ============================================================
type PftDrawSegment = {
  i1: number;
  p1: number;
  i2: number;
  p2: number;
  color: string;
  width: number;
  dash?: "dashed" | "dotted";
};
type PftDrawBubble = {
  idx: number;
  anchor: number;
  lines: string[];
  fill: string;
  text: string;
  above: boolean;
  size: number;
};
type PftDrawGlyph = {
  idx: number;
  price: number;
  text: string;
  color: string;
  above: boolean;
  size: number;
};
type PftDrawData = {
  segments: PftDrawSegment[];
  bubbles: PftDrawBubble[];
  glyphs: PftDrawGlyph[];
};

class ProfitunityChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: PftDrawData = { segments: [], bubbles: [], glyphs: [] };
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<SeriesType> | null = null;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }
  detached() {
    this._requestUpdate = undefined;
  }
  updateData(d: PftDrawData) {
    this._data = d;
    if (this._requestUpdate) this._requestUpdate();
  }
  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const d = self._data;
              const chart = self._chart;
              const series = self._series;
              if (!chart || !series) return;
              if (!d.segments.length && !d.bubbles.length && !d.glyphs.length)
                return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();
              const X = (l: number): number | null => {
                try {
                  const c = ts.logicalToCoordinate(l as Logical);
                  return c == null || !Number.isFinite(c) ? null : c * hpr;
                } catch {
                  return null;
                }
              };
              const Y = (p: number): number | null => {
                if (!Number.isFinite(p)) return null;
                try {
                  const c = series.priceToCoordinate(p);
                  return c == null || !Number.isFinite(c) ? null : c * vpr;
                } catch {
                  return null;
                }
              };
              const fontOf = (px: number) =>
                `${Math.round(px * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
              for (const s of d.segments) {
                const x1 = X(s.i1),
                  y1 = Y(s.p1),
                  x2 = X(s.i2),
                  y2 = Y(s.p2);
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = Math.max(1, s.width) * vpr;
                if (s.dash === "dashed") ctx.setLineDash([4 * hpr, 3 * hpr]);
                else if (s.dash === "dotted")
                  ctx.setLineDash([1.5 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                ctx.restore();
              }
              for (const g of d.glyphs) {
                const x = X(g.idx),
                  y = Y(g.price);
                if (x == null || y == null) continue;
                const fs = Math.max(9, Math.round(g.size * vpr));
                ctx.save();
                ctx.font = fontOf(g.size);
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillStyle = g.color;
                ctx.fillText(g.text, x, g.above ? y - fs * 0.9 : y + fs * 0.9);
                ctx.restore();
              }
              for (const b of d.bubbles) {
                const x = X(b.idx),
                  y = Y(b.anchor);
                if (x == null || y == null) continue;
                ctx.save();
                const fs = Math.max(9, Math.round(b.size * vpr));
                ctx.font = fontOf(b.size);
                const lineH = fs * 1.35;
                let tw = 0;
                for (const l of b.lines)
                  tw = Math.max(tw, ctx.measureText(l).width);
                const padX = 7 * vpr,
                  padY = 4 * vpr;
                const bw = tw + padX * 2;
                const bh = b.lines.length * lineH + padY * 2;
                const gap = 7 * vpr;
                const x0 = x - bw / 2;
                const y0 = b.above ? y - gap - bh : y + gap;
                ctx.fillStyle = b.fill;
                ctx.beginPath();
                const rr = (ctx as any).roundRect;
                rr
                  ? rr.call(ctx, x0, y0, bw, bh, 3 * vpr)
                  : ctx.rect(x0, y0, bw, bh);
                ctx.fill();
                ctx.fillStyle = b.text;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                b.lines.forEach((l, li) => {
                  ctx.fillText(l, x, y0 + padY + (li + 0.5) * lineH);
                });
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}

// ============================================================
// 斐波那契移动止损 绘制 Primitive
// ============================================================
type FtsRect = {
  x1: number;
  x2: number;
  yTop: number;
  yBottom: number;
  color: string;
};
type FtsSeg = { x1: number; x2: number; y: number; color: string };
type FtsDiag = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
};
type FtsDot = { idx: number; price: number; dir: 1 | -1 };
type FtsDrawData = {
  rects: FtsRect[];
  lines: FtsSeg[];
  diag: FtsDiag | null;
  osSegs: FtsSeg[];
  bandRects: FtsRect[];
  dots: FtsDot[];
};

class FibStopChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: FtsDrawData = {
    rects: [],
    lines: [],
    diag: null,
    osSegs: [],
    bandRects: [],
    dots: [],
  };
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<SeriesType> | null = null;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }
  detached() {
    this._requestUpdate = undefined;
  }
  updateData(d: FtsDrawData) {
    this._data = d;
    if (this._requestUpdate) this._requestUpdate();
  }
  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const d = self._data;
              const chart = self._chart;
              const series = self._series;
              if (!chart || !series) return;
              if (
                !d.rects.length &&
                !d.lines.length &&
                !d.osSegs.length &&
                !d.bandRects.length &&
                !d.dots.length &&
                !d.diag
              )
                return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();
              const X = (l: number): number | null => {
                try {
                  const c = ts.logicalToCoordinate(l as Logical);
                  return c == null || !Number.isFinite(c) ? null : c * hpr;
                } catch {
                  return null;
                }
              };
              const Y = (p: number): number | null => {
                if (!Number.isFinite(p)) return null;
                try {
                  const c = series.priceToCoordinate(p);
                  return c == null || !Number.isFinite(c) ? null : c * vpr;
                } catch {
                  return null;
                }
              };
              const drawRect = (r: FtsRect) => {
                const x1 = X(r.x1),
                  x2 = X(r.x2),
                  yT = Y(r.yTop),
                  yB = Y(r.yBottom);
                if (x1 == null || x2 == null || yT == null || yB == null)
                  return;
                ctx.fillStyle = r.color;
                ctx.fillRect(
                  Math.min(x1, x2),
                  Math.min(yT, yB),
                  Math.abs(x2 - x1),
                  Math.abs(yB - yT),
                );
              };
              const drawSeg = (s: FtsSeg) => {
                const x1 = X(s.x1),
                  x2 = X(s.x2),
                  y = Y(s.y);
                if (x1 == null || x2 == null || y == null) return;
                ctx.strokeStyle = s.color;
                ctx.lineWidth = 1 * vpr;
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x2, y);
                ctx.stroke();
              };
              ctx.save();
              d.rects.forEach(drawRect);
              d.bandRects.forEach(drawRect);
              d.lines.forEach(drawSeg);
              d.osSegs.forEach(drawSeg);
              ctx.restore();
              if (d.diag) {
                const x1 = X(d.diag.x1),
                  y1 = Y(d.diag.y1);
                const x2 = X(d.diag.x2),
                  y2 = Y(d.diag.y2);
                if (x1 != null && x2 != null && y1 != null && y2 != null) {
                  ctx.save();
                  ctx.strokeStyle = d.diag.color;
                  ctx.lineWidth = 1 * vpr;
                  ctx.setLineDash([4 * hpr, 3 * hpr]);
                  ctx.beginPath();
                  ctx.moveTo(x1, y1);
                  ctx.lineTo(x2, y2);
                  ctx.stroke();
                  ctx.restore();
                }
              }
              for (const dot of d.dots) {
                const x = X(dot.idx),
                  y = Y(dot.price);
                if (x == null || y == null) continue;
                ctx.save();
                ctx.fillStyle = "#787b86";
                ctx.beginPath();
                ctx.arc(
                  x,
                  dot.dir === 1 ? y - 7 * vpr : y + 7 * vpr,
                  2.5 * vpr,
                  0,
                  Math.PI * 2,
                );
                ctx.fill();
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}

// ============================================================
// 流动性结构与订单流 绘制 Primitive
// ★ X() 采用「基准索引坐标 + barSpacing 线性外推」：logicalToCoordinate 对
//   超出数据范围的未来逻辑索引返回 null，线性外推对任意索引统一成立
// ============================================================
type LqdRectEl = {
  x1: number;
  x2: number;
  yTop: number;
  yBottom: number;
  fillColor?: string;
  borderColor?: string;
  dotted?: boolean;
};
type LqdLineEl = {
  x1: number;
  x2: number;
  y: number;
  color: string;
  width: number;
  dotted?: boolean;
};
type LqdVSegEl = {
  x: number;
  y1: number;
  y2: number;
  color: string;
  dashed?: boolean;
};
type LqdPolyEl = {
  pts: Array<{ x: number; y: number }>;
  fill?: string;
  stroke?: string;
  width?: number;
};
type LqdCircleEl = {
  x: number;
  y: number;
  r: number;
  color: string;
  text?: string;
};
type LqdTagEl = {
  x: number;
  y: number;
  text: string;
  bg: string;
  fg: string;
  size: number;
  anchor: "left" | "right" | "top" | "bottom";
};
type LqdDrawData = {
  baseIdx: number;
  rects: LqdRectEl[];
  hlines: LqdLineEl[];
  vsegs: LqdVSegEl[];
  polys: LqdPolyEl[];
  circles: LqdCircleEl[];
  tags: LqdTagEl[];
};

class LiquidityChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: LqdDrawData = {
    baseIdx: 0,
    rects: [],
    hlines: [],
    vsegs: [],
    polys: [],
    circles: [],
    tags: [],
  };
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<SeriesType> | null = null;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }
  detached() {
    this._requestUpdate = undefined;
  }
  updateData(d: LqdDrawData) {
    this._data = d;
    if (this._requestUpdate) this._requestUpdate();
  }
  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const d = self._data;
              const chart = self._chart;
              const series = self._series;
              if (!chart || !series) return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();
              // ★ 线性外推 X：以最后数据K线为基准，按当前 barSpacing 外推任意索引
              let spacing = 6;
              try {
                spacing = ts.options().barSpacing || 6;
              } catch {
                /* ignore */
              }
              let xBase: number | null = null;
              try {
                const c = ts.logicalToCoordinate(d.baseIdx as Logical);
                if (c != null && Number.isFinite(c)) xBase = c;
              } catch {
                /* ignore */
              }
              const X = (l: number): number | null => {
                if (xBase == null) return null;
                const c = xBase + (l - d.baseIdx) * spacing;
                return Number.isFinite(c) ? c * hpr : null;
              };
              const Y = (p: number): number | null => {
                if (!Number.isFinite(p)) return null;
                try {
                  const c = series.priceToCoordinate(p);
                  return c == null || !Number.isFinite(c) ? null : c * vpr;
                } catch {
                  return null;
                }
              };
              // ① rects（Delta 面板 → 热力图 → 外框 → Void 框）
              for (const r of d.rects) {
                const x1 = X(r.x1),
                  x2 = X(r.x2),
                  yT = Y(r.yTop),
                  yB = Y(r.yBottom);
                if (x1 == null || x2 == null || yT == null || yB == null)
                  continue;
                const l = Math.min(x1, x2),
                  rr2 = Math.max(x1, x2);
                const t = Math.min(yT, yB),
                  b = Math.max(yT, yB);
                if (r.fillColor) {
                  ctx.fillStyle = r.fillColor;
                  ctx.fillRect(l, t, rr2 - l, b - t);
                }
                if (r.borderColor) {
                  ctx.save();
                  ctx.strokeStyle = r.borderColor;
                  ctx.lineWidth = 1 * vpr;
                  if (r.dotted) ctx.setLineDash([2 * hpr, 3 * hpr]);
                  ctx.strokeRect(l, t, rr2 - l, b - t);
                  ctx.restore();
                }
              }
              // ② 水平线（POC 三层 → VAH/VAL/mid）
              for (const s of d.hlines) {
                const x1 = X(s.x1),
                  x2 = X(s.x2),
                  y = Y(s.y);
                if (x1 == null || x2 == null || y == null) continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = Math.max(1, s.width) * vpr;
                if (s.dotted) ctx.setLineDash([2 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x2, y);
                ctx.stroke();
                ctx.restore();
              }
              // ③ 垂直虚线（气泡连接线）
              for (const s of d.vsegs) {
                const x = X(s.x),
                  y1 = Y(s.y1),
                  y2 = Y(s.y2);
                if (x == null || y1 == null || y2 == null) continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = 1 * vpr;
                if (s.dashed) ctx.setLineDash([3 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x, y1);
                ctx.lineTo(x, y2);
                ctx.stroke();
                ctx.restore();
              }
              // ④ 气泡圆
              for (const c of d.circles) {
                const x = X(c.x),
                  y = Y(c.y);
                if (x == null || y == null) continue;
                ctx.fillStyle = c.color;
                ctx.beginPath();
                ctx.arc(x, y, Math.max(1, c.r) * vpr, 0, Math.PI * 2);
                ctx.fill();
              }
              // ⑤ 累积曲线（填充 → 描边；各自独立重建路径）
              const tracePath = (coords: Array<{ x: number; y: number }>) => {
                ctx.beginPath();
                ctx.moveTo(coords[0].x, coords[0].y);
                for (let i = 1; i < coords.length; i++) {
                  ctx.lineTo(coords[i].x, coords[i].y);
                }
              };
              for (const p of d.polys) {
                if (!p.pts.length) continue;
                const coords = p.pts
                  .map((pt) => ({ x: X(pt.x), y: Y(pt.y) }))
                  .filter(
                    (c): c is { x: number; y: number } =>
                      c.x != null && c.y != null,
                  );
                if (coords.length < 2) continue;
                ctx.save();
                if (p.fill) {
                  tracePath(coords);
                  ctx.closePath();
                  ctx.fillStyle = p.fill;
                  ctx.fill();
                }
                if (p.stroke) {
                  tracePath(coords);
                  ctx.strokeStyle = p.stroke;
                  ctx.lineWidth = Math.max(1, p.width ?? 2) * vpr;
                  ctx.stroke();
                }
                ctx.restore();
              }
              // ⑥ 气泡量文本
              for (const c of d.circles) {
                if (!c.text) continue;
                const x = X(c.x),
                  y = Y(c.y);
                if (x == null || y == null) continue;
                ctx.save();
                ctx.font = `${Math.round(9 * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                ctx.fillStyle = "#ffffff";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(c.text, x, y);
                ctx.restore();
              }
              // ⑦ 标签（POC / Void / 上方量能 / 下方量能）
              for (const tg of d.tags) {
                const x = X(tg.x),
                  y = Y(tg.y);
                if (x == null || y == null) continue;
                ctx.save();
                const fs = Math.max(9, Math.round(tg.size * vpr));
                ctx.font = `${fs}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                const tw = ctx.measureText(tg.text).width;
                const padX = 6 * vpr;
                const bh = fs * 1.5;
                const bw = tw + padX * 2;
                let rx = 0,
                  ry = 0;
                if (tg.anchor === "left") {
                  rx = x + 3 * vpr;
                  ry = y - bh / 2;
                } else if (tg.anchor === "right") {
                  rx = x - 3 * vpr - bw;
                  ry = y - bh / 2;
                } else if (tg.anchor === "top") {
                  rx = x - bw / 2;
                  ry = y - bh - 8 * vpr;
                } else {
                  rx = x - bw / 2;
                  ry = y + 8 * vpr;
                }
                ctx.fillStyle = tg.bg;
                ctx.beginPath();
                const rr3 = (ctx as any).roundRect;
                rr3
                  ? rr3.call(ctx, rx, ry, bw, bh, 3 * vpr)
                  : ctx.rect(rx, ry, bw, bh);
                ctx.fill();
                ctx.fillStyle = tg.fg;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(tg.text, rx + bw / 2, ry + bh / 2);
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}

// ====================================================
export default function KLineChart({
  symbol,
  theme,
  subIndicators,
  overlays,
  anchorDate,
  isVpvrVisible,
  stockName,
  indicatorParams,
  adjustType,
  onSwitchSymbol,
  onOpenParams,
}: Props) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const smaSeriesPoolRef = useRef<(ISeriesApi<"Line"> | null)[]>([
    null,
    null,
    null,
    null,
  ]);
  const kamaSeriesPoolRef = useRef<(ISeriesApi<"Line"> | null)[]>([
    null,
    null,
    null,
    null,
  ]);
  const bollUpperRef = useRef<ISeriesApi<"Line"> | null>(null);
  const bollLowerRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avwapSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avwapUpperRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avwapLowerRef = useRef<ISeriesApi<"Line"> | null>(null);
  const activeSubIndicatorsRef = useRef<SubIndicatorType[]>([]);
  const subSeriesMap = useRef<Map<SubIndicatorType, ISeriesApi<SeriesType>[]>>(
    new Map(),
  );
  const subPrimitivesMap = useRef<
    Map<SubIndicatorType, IndicatorTitlePrimitive>
  >(new Map());
  const subDashPrimitivesMap = useRef<
    Map<SubIndicatorType, WyckoffDashboardPrimitive>
  >(new Map());
  const mainPrimitiveRef = useRef<IndicatorTitlePrimitive | null>(null);
  const smcPrimitiveRef = useRef<SmcDrawPrimitive | null>(null);
  const smcBiasRef = useRef<Int8Array | null>(null);
  const wyckoffChartPrimRef = useRef<WyckoffChartPrimitive | null>(null);
  const wyckoffResultRef = useRef<WyckoffResult | null>(null);
  const pftJawRef = useRef<ISeriesApi<"Line"> | null>(null);
  const pftTeethRef = useRef<ISeriesApi<"Line"> | null>(null);
  const pftLipsRef = useRef<ISeriesApi<"Line"> | null>(null);
  const pftChartPrimRef = useRef<ProfitunityChartPrimitive | null>(null);
  const pftDashPrimRef = useRef<WyckoffDashboardPrimitive | null>(null);
  const pftZoneRef = useRef<Int8Array | null>(null);
  const pftResultRef = useRef<ProfitunityResult | null>(null);
  const fibStopSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const fibPrimRef = useRef<FibStopChartPrimitive | null>(null);
  const fibResultRef = useRef<FtsResult | null>(null);
  // 流动性结构与订单流
  const lqdPrimRef = useRef<LiquidityChartPrimitive | null>(null);
  const lqdDashPrimRef = useRef<WyckoffDashboardPrimitive | null>(null);
  const lqdResultRef = useRef<LqdResult | null>(null);
  const [isChartReady, setIsChartReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hoverData, setHoverData] = useState<any>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [chartWidth, setChartWidth] = useState(1000);
  const [dataVersion, setDataVersion] = useState(0);
  // 逐笔 Delta 探测结果（null = 无逐笔数据，回落K线估算）
  const [tickDeltaMap, setTickDeltaMap] = useState<Map<
    string,
    { buy: number; sell: number }
  > | null>(null);
  const dataRef = useRef<any[]>([]);
  const klineDataRef = useRef<any[]>([]);
  const indicatorDataRef = useRef<any[]>([]);
  const hasMoreRef = useRef(true);
  const firstDateRef = useRef<string | null>(null);
  const isFetchingRef = useRef(false);
  const loadDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const symbolRef = useRef(symbol);
  const themeRef = useRef(theme);
  const overlaysRef = useRef(overlays);
  const subIndicatorsRef = useRef(subIndicators);
  const anchorDateRef = useRef(anchorDate);
  const stockNameRef = useRef(stockName);
  const paramsRef = useRef(indicatorParams);
  const onSwitchSymbolRef = useRef(onSwitchSymbol);
  const onOpenParamsRef = useRef(onOpenParams);
  const adjustTypeRef = useRef(adjustType);

  useEffect(() => {
    symbolRef.current = symbol;
  }, [symbol]);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  useEffect(() => {
    overlaysRef.current = overlays;
  }, [overlays]);
  useEffect(() => {
    subIndicatorsRef.current = subIndicators;
  }, [subIndicators]);
  useEffect(() => {
    anchorDateRef.current = anchorDate;
  }, [anchorDate]);
  useEffect(() => {
    stockNameRef.current = stockName;
  }, [stockName]);
  useEffect(() => {
    paramsRef.current = indicatorParams;
  }, [indicatorParams]);
  useEffect(() => {
    onSwitchSymbolRef.current = onSwitchSymbol;
  }, [onSwitchSymbol]);
  useEffect(() => {
    onOpenParamsRef.current = onOpenParams;
  }, [onOpenParams]);
  useEffect(() => {
    adjustTypeRef.current = adjustType;
  }, [adjustType]);

  const loadHistoryRef = useRef<() => void>(() => {});

  const formatNum = (num: number | undefined | null) =>
    num === undefined || num === null || isNaN(num) ? "-" : num.toFixed(2);

  const adjustRightScale = (visible: boolean) => {
    if (chartRef.current) {
      chartRef.current.applyOptions({
        rightPriceScale: { minimumWidth: visible ? 200 : 60 },
      });
    }
  };

  const refreshWatermarkText = (currentHover: any) => {
    const colors = themes[themeRef.current];
    if (mainPrimitiveRef.current) {
      const parts: TitlePart[] = [];
      if (stockNameRef.current)
        parts.push({
          text: `[${stockNameRef.current}]`,
          color: colors.textColor,
        });
      if (overlaysRef.current.sma) {
        const smaWins = parseMultiLines(paramsRef.current, "sma", [20, 60]);
        smaWins.forEach((w, i) => {
          parts.push({
            text: `SMA${w}: ${formatNum(currentHover?.[`sma_${w}`])}`,
            color: SMA_COLORS[i % SMA_COLORS.length],
            target: i === 0 ? "sma" : undefined,
          });
        });
      }
      if (overlaysRef.current.kama) {
        const kamaWins = parseMultiLines(paramsRef.current, "kama", [10]);
        kamaWins.forEach((w, i) => {
          parts.push({
            text: `KAMA${w}: ${formatNum(currentHover?.[`kama_${w}`])}`,
            color: KAMA_COLORS[i % KAMA_COLORS.length],
            target: i === 0 ? "kama" : undefined,
          });
        });
      }
      if (overlaysRef.current.boll) {
        parts.push({ text: "BOLL", color: "gray", target: "boll" });
        parts.push({
          text: `上轨: ${formatNum(currentHover?.boll_upper)}`,
          color: "gray",
        });
        parts.push({
          text: `下轨: ${formatNum(currentHover?.boll_lower)}`,
          color: "gray",
        });
      }
      if (overlaysRef.current.avwap) {
        const a = currentHover?.avwap,
          cl = currentHover?.close;
        const col =
          a != null && cl != null && Number.isFinite(a) && Number.isFinite(cl)
            ? cl > a
              ? AVWAP_BULL
              : cl < a
                ? AVWAP_BEAR
                : AVWAP_NEUTRAL
            : "magenta";
        parts.push({
          text: `AVWAP: ${formatNum(a)}`,
          color: col,
          target: "avwap",
        });
        if (String(paramsRef.current["avwap_bands"] ?? "off") === "on") {
          parts.push({
            text: `上带: ${formatNum(currentHover?.avwap_upper)}`,
            color: AVWAP_BANDS_COLOR,
          });
          parts.push({
            text: `下带: ${formatNum(currentHover?.avwap_lower)}`,
            color: AVWAP_BANDS_COLOR,
          });
        }
      }
      if (overlaysRef.current.smc) {
        parts.push({ text: "SMC", color: colors.textColor, target: "smc" });
      }
      if (overlaysRef.current.profitunity) {
        parts.push({
          text: "PFT",
          color: colors.textColor,
          target: "profitunity",
        });
        const pr = pftResultRef.current;
        if (pr) {
          const jc = safeColor(
            String(paramsRef.current["profitunity_jaw_color"] ?? ""),
            "#ab47bc",
          );
          const tc = safeColor(
            String(paramsRef.current["profitunity_teeth_color"] ?? ""),
            "#ff9800",
          );
          const lc = safeColor(
            String(paramsRef.current["profitunity_lips_color"] ?? ""),
            "#ffd700",
          );
          parts.push({ text: `下颌 ${formatNum(pr.last.jawD)}`, color: jc });
          parts.push({ text: `牙齿 ${formatNum(pr.last.teethD)}`, color: tc });
          parts.push({ text: `嘴唇 ${formatNum(pr.last.lipsD)}`, color: lc });
        }
      }
      if (overlaysRef.current.fibstop) {
        const fr = fibResultRef.current;
        const up = safeColor(
          String(paramsRef.current["fibstop_up_color"] ?? ""),
          "#089981",
        );
        const dn = safeColor(
          String(paramsRef.current["fibstop_down_color"] ?? ""),
          "#f23645",
        );
        const d0 = fr ? fr.last.dir : 0;
        parts.push({ text: "FTS", color: colors.textColor, target: "fibstop" });
        parts.push({
          text: ` ${d0 === 1 ? "▲" : "▼"} ${formatNum(fr ? fr.last.stop : NaN)}`,
          color: d0 === 1 ? up : dn,
        });
      }
      // 流动性结构与订单流图例
      if (overlaysRef.current.liquidity) {
        const lr = lqdResultRef.current;
        parts.push({
          text: "LIQ",
          color: colors.textColor,
          target: "liquidity",
        });
        if (lr?.hasData && lqdProbeDoneRef.current) {
          // ★ 与主图门控保持一致
          parts.push({
            text: ` POC ${formatNum(lr.pocPrice)}`,
            color: "#ff9800",
          });
        }
      }
      mainPrimitiveRef.current.updateParts(parts);
    }
    activeSubIndicatorsRef.current.forEach((id) => {
      const p = subPrimitivesMap.current.get(id);
      if (!p) return;
      let parts: TitlePart[] = [];
      if (id === "volume") {
        const fmtHands = (v: any) => {
          const n = Number(v);
          return Number.isFinite(n)
            ? (n / 100 / 10000).toFixed(2) + "万手"
            : "-";
        };
        parts = [
          {
            text: `VOL: ${currentHover?.vol != null ? (Number(currentHover.vol) / 100).toFixed(0) + "手" : "-"}`,
            color: colors.textColor,
            target: "volume",
          },
        ];
        const periods = String(paramsRef.current["vol_ma"] ?? VOL_MA_DEFAULT)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        (["vol_ma1", "vol_ma2", "vol_ma3"] as const).forEach((key, i) => {
          if (!periods[i]) return;
          parts.push({
            text: `MA${periods[i]}: ${fmtHands(currentHover?.[key])}`,
            color: VOL_MA_COLORS[i],
          });
        });
      } else if (id === "macd") {
        const h = Number(currentHover?.macd_hist);
        parts = [
          {
            text: `MACD: ${isNaN(h) ? "-" : h.toFixed(2)}`,
            color: colors.textColor,
            target: "macd",
          },
          {
            text: `DIF: ${formatNum(currentHover?.macd_dif)}`,
            color: "orange",
          },
          {
            text: `DEA: ${formatNum(currentHover?.macd_dea)}`,
            color: "yellow",
          },
        ];
      } else if (id === "kdj") {
        parts = [
          {
            text: `K: ${formatNum(currentHover?.kdj_k)}`,
            color: themeRef.current === "dark" ? "white" : "#333333",
            target: "kdj",
          },
          { text: `D: ${formatNum(currentHover?.kdj_d)}`, color: "yellow" },
          { text: `J: ${formatNum(currentHover?.kdj_j)}`, color: "magenta" },
        ];
      } else if (id === "cvd") {
        parts = [
          {
            text: `CVD: ${currentHover?.cvd?.toLocaleString() || "-"}`,
            color: "#2962ff",
            target: "cvd",
          },
        ];
      } else if (id === "delta") {
        const d = Number(currentHover?.delta);
        parts = [
          {
            text: `Delta: ${isNaN(d) ? "-" : Math.round(d).toLocaleString()}`,
            color: isNaN(d)
              ? colors.textColor
              : d >= 0
                ? colors.upColor
                : colors.downColor,
            target: "delta",
          },
        ];
      } else if (id === "squeeze") {
        const on = !!currentHover?.squeeze_on;
        parts = [
          {
            text: `SQZ: ${Number(currentHover?.squeeze_momentum || 0).toFixed(4)}${on ? " 【挤压中】" : ""}`,
            color: on ? "#ffeb3b" : colors.textColor,
            target: "squeeze",
          },
        ];
      } else if (id === "wyckoff") {
        const r = wyckoffResultRef.current;
        const bull = safeColor(
          String(paramsRef.current["wyckoff_bull_color"] ?? ""),
          "#089981",
        );
        const bear = safeColor(
          String(paramsRef.current["wyckoff_bear_color"] ?? ""),
          "#f23645",
        );
        const live = r?.live ?? null;
        parts = [
          { text: "WYCK", color: colors.textColor, target: "wyckoff" },
          {
            text: live
              ? ` ${live.dir === 1 ? "多头波动" : "空头波动"}: ${formatAmount(live.volumeSoFar)}`
              : " -",
            color: live ? (live.dir === 1 ? bull : bear) : colors.textColor,
          },
        ];
      }
      p.updateParts(parts);
    });
  };

  // K 线染色：Profitunity 区域染色 > SMC K 线染色 > 主题默认
  const applyCandleData = () => {
    if (!candleSeriesRef.current) return;
    const data = dataRef.current;
    const fd = (d: any) => String(d).substring(0, 10);
    const safeNum = (v: any) =>
      Number.isFinite(v) && v !== null ? Number(v) : null;
    const colors = themes[themeRef.current];
    const colorOn =
      overlaysRef.current.smc &&
      String(paramsRef.current["smc_color_candles"] ?? "off") === "on";
    const bias = colorOn ? smcBiasRef.current : null;
    const pftZoneOn =
      overlaysRef.current.profitunity &&
      String(paramsRef.current["profitunity_zone_bars"] ?? "on") === "on";
    const pftZone = pftZoneOn ? pftZoneRef.current : null;
    const pBull = safeColor(
      String(paramsRef.current["profitunity_bull_color"] ?? ""),
      "#089981",
    );
    const pBear = safeColor(
      String(paramsRef.current["profitunity_bear_color"] ?? ""),
      "#f23645",
    );
    const pGray = safeColor(
      String(paramsRef.current["profitunity_gray_color"] ?? ""),
      "#787b86",
    );
    candleSeriesRef.current.setData(
      data.map((i, idx) => {
        const base = {
          time: fd(i.trade_date),
          open: safeNum(i.open) || 0,
          high: safeNum(i.high) || 0,
          low: safeNum(i.low) || 0,
          close: safeNum(i.close) || 0,
        };
        if (pftZone && idx < pftZone.length) {
          const z = pftZone[idx];
          const c = z === 1 ? pBull : z === -1 ? pBear : pGray;
          return { ...base, color: c, borderColor: c, wickColor: c };
        }
        if (bias && idx < bias.length) {
          const c = bias[idx] === 1 ? colors.upColor : colors.downColor;
          return { ...base, color: c, borderColor: c, wickColor: c };
        }
        return base;
      }),
    );
  };

  // 按 id 更新单个副图指标的 series 数据
  const updateSubSeriesById = (id: SubIndicatorType) => {
    if (id === "wyckoff") return;
    const s = subSeriesMap.current.get(id);
    if (!s || s.length === 0) return;
    const data = dataRef.current;
    if (data.length === 0) return;
    const colors = themes[themeRef.current];
    const fd = (d: any) => String(d).substring(0, 10);
    const safeNum = (v: any) =>
      Number.isFinite(v) && v !== null ? Number(v) : null;
    const clean = (arr: any[]) =>
      arr.filter((item) => item.value !== null && item.value !== undefined);
    if (id === "volume") {
      s[0].setData(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: safeNum(i.vol) || 0,
          color: i.close >= i.open ? colors.upColor : colors.downColor,
        })),
      );
      s[1]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.vol_ma1),
          })),
        ),
      );
      s[2]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.vol_ma2),
          })),
        ),
      );
      s[3]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.vol_ma3),
          })),
        ),
      );
    } else if (id === "macd") {
      s[0].setData(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: safeNum(i.macd_hist) || 0,
          color: (i.macd_hist || 0) >= 0 ? colors.upColor : colors.downColor,
        })),
      );
      s[1]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.macd_dif),
          })),
        ),
      );
      s[2]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.macd_dea),
          })),
        ),
      );
    } else if (id === "kdj") {
      s[0]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.kdj_k),
          })),
        ),
      );
      s[1]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.kdj_d),
          })),
        ),
      );
      s[2]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.kdj_j),
          })),
        ),
      );
    } else if (id === "cvd") {
      s[0]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.cvd) })),
        ),
      );
    } else if (id === "delta") {
      s[0]?.setData(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: safeNum(i.delta) || 0,
          color: (i.delta || 0) >= 0 ? colors.upColor : colors.downColor,
        })),
      );
    } else if (id === "squeeze") {
      s[0]?.setData(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: safeNum(i.squeeze_momentum) || 0,
          color: i.squeeze_on
            ? "#ffeb3b"
            : (safeNum(i.squeeze_momentum) || 0) >= 0
              ? colors.upColor
              : colors.downColor,
        })),
      );
      s[1]?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: i.squeeze_on ? 0 : null,
          })),
        ),
      );
    }
  };

  const updateAllSeries = () => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    const indMap = new Map();
    indicatorDataRef.current.forEach((row) => indMap.set(row.trade_date, row));
    const merged = klineDataRef.current.map((k) => {
      const ind = indMap.get(k.trade_date) || {};
      return { ...k, ...ind };
    });
    const data = [...merged]
      .sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
      .filter(
        (item, index, self) =>
          index === 0 ||
          String(item.trade_date) !== String(self[index - 1].trade_date),
      );
    dataRef.current = data;
    setDataVersion((v) => v + 1);
    const fd = (d: any) => String(d).substring(0, 10);
    const safeNum = (v: any) =>
      Number.isFinite(v) && v !== null ? Number(v) : null;
    const clean = (arr: any[]) =>
      arr.filter((item) => item.value !== null && item.value !== undefined);
    try {
      applyCandleData();

      const smaWins = parseMultiLines(paramsRef.current, "sma", [20, 60]);
      smaWins.forEach((w, i) => {
        const s = smaSeriesPoolRef.current[i];
        if (!s) return;
        s.setData(
          clean(
            data.map((r) => ({
              time: fd(r.trade_date),
              value: safeNum(r[`sma_${w}`]),
            })),
          ),
        );
        s.applyOptions({ visible: overlaysRef.current.sma });
      });
      for (let i = smaWins.length; i < 4; i++) {
        smaSeriesPoolRef.current[i]?.applyOptions({ visible: false });
      }

      const kamaWins = parseMultiLines(paramsRef.current, "kama", [10]);
      kamaWins.forEach((w, i) => {
        const s = kamaSeriesPoolRef.current[i];
        if (!s) return;
        s.setData(
          clean(
            data.map((r) => ({
              time: fd(r.trade_date),
              value: safeNum(r[`kama_${w}`]),
            })),
          ),
        );
        s.applyOptions({ visible: overlaysRef.current.kama });
      });
      for (let i = kamaWins.length; i < 4; i++) {
        kamaSeriesPoolRef.current[i]?.applyOptions({ visible: false });
      }

      bollUpperRef.current?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.boll_upper),
          })),
        ),
      );
      bollLowerRef.current?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.boll_lower),
          })),
        ),
      );
      avwapSeriesRef.current?.setData(
        data
          .filter((i) => safeNum(i.avwap) !== null)
          .map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.avwap) as number,
            color:
              i.close > i.avwap
                ? AVWAP_BULL
                : i.close < i.avwap
                  ? AVWAP_BEAR
                  : AVWAP_NEUTRAL,
          })),
      );
      avwapUpperRef.current?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.avwap_upper),
          })),
        ),
      );
      avwapLowerRef.current?.setData(
        clean(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.avwap_lower),
          })),
        ),
      );

      activeSubIndicatorsRef.current.forEach((id) => updateSubSeriesById(id));

      refreshWatermarkText(data.length > 0 ? data[data.length - 1] : null);
    } catch (e) {
      console.warn("渲染拦截", e);
    }
  };

  const fetchAllData = async (
    before_date: string | null = null,
    isAppend = false,
  ) => {
    try {
      const klineUrl = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbol}&limit=300${before_date ? `&before_date=${before_date}` : ""}&adjust_type=${adjustType}`;
      const indicators: Record<string, string> = { ...paramsRef.current };
      indicators.sma = parseMultiLines(paramsRef.current, "sma", [20, 60]).join(
        ",",
      );
      indicators.kama = parseMultiLines(paramsRef.current, "kama", [10]).join(
        ",",
      );
      const payload = {
        symbol: symbol,
        limit: 300,
        before_date: before_date,
        anchor_date: anchorDate,
        indicators,
        adjust_type: adjustType,
      };
      const [klineRes, indRes] = await Promise.all([
        fetch(klineUrl).then((r) => r.json()),
        fetch(`${import.meta.env.VITE_API_URL}/indicators`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }).then((r) => r.json()),
      ]);
      if (klineRes?.code === 200 && indRes?.code === 200) {
        if (isAppend) {
          klineDataRef.current = [...klineRes.data, ...klineDataRef.current];
          indicatorDataRef.current = [
            ...indRes.data,
            ...indicatorDataRef.current,
          ];
        } else {
          klineDataRef.current = klineRes.data || [];
          indicatorDataRef.current = indRes.data || [];
        }
        if (klineDataRef.current.length > 0) {
          firstDateRef.current = String(
            klineDataRef.current[0].trade_date,
          ).substring(0, 10);
        }
        updateAllSeries();
        if (!isAppend && chartRef.current && candleSeriesRef.current) {
          chartRef.current
            .priceScale("right")
            .applyOptions({ autoScale: true });
          //chartRef.current.timeScale().fitContent();
        }
      } else {
        console.error("后端返回数据异常", { klineRes, indRes });
      }
    } catch (err) {
      console.error("数据拉取失败:", err);
    }
  };

  // 1. 初始化图表
  useEffect(() => {
    if (!chartContainerRef.current) return;
    const containerEl = chartContainerRef.current;
    const chart = createChart(containerEl, {
      autoSize: true,
      crosshair: { mode: 0 },
      timeScale: { timeVisible: true, secondsVisible: false },
      layout: { fontSize: 12, attributionLogo: false },
      rightPriceScale: { minimumWidth: isVpvrVisible ? 200 : 60 },
    });
    const resizeObserver = new ResizeObserver((entries) => {
      if (entries[0]) setChartWidth(entries[0].contentRect.width);
    });
    resizeObserver.observe(containerEl);
    candleSeriesRef.current = chart.addSeries(CandlestickSeries, {
      borderVisible: false,
      lastValueVisible: true,
    });

    for (let i = 0; i < 4; i++) {
      smaSeriesPoolRef.current[i] = chart.addSeries(LineSeries, {
        color: SMA_COLORS[i],
        lineWidth: 1,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        visible: false,
      });
    }
    for (let i = 0; i < 4; i++) {
      kamaSeriesPoolRef.current[i] = chart.addSeries(LineSeries, {
        color: KAMA_COLORS[i],
        lineWidth: 1,
        crosshairMarkerVisible: false,
        lastValueVisible: false,
        priceLineVisible: false,
        visible: false,
      });
    }

    bollUpperRef.current = chart.addSeries(LineSeries, {
      color: "gray",
      lineWidth: 1,
      lineStyle: 2,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    bollLowerRef.current = chart.addSeries(LineSeries, {
      color: "gray",
      lineWidth: 1,
      lineStyle: 2,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    avwapSeriesRef.current = chart.addSeries(LineSeries, {
      color: "magenta",
      lineWidth: 2,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    avwapUpperRef.current = chart.addSeries(LineSeries, {
      color: AVWAP_BANDS_COLOR,
      lineWidth: 1,
      lineStyle: 2,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      visible: false,
    });
    avwapLowerRef.current = chart.addSeries(LineSeries, {
      color: AVWAP_BANDS_COLOR,
      lineWidth: 1,
      lineStyle: 2,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      visible: false,
    });

    // Profitunity：3 条鳄鱼线
    pftJawRef.current = chart.addSeries(LineSeries, {
      color: "#ab47bc",
      lineWidth: 1,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      visible: false,
    });
    pftTeethRef.current = chart.addSeries(LineSeries, {
      color: "#ff9800",
      lineWidth: 1,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      visible: false,
    });
    pftLipsRef.current = chart.addSeries(LineSeries, {
      color: "#ffd700",
      lineWidth: 1,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      visible: false,
    });

    // 斐波那契移动止损：止损折线
    fibStopSeriesRef.current = chart.addSeries(LineSeries, {
      lineWidth: 2,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      visible: false,
    });

    const currentColors = themes[themeRef.current];
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: currentColors.background },
        textColor: currentColors.textColor,
      },
      grid: {
        vertLines: { color: currentColors.gridLines },
        horzLines: { color: currentColors.gridLines },
      },
    });
    candleSeriesRef.current.applyOptions({
      upColor: currentColors.upColor,
      downColor: currentColors.downColor,
      wickUpColor: currentColors.upColor,
      wickDownColor: currentColors.downColor,
    });

    const mainPrim = new IndicatorTitlePrimitive();
    mainPrim.updateColor(currentColors.textColor);
    mainPrim.updateBgColor(hexToRgba(currentColors.headerBg, 0.85));
    (candleSeriesRef.current as any).attachPrimitive(mainPrim);
    mainPrimitiveRef.current = mainPrim;

    const smcPrim = new SmcDrawPrimitive();
    (candleSeriesRef.current as any).attachPrimitive(smcPrim);
    smcPrimitiveRef.current = smcPrim;

    const wyckoffPrim = new WyckoffChartPrimitive();
    (candleSeriesRef.current as any).attachPrimitive(wyckoffPrim);
    wyckoffChartPrimRef.current = wyckoffPrim;

    const pftPrim = new ProfitunityChartPrimitive();
    (candleSeriesRef.current as any).attachPrimitive(pftPrim);
    pftChartPrimRef.current = pftPrim;
    const pftDash = new WyckoffDashboardPrimitive();
    (candleSeriesRef.current as any).attachPrimitive(pftDash);
    pftDashPrimRef.current = pftDash;

    const fibPrim = new FibStopChartPrimitive();
    (fibStopSeriesRef.current as any).attachPrimitive(fibPrim);
    fibPrimRef.current = fibPrim;

    // 流动性结构与订单流：绘制 Primitive + 信息面板（挂主窗格K线系列）
    const lqdPrim = new LiquidityChartPrimitive();
    (candleSeriesRef.current as any).attachPrimitive(lqdPrim);
    lqdPrimRef.current = lqdPrim;
    const lqdDash = new WyckoffDashboardPrimitive();
    (candleSeriesRef.current as any).attachPrimitive(lqdDash);
    lqdDashPrimRef.current = lqdDash;

    chartRef.current = chart;
    chart.panes()[0].setHeight(400);
    setIsChartReady(true);

    let downPos: { x: number; y: number } | null = null;
    const onContainerMouseDown = (e: MouseEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
    };

    const hitGear = (
      container: HTMLElement,
      c: IChartApi,
      x: number,
      y: number,
    ): string | null => {
      const tops = measurePaneTops(container, c);
      let paneIdx = -1;
      for (let i = tops.length - 1; i >= 0; i--) {
        if (y >= tops[i]) {
          paneIdx = i;
          break;
        }
      }
      if (paneIdx < 0) return null;
      const relY = y - tops[paneIdx];
      const zones =
        paneIdx === 0
          ? (mainPrimitiveRef.current?.getGearZones() ?? [])
          : (subPrimitivesMap.current
              .get(activeSubIndicatorsRef.current[paneIdx - 1])
              ?.getGearZones() ?? []);
      for (const z of zones) {
        if (x >= z.x1 && x <= z.x2 && relY >= z.y1 && relY <= z.y2) {
          return paneIdx === 0
            ? z.target
            : activeSubIndicatorsRef.current[paneIdx - 1] || null;
        }
      }
      return null;
    };

    const onContainerClick = (e: MouseEvent) => {
      const c = chartRef.current;
      if (!c || !(e.target instanceof HTMLCanvasElement)) return;
      if (
        downPos &&
        (Math.abs(e.clientX - downPos.x) > 4 ||
          Math.abs(e.clientY - downPos.y) > 4)
      )
        return;
      const rect = containerEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const target = hitGear(containerEl, c, x, y);
      if (target && onOpenParamsRef.current) onOpenParamsRef.current(target);
    };

    const onContainerMouseMove = (e: MouseEvent) => {
      const c = chartRef.current;
      if (!c || !(e.target instanceof HTMLCanvasElement)) return;
      const rect = containerEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      setMousePos({ x, y });
      const inGear = hitGear(containerEl, c, x, y) !== null;
      const el = e.target as HTMLElement;
      const want = inGear ? "pointer" : "";
      if (el.style.cursor !== want) el.style.cursor = want;
    };

    containerEl.addEventListener("mousedown", onContainerMouseDown);
    containerEl.addEventListener("click", onContainerClick);
    containerEl.addEventListener("mousemove", onContainerMouseMove);

    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (!param.point || !param.time) {
        setHoverData(null);
        if (dataRef.current.length > 0)
          refreshWatermarkText(dataRef.current[dataRef.current.length - 1]);
        return;
      }
      const dateStr = String(param.time).substring(0, 10);
      const idx = dataRef.current.findIndex(
        (d) => String(d.trade_date).substring(0, 10) === dateStr,
      );
      if (idx !== -1) {
        const d = dataRef.current[idx];
        const prevClose = idx > 0 ? dataRef.current[idx - 1].close : d.open;
        const currentHover = {
          ...d,
          prevClose,
          amplitude: ((d.high - d.low) / prevClose) * 100,
        };
        setHoverData(currentHover);
        refreshWatermarkText(currentHover);
      }
    });

    chart
      .timeScale()
      .subscribeVisibleLogicalRangeChange((range: LogicalRange | null) => {
        if (
          !range ||
          isFetchingRef.current ||
          !hasMoreRef.current ||
          dataRef.current.length === 0
        )
          return;
        if (range.from < 5) {
          if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
          loadDebounceRef.current = setTimeout(
            () => loadHistoryRef.current(),
            200,
          );
        }
      });

    return () => {
      containerEl.removeEventListener("mousedown", onContainerMouseDown);
      containerEl.removeEventListener("click", onContainerClick);
      containerEl.removeEventListener("mousemove", onContainerMouseMove);
      chart.remove();
      resizeObserver.disconnect();
      if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
      smcPrimitiveRef.current = null;
      wyckoffChartPrimRef.current = null;
      pftChartPrimRef.current = null;
      pftDashPrimRef.current = null;
      pftZoneRef.current = null;
      pftJawRef.current = null;
      pftTeethRef.current = null;
      pftLipsRef.current = null;
      fibStopSeriesRef.current = null;
      fibPrimRef.current = null;
      lqdPrimRef.current = null;
      lqdDashPrimRef.current = null;
      subDashPrimitivesMap.current.clear();
      smaSeriesPoolRef.current = [null, null, null, null];
      kamaSeriesPoolRef.current = [null, null, null, null];
    };
  }, []);

  // 2. 全局键盘快捷键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      )
        return;
      const chart = chartRef.current;
      if (!chart) return;
      const timeScale = chart.timeScale();
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const visibleRange = timeScale.getVisibleLogicalRange();
        if (visibleRange) {
          const shift = e.key === "ArrowLeft" ? -1 : 1;
          timeScale.setVisibleLogicalRange({
            from: visibleRange.from + shift,
            to: visibleRange.to + shift,
          });
        }
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const currentSpacing = timeScale.options().barSpacing;
        let newSpacing = currentSpacing;
        if (e.key === "ArrowUp") newSpacing = currentSpacing * 1.1;
        if (e.key === "ArrowDown") newSpacing = currentSpacing * 0.9;
        timeScale.applyOptions({ barSpacing: Math.max(1, newSpacing) });
      }
      if (e.key === "PageUp" || e.key === "PageDown") {
        e.preventDefault();
        if (onSwitchSymbolRef.current) {
          onSwitchSymbolRef.current(e.key === "PageUp" ? "up" : "down");
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // 3. 监听 VPVR
  useEffect(() => {
    adjustRightScale(isVpvrVisible);
  }, [isVpvrVisible]);

  // 4. 动态增删副图（不重载数据、不重置视图；含空窗格自愈检测）
  useEffect(() => {
    if (!chartRef.current || !isChartReady) return;
    const chart = chartRef.current;
    const colors = themes[themeRef.current];
    const savedRange = chart.timeScale().getVisibleLogicalRange();
    let changed = false;
    const toRemove = activeSubIndicatorsRef.current.filter(
      (id) => !subIndicators.includes(id),
    );
    for (const id of toRemove) {
      const seriesList = subSeriesMap.current.get(id);
      const panesBefore = chart.panes().length;
      if (seriesList) {
        for (const s of seriesList) {
          try {
            chart.removeSeries(s);
          } catch {
            /* 已移除则忽略 */
          }
        }
      }
      if (chart.panes().length === panesBefore) {
        const paneIndex = activeSubIndicatorsRef.current.indexOf(id) + 1;
        try {
          chart.removePane(paneIndex);
        } catch {
          /* ignore */
        }
      }
      subSeriesMap.current.delete(id);
      subPrimitivesMap.current.delete(id);
      subDashPrimitivesMap.current.delete(id);
      activeSubIndicatorsRef.current = activeSubIndicatorsRef.current.filter(
        (x) => x !== id,
      );
      changed = true;
    }
    const toAdd = subIndicators.filter(
      (id) => !activeSubIndicatorsRef.current.includes(id),
    );
    for (const id of toAdd) {
      const paneIndex = activeSubIndicatorsRef.current.length + 1;
      const prim = new IndicatorTitlePrimitive();
      prim.updateColor(colors.textColor);
      prim.updateBgColor(hexToRgba(colors.headerBg, 0.85));
      if (id === "volume") {
        const s = chart.addSeries(
          HistogramSeries,
          {
            priceFormat: { type: "volume" },
            priceScaleId: "vol_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const ma1 = chart.addSeries(
          LineSeries,
          {
            color: VOL_MA_COLORS[0],
            lineWidth: 1,
            priceScaleId: "vol_scale",
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        const ma2 = chart.addSeries(
          LineSeries,
          {
            color: VOL_MA_COLORS[1],
            lineWidth: 1,
            priceScaleId: "vol_scale",
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        const ma3 = chart.addSeries(
          LineSeries,
          {
            color: VOL_MA_COLORS[2],
            lineWidth: 1,
            priceScaleId: "vol_scale",
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [s, ma1, ma2, ma3]);
        (s as any).attachPrimitive(prim);
      } else if (id === "macd") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceScaleId: "macd_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const d = chart.addSeries(
          LineSeries,
          {
            color: "orange",
            lineWidth: 1,
            priceScaleId: "macd_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const e = chart.addSeries(
          LineSeries,
          {
            color: "yellow",
            lineWidth: 1,
            priceScaleId: "macd_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h, d, e]);
        (h as any).attachPrimitive(prim);
      } else if (id === "kdj") {
        const k = chart.addSeries(
          LineSeries,
          {
            color: "white",
            lineWidth: 1,
            priceScaleId: "kdj_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const d = chart.addSeries(
          LineSeries,
          {
            color: "yellow",
            lineWidth: 1,
            priceScaleId: "kdj_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const j = chart.addSeries(
          LineSeries,
          {
            color: "magenta",
            lineWidth: 1,
            priceScaleId: "kdj_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [k, d, j]);
        (k as any).attachPrimitive(prim);
      } else if (id === "cvd") {
        const l = chart.addSeries(
          LineSeries,
          {
            color: "#2962ff",
            lineWidth: 2,
            priceScaleId: "cvd_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [l]);
        (l as any).attachPrimitive(prim);
      } else if (id === "delta") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceScaleId: "delta_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h]);
        (h as any).attachPrimitive(prim);
      } else if (id === "squeeze") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceScaleId: "sqz_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const l = chart.addSeries(
          LineSeries,
          {
            color: "yellow",
            lineWidth: 2,
            lineStyle: 1,
            priceScaleId: "sqz_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h, l]);
        (h as any).attachPrimitive(prim);
      } else if (id === "wyckoff") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceFormat: { type: "volume" },
            priceScaleId: "wyck_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h]);
        (h as any).attachPrimitive(prim);
        const dash = new WyckoffDashboardPrimitive();
        (h as any).attachPrimitive(dash);
        subDashPrimitivesMap.current.set(id, dash);
      }
      subPrimitivesMap.current.set(id, prim);
      activeSubIndicatorsRef.current.push(id);
      chart.panes()[paneIndex].setHeight(id === "wyckoff" ? 180 : 110);
      updateSubSeriesById(id);
      changed = true;
    }
    if (changed && savedRange) {
      try {
        chart.timeScale().setVisibleLogicalRange(savedRange);
      } catch {
        /* ignore */
      }
    }
  }, [subIndicators, isChartReady]);

  // 5. 初始加载与翻页
  useEffect(() => {
    if (!isChartReady || !chartRef.current) return;
    setLoading(true);
    klineDataRef.current = [];
    indicatorDataRef.current = [];
    dataRef.current = [];
    firstDateRef.current = null;
    hasMoreRef.current = true;
    isFetchingRef.current = false;
    chartRef.current.timeScale().applyOptions({
      rightOffset: 5,
      barSpacing: 6,
      fixLeftEdge: false,
      fixRightEdge: false,
    });
    fetchAllData(null, false).then(() => {
      setLoading(false);
      if (chartRef.current) {
        chartRef.current.timeScale().scrollToRealTime();
      }
    });
  }, [symbol, anchorDate, isChartReady, adjustType]);

  // 6. 参数变化静默刷新
  const fetchSigRef = useRef<string>("");
  useEffect(() => {
    if (!isChartReady) return;
    const sig = Object.entries(indicatorParams)
      .filter(([k]) => !k.startsWith("liquidity_"))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join("&");
    if (fetchSigRef.current && sig === fetchSigRef.current) return;
    const isFirstRun = fetchSigRef.current === "";
    fetchSigRef.current = sig;
    if (isFirstRun) return; // ★ 首次由 effect 5 负责（同一窗口），避免挂载时双取 → 双重绘/双跳变
    fetchAllData(null, false);
  }, [indicatorParams, isChartReady]);

  // ============ SMC 计算链 ============
  const smcComputeParams = useMemo(
    () => ({
      swingsLength: Math.max(
        10,
        Number(indicatorParams.smc_swings_length ?? 50) || 50,
      ),
      confluenceFilter: indicatorParams.smc_confluence === "on",
      obFilter: (String(indicatorParams.smc_ob_filter ?? "ATR") ===
      "累计平均波幅"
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
    }),
    [indicatorParams],
  );

  const smcBars = useMemo<SmcBar[]>(() => {
    return dataRef.current.map((d) => ({
      time: Math.floor(
        Date.parse(`${String(d.trade_date).substring(0, 10)}T00:00:00Z`) / 1000,
      ),
      open: Number(d.open) || 0,
      high: Number(d.high) || 0,
      low: Number(d.low) || 0,
      close: Number(d.close) || 0,
    }));
  }, [dataVersion]);

  const smcResult = useMemo(
    () => computeSMC(smcBars, smcComputeParams),
    [smcBars, smcComputeParams],
  );

  const smcMtf = useMemo(() => computeMtfLevels(smcBars), [smcBars]);

  const smcView = useMemo<SmcResult | null>(() => {
    if (!overlays.smc) return null;
    return String(indicatorParams["smc_mode"] ?? "历史") === "当前"
      ? applyPresentMode(smcResult)
      : smcResult;
  }, [overlays.smc, smcResult, indicatorParams]);

  const smcDraw = useMemo<SmcDrawData>(() => {
    const empty: SmcDrawData = {
      structures: [],
      swingPoints: [],
      obs: [],
      equals: [],
      fvgs: [],
      trailing: null,
      zones: [],
      mtf: [],
    };
    if (!smcView) return empty;
    const P = (k: string, dflt: string) => String(indicatorParams[k] ?? dflt);
    const on = (k: string, dflt = "on") => P(k, dflt) === "on";
    const mono = P("smc_style", "彩色") === "单色";
    const cBull = mono ? SMC_MONO_BULL : SMC_BULL;
    const cBear = mono ? SMC_MONO_BEAR : SMC_BEAR;
    const sz = (k: string, dflt: string) => SMC_SIZE_MAP[P(k, dflt)] ?? 10;
    const clampCount = (k: string) =>
      Math.max(1, Math.min(20, Number(indicatorParams[k] ?? 5) || 5));

    const structures = smcView.structures
      .filter((s) => {
        const show = s.internal
          ? on("smc_show_internal")
          : on("smc_show_swing");
        if (!show) return false;
        const opt = s.internal
          ? P(
              s.dir === "bull" ? "smc_internal_bull" : "smc_internal_bear",
              "全部",
            )
          : P(s.dir === "bull" ? "smc_swing_bull" : "smc_swing_bear", "全部");
        return opt === "全部" || opt === smcKindText(s.kind);
      })
      .map((s) => ({
        startIdx: s.startIdx,
        endIdx: s.endIdx,
        level: s.level,
        dir: s.dir,
        internal: s.internal,
        text: smcKindText(s.kind),
        color: s.dir === "bull" ? cBull : cBear,
        size: s.internal
          ? sz("smc_internal_label", "极小")
          : sz("smc_swing_label", "小"),
      }));

    const swingPoints = on("smc_show_swing_points", "off")
      ? smcView.swingPoints.map((p) => ({
          idx: p.idx,
          price: p.price,
          text: p.text,
          color: p.text === "HL" || p.text === "LL" ? cBull : cBear,
          size: sz("smc_swing_label", "小"),
        }))
      : [];

    const obs: SmcDrawData["obs"] = [];
    if (on("smc_show_internal_ob")) {
      smcView.internalOBs
        .slice(0, clampCount("smc_internal_ob_count"))
        .forEach((ob) =>
          obs.push({
            startIdx: ob.startIdx,
            top: ob.top,
            bottom: ob.bottom,
            border: false,
            color: mono
              ? ob.dir === "bear"
                ? "rgba(93,96,107,0.2)"
                : "rgba(178,181,190,0.2)"
              : ob.dir === "bull"
                ? SMC_INTERNAL_OB_BULL
                : SMC_INTERNAL_OB_BEAR,
          }),
        );
    }
    if (on("smc_show_swing_ob", "off")) {
      smcView.swingOBs
        .slice(0, clampCount("smc_swing_ob_count"))
        .forEach((ob) =>
          obs.push({
            startIdx: ob.startIdx,
            top: ob.top,
            bottom: ob.bottom,
            border: true,
            color: mono
              ? ob.dir === "bear"
                ? "rgba(93,96,107,0.2)"
                : "rgba(178,181,190,0.2)"
              : ob.dir === "bull"
                ? SMC_SWING_OB_BULL
                : SMC_SWING_OB_BEAR,
          }),
        );
    }

    const equals = on("smc_show_equal")
      ? smcView.equalHLs.map((e) => ({
          idx1: e.idx1,
          price1: e.price1,
          idx2: e.idx2,
          price2: e.price2,
          kind: e.kind,
          color: mono
            ? e.kind === "EQH"
              ? cBear
              : cBull
            : e.kind === "EQH"
              ? SMC_BEAR
              : SMC_BULL,
          size: sz("smc_eq_label", "极小"),
        }))
      : [];

    const fvgs = on("smc_show_fvg", "off")
      ? smcView.fvgs.map((f) => ({
          startIdx: f.startIdx,
          extend: Math.max(0, Number(indicatorParams.smc_fvg_extend ?? 1) || 0),
          top: f.top,
          bottom: f.bottom,
          color: mono
            ? f.dir === "bull"
              ? "rgba(178,181,190,0.3)"
              : "rgba(93,96,107,0.3)"
            : f.dir === "bull"
              ? SMC_FVG_BULL
              : SMC_FVG_BEAR,
        }))
      : [];

    const trailing =
      on("smc_show_strong_weak") && smcView.trailing
        ? { ...smcView.trailing, bull: cBull, bear: cBear }
        : null;

    const zoneTextOf = (kind: string): string =>
      kind === "Premium" ? "溢价区" : kind === "Discount" ? "折价区" : "均衡区";
    const zones =
      on("smc_show_pd", "off") && smcView.zones.length > 0
        ? smcView.zones.map((z) => ({
            startIdx: z.startIdx,
            top: z.top,
            bottom: z.bottom,
            kind: zoneTextOf(z.kind),
            fill: mono
              ? z.kind === "Premium"
                ? "rgba(93,96,107,0.2)"
                : z.kind === "Discount"
                  ? "rgba(178,181,190,0.2)"
                  : "rgba(135,139,148,0.2)"
              : z.kind === "Premium"
                ? "rgba(242,54,69,0.2)"
                : z.kind === "Discount"
                  ? "rgba(8,153,129,0.2)"
                  : "rgba(135,139,148,0.2)",
            text: mono
              ? z.kind === "Premium"
                ? SMC_MONO_BEAR
                : z.kind === "Discount"
                  ? SMC_MONO_BULL
                  : "#878b94"
              : z.kind === "Premium"
                ? SMC_BEAR
                : z.kind === "Discount"
                  ? SMC_BULL
                  : "#878b94",
          }))
        : [];

    const mtf: SmcDrawData["mtf"] = [];
    const pushMtf = (
      lv: SmcMtfLevels["daily"],
      onKey: string,
      hi: string,
      lo: string,
    ) => {
      if (!on(onKey, "off") || !lv) return;
      mtf.push({ idx: lv.highIdx, price: lv.high, label: hi });
      mtf.push({ idx: lv.lowIdx, price: lv.low, label: lo });
    };
    pushMtf(smcMtf.daily, "smc_show_daily", "前日高", "前日低");
    pushMtf(smcMtf.weekly, "smc_show_weekly", "前周高", "前周低");
    pushMtf(smcMtf.monthly, "smc_show_monthly", "前月高", "前月低");

    return { structures, swingPoints, obs, equals, fvgs, trailing, zones, mtf };
  }, [smcView, smcMtf, indicatorParams]);

  useEffect(() => {
    if (!isChartReady) return;
    smcPrimitiveRef.current?.updateData(smcDraw);
  }, [smcDraw, isChartReady]);

  useEffect(() => {
    smcBiasRef.current =
      overlays.smc &&
      String(indicatorParams["smc_color_candles"] ?? "off") === "on"
        ? smcResult.candleBias
        : null;
    applyCandleData();
  }, [
    smcResult,
    overlays.smc,
    indicatorParams,
    isChartReady,
    dataVersion,
    theme,
  ]);

  // ============ Wyckoff 计算链 ============
  const wyckoffBars = useMemo<WyckoffBar[]>(() => {
    return dataRef.current.map((d) => ({
      time: Math.floor(
        Date.parse(`${String(d.trade_date).substring(0, 10)}T00:00:00Z`) / 1000,
      ),
      open: Number(d.open) || 0,
      high: Number(d.high) || 0,
      low: Number(d.low) || 0,
      close: Number(d.close) || 0,
      volume: Number(d.vol) || 0,
    }));
  }, [dataVersion]);

  const wyckoffComputeParams = useMemo<WyckoffComputeParams>(() => {
    const numOr = (v: any, d: number) => {
      const x = Number(v);
      return Number.isFinite(x) ? x : d;
    };
    const modeStr = String(
      indicatorParams["wyckoff_threshold_mode"] ?? "ATR 倍数",
    );
    return {
      thresholdMode:
        modeStr === "百分比"
          ? "percent"
          : modeStr === "点数"
            ? "points"
            : "atr",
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
  }, [indicatorParams]);

  const wyckoffResult = useMemo(
    () => computeWyckoffWave(wyckoffBars, wyckoffComputeParams),
    [wyckoffBars, wyckoffComputeParams],
  );
  wyckoffResultRef.current = wyckoffResult;

  const wyckoffDraw = useMemo<WyckoffDrawData>(() => {
    const empty: WyckoffDrawData = { segments: [], labels: [] };
    if (!subIndicators.includes("wyckoff")) return empty;
    const r = wyckoffResult;
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const bull = safeColor(P("wyckoff_bull_color", ""), "#089981");
    const bear = safeColor(P("wyckoff_bear_color", ""), "#f23645");
    const showZig = P("wyckoff_show_zigzag", "on") === "on";
    const showProv = P("wyckoff_show_provisional", "on") === "on";
    const showLabels = P("wyckoff_show_labels", "on") === "on";
    const fullDetail =
      P("wyckoff_label_detail", "成交量") === "成交量 + 推进幅度 + 时长";
    const tagReads = P("wyckoff_tag_reads", "on") === "on";
    const labelSize =
      WYCKOFF_LABEL_SIZE_MAP[P("wyckoff_label_size", "小")] ?? 11;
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
  }, [wyckoffResult, indicatorParams, subIndicators]);

  const wyckoffShowDash =
    String(indicatorParams["wyckoff_show_dash"] ?? "on") === "on";

  const wyckoffDashRows = useMemo<WyckoffDashRow[]>(() => {
    if (!subIndicators.includes("wyckoff") || !wyckoffShowDash) return [];
    const r = wyckoffResult;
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
    const thr =
      r.thresholdValue != null ? ` ≈ ${r.thresholdValue.toFixed(2)}` : "";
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
  }, [wyckoffResult, indicatorParams, subIndicators, wyckoffShowDash]);

  const wyckoffDashColors = useMemo<WyckoffDashColors>(() => {
    const c = themes[theme];
    return {
      bg: hexToRgba(c.background, 0.85),
      border: hexToRgba(c.textColor, 0.18),
      label: c.textColor,
      value: hexToRgba(c.textColor, 0.72),
      headerBg: "rgba(91,156,246,0.18)",
      headerText: c.textColor,
    };
  }, [theme]);
  const wyckoffDashPos = (WYCKOFF_DASH_POS_MAP[
    String(indicatorParams["wyckoff_dash_pos"] ?? "右上")
  ] ?? "top-right") as WyckoffDashPosition;
  const wyckoffDashFontPx =
    WYCKOFF_DASH_SIZE_MAP[
      String(indicatorParams["wyckoff_dash_size"] ?? "小")
    ] ?? 10;

  useEffect(() => {
    if (!isChartReady) return;
    wyckoffChartPrimRef.current?.updateData(wyckoffDraw);
    const s = subSeriesMap.current.get("wyckoff")?.[0];
    if (s) {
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
      const points: any[] = [];
      for (const c of wyckoffResult.columns) {
        const row = dataRef.current[c.idx];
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
      s.setData(points);
    }
    subDashPrimitivesMap.current
      .get("wyckoff")
      ?.update(
        wyckoffDashRows,
        wyckoffDashColors,
        wyckoffDashPos,
        wyckoffDashFontPx,
      );
  }, [
    wyckoffDraw,
    wyckoffResult,
    wyckoffDashRows,
    wyckoffDashColors,
    wyckoffDashPos,
    wyckoffDashFontPx,
    subIndicators,
    indicatorParams,
    isChartReady,
    dataVersion,
  ]);

  // ============ Profitunity 计算链 ============
  const pftBars = useMemo<PftBar[]>(() => {
    return dataRef.current.map((d) => ({
      open: Number(d.open) || 0,
      high: Number(d.high) || 0,
      low: Number(d.low) || 0,
      close: Number(d.close) || 0,
      volume: Number(d.vol) || 0,
    }));
  }, [dataVersion]);

  const pftParams = useMemo<ProfitunityParams>(() => {
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const intOr = (v: string, d: number) => {
      const x = Math.floor(Number(v));
      return Number.isFinite(x) && x >= 0 ? x : d;
    };
    const fltOr = (v: string, d: number) => {
      const x = Number(v);
      return Number.isFinite(x) ? x : d;
    };
    const sideStr = P("profitunity_side", "多空");
    return {
      jawLen: Math.max(1, intOr(P("profitunity_jaw_len", "13"), 13)),
      jawOff: Math.max(0, intOr(P("profitunity_jaw_off", "8"), 8)),
      teethLen: Math.max(1, intOr(P("profitunity_teeth_len", "8"), 8)),
      teethOff: Math.max(0, intOr(P("profitunity_teeth_off", "5"), 5)),
      lipsLen: Math.max(1, intOr(P("profitunity_lips_len", "5"), 5)),
      lipsOff: Math.max(0, intOr(P("profitunity_lips_off", "3"), 3)),
      side: sideStr === "仅多" ? "long" : sideStr === "关闭" ? "off" : "both",
      useWm1: P("profitunity_use_wm1", "on") === "on",
      angulation: Math.max(0, fltOr(P("profitunity_angulation", "1"), 1)),
      useWm2: P("profitunity_use_wm2", "on") === "on",
      useWm3: P("profitunity_use_wm3", "on") === "on",
      zoneFilter: P("profitunity_zone_filter", "on") === "on",
      exitMode:
        P("profitunity_exit_mode", "收盘穿越牙齿线") === "反向分形"
          ? "fractal"
          : "teeth",
    };
  }, [indicatorParams]);

  const pftResult = useMemo(
    () => computeProfitunity(pftBars, pftParams),
    [pftBars, pftParams],
  );
  pftResultRef.current = pftResult;

  const pftDraw = useMemo<PftDrawData>(() => {
    const empty: PftDrawData = { segments: [], bubbles: [], glyphs: [] };
    if (!overlays.profitunity) return empty;
    const r = pftResult;
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const bull = safeColor(P("profitunity_bull_color", ""), "#089981");
    const bear = safeColor(P("profitunity_bear_color", ""), "#f23645");
    const gray = safeColor(P("profitunity_gray_color", ""), "#787b86");
    const jc = safeColor(P("profitunity_jaw_color", ""), "#ab47bc");
    const tc = safeColor(P("profitunity_teeth_color", ""), "#ff9800");
    const lc = safeColor(P("profitunity_lips_color", ""), "#ffd700");
    const showAlli = P("profitunity_show_alligator", "on") === "on";
    const showFractals = P("profitunity_show_fractals", "on") === "on";
    const showStops = P("profitunity_show_stops", "on") === "on";
    const showTrades = P("profitunity_show_trades", "on") === "on";
    const segments: PftDrawSegment[] = [];
    const bubbles: PftDrawBubble[] = [];
    const glyphs: PftDrawGlyph[] = [];

    if (showStops) {
      for (const s of r.stopSegs) {
        const color = s.kind === "buy" || s.kind === "wm1buy" ? bull : bear;
        const dash = s.triggered
          ? undefined
          : s.kind === "wm1buy" || s.kind === "wm1sell"
            ? ("dotted" as const)
            : ("dashed" as const);
        segments.push({
          i1: s.startIdx,
          p1: s.level,
          i2: s.endIdx,
          p2: s.level,
          color,
          width: 1,
          dash,
        });
      }
    }
    if (showTrades) {
      for (const t of r.tradeSegs) {
        segments.push({
          i1: t.startIdx,
          p1: t.startPrice,
          i2: t.endIdx,
          p2: t.endPrice,
          color: t.dir === 1 ? bull : bear,
          width: 2,
          dash: "dashed",
        });
      }
    }
    if (showAlli) {
      const L = r.jawD.length - 1;
      const proj = (raw: (number | null)[], off: number, color: string) => {
        if (off <= 0 || L < 0) return;
        for (let k = 1; k <= off; k++) {
          const a = L - off + k - 1;
          const bIdx = L - off + k;
          if (a < 0 || bIdx < 0 || bIdx > L) continue;
          const va = raw[a],
            vb = raw[bIdx];
          if (va == null || vb == null) continue;
          segments.push({
            i1: L + k - 1,
            p1: va,
            i2: L + k,
            p2: vb,
            color,
            width: 1,
          });
        }
      };
      proj(r.jawRaw, pftParams.jawOff, jc);
      proj(r.teethRaw, pftParams.teethOff, tc);
      proj(r.lipsRaw, pftParams.lipsOff, lc);
    }
    if (showFractals) {
      for (const f of r.fractals) {
        glyphs.push({
          idx: f.idx,
          price: f.price,
          text: f.dir === 1 ? "▲" : "▼",
          color: f.valid ? (f.dir === 1 ? bull : bear) : hexToRgba(gray, 0.35),
          above: f.dir === 1,
          size: 10,
        });
      }
    }
    if (pftParams.useWm1) {
      for (const d of r.divergents) {
        glyphs.push({
          idx: d.idx,
          price: d.anchor,
          text: "1",
          color: d.dir === 1 ? bull : bear,
          above: d.dir === -1,
          size: 11,
        });
      }
    }
    if (showTrades) {
      for (const a of r.addOns) {
        glyphs.push({
          idx: a.idx,
          price: a.anchor,
          text: "+",
          color: a.dir === 1 ? bull : bear,
          above: a.dir === -1,
          size: 11,
        });
      }
      for (const e of r.entries) {
        const lines: string[] = [];
        if (e.closedPct != null && e.closedDir !== 0) {
          lines.push(
            `${e.closedDir === 1 ? "多头" : "空头"} ${fmtPftPct(e.closedPct)}`,
          );
        }
        lines.push(
          `${e.dir === 1 ? "做多" : "做空"} · ${e.src === "wm1" ? "背离K线" : "分形"}`,
        );
        bubbles.push({
          idx: e.idx,
          anchor: e.anchor,
          lines,
          fill: e.dir === 1 ? bull : bear,
          text: "#ffffff",
          above: e.dir === -1,
          size: 11,
        });
      }
      for (const x of r.exits) {
        bubbles.push({
          idx: x.idx,
          anchor: x.anchor,
          lines: [`离场 ${fmtPftPct(x.pct)}`],
          fill: hexToRgba(gray, 0.8),
          text: "#dbdbdb",
          above: x.dir === 1,
          size: 11,
        });
      }
    }
    return { segments, bubbles, glyphs };
  }, [overlays.profitunity, pftResult, pftParams, indicatorParams]);

  const pftDashRows = useMemo<WyckoffDashRow[]>(() => {
    if (
      !overlays.profitunity ||
      String(indicatorParams["profitunity_show_dash"] ?? "on") !== "on"
    )
      return [];
    const l = pftResult.last;
    const bull = safeColor(
      String(indicatorParams["profitunity_bull_color"] ?? ""),
      "#089981",
    );
    const bear = safeColor(
      String(indicatorParams["profitunity_bear_color"] ?? ""),
      "#f23645",
    );
    const gray = safeColor(
      String(indicatorParams["profitunity_gray_color"] ?? ""),
      "#787b86",
    );
    const gatorText =
      l.gatorDir === 1 ? "进食 ▲" : l.gatorDir === -1 ? "进食 ▼" : "沉睡";
    const gatorColor =
      l.gatorDir === 1 ? bull : l.gatorDir === -1 ? bear : gray;
    const zoneText =
      l.zone === 1
        ? `绿 ×${l.zoneStreak}`
        : l.zone === -1
          ? `红 ×${l.zoneStreak}`
          : "灰";
    const zoneColor = l.zone === 1 ? bull : l.zone === -1 ? bear : gray;
    const aoac = `${l.aoRising ? "▲" : "▼"} / ${l.acRising ? "▲" : "▼"}`;
    const posText =
      l.position === 1
        ? `多头 ${fmtPftPct(l.pnlPct)}`
        : l.position === -1
          ? `空头 ${fmtPftPct(l.pnlPct)}`
          : "空仓";
    const posColor =
      l.position === 1 ? bull : l.position === -1 ? bear : "#808080";
    return [
      { label: "鳄鱼线", value: gatorText, valueColor: gatorColor },
      { label: "区域", value: zoneText, valueColor: zoneColor },
      { label: "AO / AC", value: aoac },
      {
        label: "买入挂单",
        value: fmtPftPrice(l.buyStop),
        valueColor: l.buyStop != null ? bull : "#808080",
      },
      {
        label: "卖出挂单",
        value: fmtPftPrice(l.sellStop),
        valueColor: l.sellStop != null ? bear : "#808080",
      },
      { label: "持仓", value: posText, valueColor: posColor },
    ];
  }, [overlays.profitunity, pftResult, indicatorParams]);

  const pftDashPos = (WYCKOFF_DASH_POS_MAP[
    String(indicatorParams["profitunity_dash_pos"] ?? "右上")
  ] ?? "top-right") as WyckoffDashPosition;
  const pftDashFontPx =
    WYCKOFF_DASH_SIZE_MAP[
      String(indicatorParams["profitunity_dash_size"] ?? "小")
    ] ?? 10;

  useEffect(() => {
    if (!isChartReady) return;
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const on = overlays.profitunity;
    const jc = safeColor(P("profitunity_jaw_color", ""), "#ab47bc");
    const tc = safeColor(P("profitunity_teeth_color", ""), "#ff9800");
    const lc = safeColor(P("profitunity_lips_color", ""), "#ffd700");
    const showLines = on && P("profitunity_show_alligator", "on") === "on";
    const fd = (d: any) => String(d).substring(0, 10);
    const toPoints = (arr: (number | null)[]) => {
      const pts: any[] = [];
      for (let i = 0; i < arr.length && i < dataRef.current.length; i++) {
        const v = arr[i];
        if (v == null) continue;
        pts.push({ time: fd(dataRef.current[i].trade_date), value: v });
      }
      return pts;
    };
    pftJawRef.current?.applyOptions({ visible: showLines, color: jc });
    pftTeethRef.current?.applyOptions({ visible: showLines, color: tc });
    pftLipsRef.current?.applyOptions({ visible: showLines, color: lc });
    if (on) {
      pftJawRef.current?.setData(toPoints(pftResult.jawD));
      pftTeethRef.current?.setData(toPoints(pftResult.teethD));
      pftLipsRef.current?.setData(toPoints(pftResult.lipsD));
    }
    pftChartPrimRef.current?.updateData(pftDraw);
    pftDashPrimRef.current?.update(
      pftDashRows,
      PFT_DASH_COLORS,
      pftDashPos,
      pftDashFontPx,
    );
    const zoneBarsOn = on && P("profitunity_zone_bars", "on") === "on";
    pftZoneRef.current = zoneBarsOn ? pftResult.zone : null;
    applyCandleData();
  }, [
    overlays,
    pftResult,
    pftDraw,
    pftDashRows,
    pftDashPos,
    pftDashFontPx,
    indicatorParams,
    isChartReady,
    dataVersion,
  ]);

  // ============ 斐波那契移动止损 计算链 ============
  const fibBars = useMemo<FtsBar[]>(() => {
    return dataRef.current.map((d) => ({
      high: Number(d.high) || 0,
      low: Number(d.low) || 0,
      close: Number(d.close) || 0,
    }));
  }, [dataVersion]);

  const fibParams = useMemo<FtsParams>(() => {
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const custom = P("fibstop_custom", "off") === "on";
    const lvlRaw = custom
      ? Number(P("fibstop_custom_level", "1.618"))
      : Number(P("fibstop_level", "-0.382"));
    return {
      L: Math.max(1, Math.floor(Number(P("fibstop_L", "20")) || 20)),
      R: Math.max(1, Math.floor(Number(P("fibstop_R", "1")) || 1)),
      showLabels: P("fibstop_labels", "off") === "on",
      level: Number.isFinite(lvlRaw) ? lvlRaw : -0.382,
      trigger: P("fibstop_trigger", "收盘价") === "影线" ? "wick" : "close",
    };
  }, [indicatorParams]);

  const fibResult = useMemo(
    () => computeFibTrailingStop(fibBars, fibParams),
    [fibBars, fibParams],
  );
  fibResultRef.current = fibResult;

  const fibDraw = useMemo<FtsDrawData>(() => {
    const empty: FtsDrawData = {
      rects: [],
      lines: [],
      diag: null,
      osSegs: [],
      bandRects: [],
      dots: [],
    };
    if (!overlays.fibstop) return empty;
    const r = fibResult;
    const lastBar = r.stop.length - 1;
    if (lastBar < 0) return empty;
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const up = safeColor(P("fibstop_up_color", ""), "#089981");
    const dn = safeColor(P("fibstop_down_color", ""), "#f23645");
    const f0 = safeColor(P("fibstop_f0_color", ""), "#089981");
    const fm = safeColor(P("fibstop_fm_color", ""), "#1e42b0");
    const f1 = safeColor(P("fibstop_f1_color", ""), "#f23645");
    const showFib = P("fibstop_show_fib", "on") === "on";
    const shadows = P("fibstop_shadows", "on") === "on";
    const showDots = P("fibstop_labels", "off") === "on";
    const A0 = 0.39;
    const AM = 0.44;
    const rgbaOf = (hex: string, a: number) =>
      hexToRgba("#" + hex.replace("#", "").slice(0, 6), a);

    const rects: FtsRect[] = [];
    const lines: FtsSeg[] = [];
    const bandRects: FtsRect[] = [];
    const osSegs: FtsSeg[] = [];
    let diag: FtsDiag | null = null;
    const dots: FtsDot[] = showDots
      ? r.pivots.map((m) => ({ idx: m.idx, price: m.price, dir: m.dir }))
      : [];

    const coordsOn = showFib || shadows;

    const gradBand = (
      z: { levels: number[] },
      ia: number,
      ib: number,
      iStrong: number,
      hex: string,
      baseA: number,
      x1: number,
      x2: number,
    ) => {
      const ya = z.levels[ia];
      const yb = z.levels[ib];
      const ys = z.levels[iStrong];
      const hi = Math.max(ya, yb);
      const lo = Math.min(ya, yb);
      if (!(hi > lo) || x2 < x1) return;
      const t = Math.min(1, Math.max(0, (ys - lo) / (hi - lo)));
      const bounds = [0, 1 / 3, 2 / 3, 1];
      const centers = [1 / 6, 0.5, 5 / 6];
      const order = centers
        .map((c, ix) => ({ ix, dist: Math.abs(c - t) }))
        .sort((a, b) => a.dist - b.dist);
      const factor = new Array(3).fill(0);
      [1, 0.45, 0.15].forEach((f, rank) => {
        factor[order[rank].ix] = f;
      });
      for (let s = 0; s < 3; s++) {
        rects.push({
          x1,
          x2,
          yTop: lo + (hi - lo) * bounds[s + 1],
          yBottom: lo + (hi - lo) * bounds[s],
          color: rgbaOf(hex, baseA * factor[s]),
        });
      }
    };

    if (coordsOn) {
      r.zones.forEach((z, k) => {
        const next = r.zones[k + 1];
        const isLast = k === r.zones.length - 1;
        if (shadows) {
          const fs = z.formBar + 1;
          const fe = next ? next.formBar - 1 : lastBar;
          if (fe >= fs) {
            gradBand(z, 0, 1, 1, f0, A0, fs, fe);
            gradBand(z, 2, 3, 2, fm, AM, fs, fe);
            gradBand(z, 3, 4, 4, fm, AM, fs, fe);
            gradBand(z, 5, 6, 5, f1, A0, fs, fe);
          }
        } else if (isLast) {
          const x2 = lastBar + 3;
          const L = z.levels;
          const solidRect = (a: number, b: number, hex: string) =>
            rects.push({
              x1: z.x0,
              x2,
              yTop: Math.max(L[a], L[b]),
              yBottom: Math.min(L[a], L[b]),
              color: rgbaOf(hex, 0.15),
            });
          solidRect(0, 1, f0);
          solidRect(2, 4, fm);
          solidRect(5, 6, f1);
        }
      });
    }

    const cur = r.zones.length ? r.zones[r.zones.length - 1] : null;
    if (cur && showFib) {
      const xEnd = lastBar + 3;
      const L = cur.levels;
      lines.push({ x1: cur.x0, x2: xEnd, y: L[0], color: rgbaOf(f0, A0) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[1], color: rgbaOf(f0, A0) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[2], color: rgbaOf(fm, AM) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[3], color: "#2157f3" });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[4], color: rgbaOf(fm, AM) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[5], color: rgbaOf(f1, A0) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[6], color: rgbaOf(f1, A0) });
      diag = {
        x1: cur.x0,
        y1: cur.p0,
        x2: cur.x1,
        y2: cur.p1,
        color: "#b2b5be",
      };
    }

    if (!shadows) {
      let i = 0;
      while (i <= lastBar) {
        const os = r.otherSide[i];
        if (os == null || !Number.isFinite(os)) {
          i++;
          continue;
        }
        const st0 = r.stop[i];
        const d0 = r.dirArr[i];
        let j = i;
        while (
          j + 1 <= lastBar &&
          r.otherSide[j + 1] != null &&
          r.otherSide[j + 1] === os &&
          r.stop[j + 1] === st0 &&
          r.dirArr[j + 1] === d0
        )
          j++;
        const col = d0 === 1 ? up : dn;
        bandRects.push({
          x1: i,
          x2: j,
          yTop: Math.max(st0, os),
          yBottom: Math.min(st0, os),
          color: rgbaOf(col, 0.1),
        });
        osSegs.push({ x1: i, x2: j, y: os, color: rgbaOf(col, 0.25) });
        i = j + 1;
      }
    }

    return { rects, lines, diag, osSegs, bandRects, dots };
  }, [overlays.fibstop, fibResult, indicatorParams]);

  useEffect(() => {
    if (!isChartReady) return;
    const on = overlays.fibstop;
    const up = safeColor(
      String(indicatorParams["fibstop_up_color"] ?? ""),
      "#089981",
    );
    const dn = safeColor(
      String(indicatorParams["fibstop_down_color"] ?? ""),
      "#f23645",
    );
    fibStopSeriesRef.current?.applyOptions({ visible: on });
    if (on && fibStopSeriesRef.current) {
      fibStopSeriesRef.current.setData(
        dataRef.current.map((row, i) => ({
          time: String(row.trade_date).substring(0, 10),
          value: fibResult.stop[i],
          color: fibResult.dirArr[i] === 1 ? up : dn,
        })),
      );
    }
    fibPrimRef.current?.updateData(fibDraw);
  }, [
    overlays.fibstop,
    fibResult,
    fibDraw,
    indicatorParams,
    isChartReady,
    dataVersion,
  ]);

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
  }>({
    symbol: "",
    settled: false,
  });
  const lqdProbeDone = tickProbe.symbol === symbol && tickProbe.settled;
  const lqdProbeDoneRef = useRef(false);
  lqdProbeDoneRef.current = lqdProbeDone; // 供闭包（图例）读取最新值
  useEffect(() => {
    if (!isChartReady || dataRef.current.length === 0) return;
    refreshWatermarkText(
      hoverData || dataRef.current[dataRef.current.length - 1],
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lqdProbeDone]);

  // 逐笔数据探测：换股/翻页/数据变化时按需探测；同窗口不重复；结果合并不清空
  const tickProbeKeyRef = useRef("");
  useEffect(() => {
    if (
      !overlays.liquidity ||
      !isChartReady ||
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overlays.liquidity, isChartReady, dataVersion, symbol, loading]);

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
        const dyTr =
          heatTransp + (100 - heatTransp) * (1 - Math.pow(norm, 0.7));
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

    return {
      baseIdx: endIdx,
      rects,
      hlines,
      vsegs,
      polys,
      circles,
      tags,
    };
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
    WYCKOFF_DASH_SIZE_MAP[
      String(indicatorParams["liquidity_dash_size"] ?? "小")
    ] ?? 10;

  // 流动性结构与订单流推送 effect
  useEffect(() => {
    if (!isChartReady) return;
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
    isChartReady,
    dataVersion,
  ]);

  // 主图开关 effect
  useEffect(() => {
    const smaWins = parseMultiLines(paramsRef.current, "sma", [20, 60]);
    const kamaWins = parseMultiLines(paramsRef.current, "kama", [10]);
    smaSeriesPoolRef.current.forEach((s, i) =>
      s?.applyOptions({ visible: overlays.sma && i < smaWins.length }),
    );
    kamaSeriesPoolRef.current.forEach((s, i) =>
      s?.applyOptions({ visible: overlays.kama && i < kamaWins.length }),
    );
    bollUpperRef.current?.applyOptions({ visible: overlays.boll });
    bollLowerRef.current?.applyOptions({ visible: overlays.boll });
    avwapSeriesRef.current?.applyOptions({ visible: overlays.avwap });
    if (dataRef.current.length > 0)
      refreshWatermarkText(
        hoverData || dataRef.current[dataRef.current.length - 1],
      );
  }, [overlays]);

  // AVWAP 标准差带显隐
  useEffect(() => {
    const bandsOn =
      overlays.avwap &&
      String(indicatorParams["avwap_bands"] ?? "off") === "on";
    avwapUpperRef.current?.applyOptions({ visible: bandsOn });
    avwapLowerRef.current?.applyOptions({ visible: bandsOn });
  }, [overlays.avwap, indicatorParams]);

  // 主题切换
  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    const colors = themes[theme];
    chartRef.current.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: colors.background },
        textColor: colors.textColor,
      },
      grid: {
        vertLines: { color: colors.gridLines },
        horzLines: { color: colors.gridLines },
      },
    });
    candleSeriesRef.current.applyOptions({
      upColor: colors.upColor,
      downColor: colors.downColor,
      wickUpColor: colors.upColor,
      wickDownColor: colors.downColor,
    });
    const chipBg = hexToRgba(colors.headerBg, 0.85);
    mainPrimitiveRef.current?.updateColor(colors.textColor);
    mainPrimitiveRef.current?.updateBgColor(chipBg);
    subPrimitivesMap.current.forEach((p) => {
      p.updateColor(colors.textColor);
      p.updateBgColor(chipBg);
    });
    if (dataRef.current.length > 0) {
      refreshWatermarkText(
        hoverData || dataRef.current[dataRef.current.length - 1],
      );
    }
  }, [theme]);

  const loadHistoryData = async () => {
    if (isFetchingRef.current || !hasMoreRef.current || !firstDateRef.current)
      return;
    isFetchingRef.current = true;
    setLoadingHistory(true);
    try {
      await fetchAllData(firstDateRef.current, true);
    } finally {
      isFetchingRef.current = false;
      setLoadingHistory(false);
    }
  };
  loadHistoryRef.current = loadHistoryData;

  const renderPct = (pct: number) => {
    const color = pct >= 0 ? themes[theme].upColor : themes[theme].downColor;
    return (
      <span style={{ color }}>
        {" "}
        {pct >= 0 ? "+" : ""}
        {pct.toFixed(2)}%
      </span>
    );
  };

  const tooltipWidth = 220;
  const isRightSide = mousePos.x > chartWidth - tooltipWidth - 30;
  const tooltipLeft = isRightSide
    ? mousePos.x - tooltipWidth - 15
    : mousePos.x + 15;
  const colors = themes[theme];

  return (
    <div
      ref={containerRef}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        overflow: "hidden",
      }}
    >
      {loading && (
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 20,
            color: colors.textColor,
            fontSize: 14,
          }}
        >
          加载中...
        </div>
      )}
      {loadingHistory && (
        <div
          style={{
            position: "absolute",
            top: 10,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 20,
            color: colors.textColor,
            fontSize: 12,
          }}
        >
          加载历史...
        </div>
      )}
      {hoverData && (
        <div
          style={{
            position: "absolute",
            left: tooltipLeft,
            top: mousePos.y + 15,
            zIndex: 30,
            width: tooltipWidth,
            background: colors.headerBg,
            border: `1px solid ${colors.headerBorder}`,
            borderRadius: 4,
            padding: "8px 10px",
            fontSize: 12,
            color: colors.textColor,
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              marginBottom: 6,
            }}
          >
            <span>{hoverData.trade_date}</span>
            <span
              style={{
                color:
                  hoverData.close >= hoverData.prevClose
                    ? colors.upColor
                    : colors.downColor,
                fontWeight: 600,
              }}
            >
              {formatNum(hoverData.close)}
            </span>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              rowGap: 4,
            }}
          >
            <span>
              开: {formatNum(hoverData.open)}{" "}
              {renderPct(
                ((hoverData.open - hoverData.prevClose) / hoverData.prevClose) *
                  100,
              )}
            </span>
            <span>
              高: {formatNum(hoverData.high)}{" "}
              {renderPct(
                ((hoverData.high - hoverData.prevClose) / hoverData.prevClose) *
                  100,
              )}
            </span>
            <span>
              低: {formatNum(hoverData.low)}{" "}
              {renderPct(
                ((hoverData.low - hoverData.prevClose) / hoverData.prevClose) *
                  100,
              )}
            </span>
            <span>
              收: {formatNum(hoverData.close)}{" "}
              {renderPct(
                ((hoverData.close - hoverData.prevClose) /
                  hoverData.prevClose) *
                  100,
              )}
            </span>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              marginTop: 6,
            }}
          >
            <span>振幅: {formatNum(hoverData.amplitude)}%</span>
            <span>换手: {formatNum(hoverData.turnover_rate)}%</span>
          </div>
          <div style={{ marginTop: 4 }}>
            量:{" "}
            {hoverData.vol
              ? (hoverData.vol / 100).toLocaleString() + "手"
              : "0"}
          </div>
        </div>
      )}
      <div ref={chartContainerRef} style={{ width: "100%", height: "100%" }} />
      {isVpvrVisible && (
        <VolumeProfile
          chart={chartRef.current}
          series={candleSeriesRef.current}
          symbol={symbol}
          data={dataRef.current}
          theme={theme}
          adjustType={adjustType}
        />
      )}
    </div>
  );
}
