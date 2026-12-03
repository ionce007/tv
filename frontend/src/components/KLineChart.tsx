// src/components/KLineChart.tsx
// ==============================================================================
// 修改说明（SMC 改造：对齐 LuxAlgo Smart Money Concepts）:
//   - 计算迁移: 旧"后端 /api/smc + SMCOverlay"整体退役，改为前端 src/analysis/smc.ts
//     的 computeSMC 逐 bar 状态机（忠实移植 LuxAlgo Pine v6 源码语义），
//     参数全部来自 indicatorParams 的 smc_* 键（弹窗见 paramRegistry.smc，31 字段）
//   - 渲染迁移: 新增 SmcDrawPrimitive（挂 K 线 series 的绘制原语），绘制结构线
//     BOS/CHoCH（internal 虚线 / swing 实线）、摆动点 HH/HL/LH/LL、订单块、
//     EQH/EQL 点线、FVG、Strong/Weak High/Low、Premium/Discount 分区、MTF 高低
//   - Color Candles: 内部趋势逐 bar 染色（bias=1 绿 / 其余红，Pine 原样）
//   - 参数变化零网络请求：effect 6 签名排除全部 smc_* 键
// ==============================================================================
import { useEffect, useMemo, useRef, useState } from "react";
import { createChart, ColorType, CandlestickSeries, HistogramSeries, LineSeries, } from "lightweight-charts";
import type { IChartApi, ISeriesApi, LogicalRange, MouseEventParams, ISeriesPrimitive, SeriesAttachedParameter, IPrimitivePaneRenderer, Time, SeriesType, Logical, } from "lightweight-charts";
import { themes } from "../themes";
import type { ThemeType } from "../themes";
import VolumeProfile from "./VolumeProfile";
// ★ SMC 改造：算法模块（computeSMC / applyPresentMode / computeMtfLevels）
import { computeSMC, applyPresentMode, computeMtfLevels } from "../analysis/smc";
import type { SmcBar, SmcResult, SmcMtfLevels } from "../analysis/smc";

type SubIndicatorType = "volume" | "macd" | "kdj" | "cvd" | "delta" | "squeeze";

interface Props {
  symbol: string;
  theme: ThemeType;
  subIndicators: SubIndicatorType[];
  overlays: {
    sma20: boolean;
    sma60: boolean;
    kama10: boolean;
    boll: boolean;
    avwap: boolean;
  };
  anchorDate?: string;
  isVpvrVisible: boolean;
  stockName?: string;
  indicatorParams: Record<string, string>;
  adjustType: "qfq" | "hfq" | "none";
  onSwitchSymbol?: (direction: "up" | "down") => void;
  onOpenParams?: (targetIndicator: string) => void;
  // SMC 显示开关（由 App.tsx 工具栏勾选框控制）
  smcVisible?: boolean;
}

const hexToRgba = (hex: string, alpha: number): string => {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

// 均量线配置
const VOL_MA_COLORS = ["#ffeb3b", "#26c6da", "#e040fb"];
const VOL_MA_DEFAULT = "5,10,20";

// ★ AVWAP 配色（对齐 LuxAlgo Anchored VWAP）
const AVWAP_BULL = "#089981";
const AVWAP_BEAR = "#f23645";
const AVWAP_NEUTRAL = "#787b86";
const AVWAP_BANDS_COLOR = "#787b86";

// ★ SMC 配色（LuxAlgo Colored / Monochrome 两套）
const SMC_BULL = "#089981";
const SMC_BEAR = "#f23645";
const SMC_MONO_BULL = "#b2b5be";
const SMC_MONO_BEAR = "#5d606b";
const SMC_MTF_BLUE = "#2157f3";
const SMC_INTERNAL_OB_BULL = "rgba(49,121,245,0.20)"; // Pine color.new(#3179f5, 80)
const SMC_INTERNAL_OB_BEAR = "rgba(247,124,128,0.20)"; // #f77c80 @80
const SMC_SWING_OB_BULL = "rgba(24,72,204,0.20)"; // #1848cc @80
const SMC_SWING_OB_BEAR = "rgba(178,40,51,0.20)"; // #b22833 @80
const SMC_FVG_BULL = "rgba(0,255,104,0.30)"; // #00ff68 @70
const SMC_FVG_BEAR = "rgba(255,0,8,0.30)"; // #ff0008 @70
const SMC_EQ_COLORS: Record<string, string> = { EQH: "#f23645", EQL: "#089981" };
// 标签字号映射（Pine size.tiny/small/normal）
const SMC_SIZE_MAP: Record<string, number> = { tiny: 10, small: 11, normal: 12 };

// 齿轮热区（窗格内相对坐标，与绘制位置对应，略放宽便于点中）
const GEAR_ZONE = { x1: 3, y1: 1, x2: 30, y2: 25 };

// 现场量测各窗格画布顶部（容器相对坐标）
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
// 指标标题 Primitive：齿轮 + "名称: 数值" 分段彩色排布（纯视觉）
// ============================================================
type TitlePart = { text: string; color?: string };
class IndicatorTitlePrimitive implements ISeriesPrimitive<Time> {
  private _parts: TitlePart[] = [];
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
              const PAD_X = 5, GAP = 6, SEG_GAP = 12;
              const BASELINE = 18;
              ctx.save();
              ctx.font = FONT;
              ctx.textBaseline = "alphabetic";
              const gearW = ctx.measureText(GEAR).width;
              const segW = self._parts.map(
                (p) => ctx.measureText(p.text).width,
              );
              const startX = (CHIP.x + PAD_X) * hpr;
              const textStartX = startX + gearW + GAP * hpr;
              let endX = textStartX;
              self._parts.forEach((p, i) => {
                endX += segW[i] + (i < self._parts.length - 1 ? SEG_GAP * hpr : 0);
              });
              endX += PAD_X * hpr;
              if (self._parts.length > 0) {
                ctx.fillStyle = self._bgColor;
                const w = Math.max(endX, textStartX + PAD_X * hpr) - CHIP.x * hpr;
                ctx.beginPath();
                const rr = (ctx as any).roundRect;
                rr ? rr.call(
                  ctx,
                  CHIP.x * hpr,
                  CHIP.y * vpr,
                  w,
                  CHIP.h * vpr,
                  3 * vpr,
                ) : ctx.rect(CHIP.x * hpr, CHIP.y * vpr, w, CHIP.h * vpr);
                ctx.fill();
              }
              ctx.fillStyle = self._color;
              ctx.fillText(GEAR, startX, BASELINE * vpr);
              let tx = textStartX;
              self._parts.forEach((p, i) => {
                ctx.fillStyle = p.color || self._color;
                ctx.fillText(p.text, tx, BASELINE * vpr);
                tx += segW[i] + SEG_GAP * hpr;
              });
              ctx.restore();
            });
            } catch (e) {
                console.warn("SMC 绘制异常（已忽略，不影响图表其它内容）", e);
            }
          },
        }),
      },
    ];
  }
}

// ============================================================
// ★ SMC 绘制 Primitive：在主图 K 线窗格绘制全部 SMC 图形
//   （结构线/摆动点/订单块/EQH·EQL/FVG/Strong-Weak/分区/MTF 高低）
//   坐标在每次绘制时实时换算（logicalToCoordinate / priceToCoordinate），
//   滚动/缩放无需手动重绘——图表每帧重绘自动取当前坐标。
//   数据经 updateData 注入（空数据 = 什么都不画，等价于隐藏）。
// ============================================================
type SmcDrawStructure = { startIdx: number; endIdx: number; level: number; dir: "bull" | "bear"; internal: boolean; text: string; color: string; size: number };
type SmcDrawSwingPoint = { idx: number; price: number; text: string; color: string; size: number };
type SmcDrawOB = { startIdx: number; top: number; bottom: number; color: string; border: boolean };
type SmcDrawEqual = { idx1: number; price1: number; idx2: number; price2: number; kind: "EQH" | "EQL"; color: string; size: number };
type SmcDrawFVG = { startIdx: number; extend: number; top: number; bottom: number; color: string };
type SmcDrawTrailing = { topIdx: number; top: number; bottomIdx: number; bottom: number; topStrong: boolean; bottomStrong: boolean; bull: string; bear: string };
type SmcDrawZone = { startIdx: number; top: number; bottom: number; kind: string; fill: string; text: string };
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
              // v5 位图坐标系右缘 = bitmapSize.width（device 像素）。
              // mediaSize 是 CSS 像素需乘 pixel ratio；scope.media 属性不存在（v5 无此字段）。
              const right: number =
                scope.bitmapSize && Number.isFinite(scope.bitmapSize.width)
                  ? scope.bitmapSize.width
                  : scope.mediaSize
                    ? scope.mediaSize.width * hpr
                    : 0; // 位图右缘（OB/分区/trailing/MTF 向右延伸至此）
              const X = (l: number): number | null => {
                try {
                  const c = ts.logicalToCoordinate(l as Logical);
                  return c == null || !Number.isFinite(c) ? null : c * hpr;
                } catch { return null; }
              };
              const Y = (p: number): number | null => {
                if (!Number.isFinite(p)) return null;
                try {
                  const c = series.priceToCoordinate(p);
                  return c == null || !Number.isFinite(c) ? null : c * vpr;
                } catch { return null; }
              };
              const font = (px: number) =>
                `${Math.round(px * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
              const label = (
                text: string, x: number | null, y: number | null,
                color: string, px: number, align: CanvasTextAlign = "center",
              ) => {
                if (x == null || y == null) return;
                ctx.font = font(px);
                ctx.textAlign = align;
                ctx.textBaseline = "middle";
                ctx.fillStyle = color;
                ctx.fillText(text, x, y);
              };
              const line = (
                x1: number | null, y1: number | null,
                x2: number | null, y2: number | null,
                color: string, dash?: number[],
              ) => {
                if (x1 == null || y1 == null || x2 == null || y2 == null) return;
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
                x1: number | null, y1: number | null,
                x2: number | null, y2: number | null,
                fill: string, border?: string,
              ) => {
                if (x1 == null || y1 == null || x2 == null || y2 == null) return;
                const l = Math.min(x1, x2), r = Math.max(x1, x2);
                const t = Math.min(y1, y2), b = Math.max(y1, y2);
                ctx.fillStyle = fill;
                ctx.fillRect(l, t, r - l, b - t);
                if (border) {
                  ctx.strokeStyle = border;
                  ctx.lineWidth = 1 * vpr;
                  ctx.strokeRect(l, t, r - l, b - t);
                }
              };
              // ① Premium/Discount 分区（最底层）
              for (const z of d.zones) {
                const x1 = X(z.startIdx), yT = Y(z.top), yB = Y(z.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                ctx.fillStyle = z.fill;
                ctx.fillRect(x1, Math.min(yT, yB), right - x1, Math.abs(yB - yT));
                label(z.kind, right - 6 * hpr, (yT + yB) / 2, z.text, 10, "right");
              }
              // ② 订单块（延伸至最新 bar，即右缘）
              for (const ob of d.obs) {
                const x1 = X(ob.startIdx), yT = Y(ob.top), yB = Y(ob.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                rect(x1, yT, right, yB, ob.color, ob.border ? ob.color : undefined);
              }
              // ③ FVG（右沿 = 创建bar + extend）
              for (const f of d.fvgs) {
                const x1 = X(f.startIdx), x2 = X(f.startIdx + f.extend);
                const yT = Y(f.top), yB = Y(f.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                rect(x1, yT, x2 == null ? right : x2, yB, f.color);
              }
              // ④ 结构线 BOS/CHoCH（internal 虚线 / swing 实线）
              for (const s of d.structures) {
                const x1 = X(s.startIdx), x2 = X(s.endIdx), y = Y(s.level);
                if (x1 == null || x2 == null || y == null) continue;
                line(x1, y, x2, y, s.color, s.internal ? [3, 3] : undefined);
                const off = (s.size / 2 + 3) * vpr;
                label(s.text, (x1 + x2) / 2, s.dir === "bull" ? y - off : y + off, s.color, s.size);
              }
              // ⑤ EQH/EQL（点线 + 标签）
              for (const e of d.equals) {
                const x1 = X(e.idx1), y1 = Y(e.price1), x2 = X(e.idx2), y2 = Y(e.price2);
                if (x1 == null || y1 == null || x2 == null || y2 == null) continue;
                line(x1, y1, x2, y2, e.color, [1, 3]);
                label(
                  e.kind, (x1 + x2) / 2,
                  e.kind === "EQH"
                    ? Math.min(y1, y2) - (e.size / 2 + 3) * vpr
                    : Math.max(y1, y2) + (e.size / 2 + 3) * vpr,
                  e.color, e.size,
                );
              }
              // ⑥ Strong/Weak High/Low（trailing 极值线延至右缘）
              if (d.trailing) {
                const t = d.trailing;
                const yT = Y(t.top), yB = Y(t.bottom);
                const xT = X(t.topIdx), xB = X(t.bottomIdx);
                if (yT != null) {
                  line(xT, yT, right, yT, t.bear);
                  label(t.topStrong ? "Strong High" : "Weak High", right - 6 * hpr, yT - 8 * vpr, t.bear, 10, "right");
                }
                if (yB != null) {
                  line(xB, yB, right, yB, t.bull);
                  label(t.bottomStrong ? "Strong Low" : "Weak Low", right - 6 * hpr, yB + 8 * vpr, t.bull, 10, "right");
                }
              }
              // ⑦ 摆动点 HH/HL/LH/LL
              for (const p of d.swingPoints) {
                const x = X(p.idx), y = Y(p.price);
                if (x == null || y == null) continue;
                const isTop = p.text === "HH" || p.text === "LH";
                label(p.text, x, isTop ? y - (p.size / 2 + 3) * vpr : y + (p.size / 2 + 3) * vpr, p.color, p.size);
              }
              // ⑧ MTF 高低（PDH/PDL/PWH/PWL/PMH/PML）
              for (const m of d.mtf) {
                const x1 = X(m.idx), y = Y(m.price);
                if (x1 == null || y == null) continue;
                line(x1, y, right, y, SMC_MTF_BLUE);
                label(m.label, right - 6 * hpr, y - 7 * vpr, SMC_MTF_BLUE, 9, "right");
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
  symbol, theme, subIndicators, overlays, anchorDate, isVpvrVisible,
  stockName, indicatorParams, adjustType, onSwitchSymbol, onOpenParams,
  smcVisible = false,
}: Props) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const sma20SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const sma60SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const kama10SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const bollUpperRef = useRef<ISeriesApi<"Line"> | null>(null);
  const bollLowerRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avwapSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avwapUpperRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avwapLowerRef = useRef<ISeriesApi<"Line"> | null>(null);
  const activeSubIndicatorsRef = useRef<SubIndicatorType[]>([]);
  const subSeriesMap = useRef<Map<SubIndicatorType, ISeriesApi<SeriesType>[]>>(new Map());
  const subPrimitivesMap = useRef<Map<SubIndicatorType, IndicatorTitlePrimitive>>(new Map());
  const mainPrimitiveRef = useRef<IndicatorTitlePrimitive | null>(null);
  // ★ SMC：绘制原语 + Color Candles 偏差缓存
  const smcPrimitiveRef = useRef<SmcDrawPrimitive | null>(null);
  const smcBiasRef = useRef<Int8Array | null>(null);
  const [isChartReady, setIsChartReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hoverData, setHoverData] = useState<any>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [chartWidth, setChartWidth] = useState(1000);
  // ★ SMC 改造：数据版本号——updateAllSeries 写完 dataRef 后自增，
  //   驱动 smcBars/smcResult 等 memo 重算（ref 本身不触发渲染）
  const [dataVersion, setDataVersion] = useState(0);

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

  useEffect(() => { symbolRef.current = symbol; }, [symbol]);
  useEffect(() => { themeRef.current = theme; }, [theme]);
  useEffect(() => { overlaysRef.current = overlays; }, [overlays]);
  useEffect(() => { subIndicatorsRef.current = subIndicators; }, [subIndicators]);
  useEffect(() => { anchorDateRef.current = anchorDate; }, [anchorDate]);
  useEffect(() => { stockNameRef.current = stockName; }, [stockName]);
  useEffect(() => { paramsRef.current = indicatorParams; }, [indicatorParams]);
  useEffect(() => { onSwitchSymbolRef.current = onSwitchSymbol; }, [onSwitchSymbol]);
  useEffect(() => { onOpenParamsRef.current = onOpenParams; }, [onOpenParams]);
  useEffect(() => { adjustTypeRef.current = adjustType; }, [adjustType]);

  const loadHistoryRef = useRef<() => void>(() => { });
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
    // 1. 主图图例
    if (mainPrimitiveRef.current) {
      const parts: TitlePart[] = [];
      if (stockNameRef.current)
        parts.push({ text: `[${stockNameRef.current}]`, color: colors.textColor });
      if (overlaysRef.current.sma20)
        parts.push({ text: `SMA20: ${formatNum(currentHover?.sma_20)}`, color: "orange" });
      if (overlaysRef.current.sma60)
        parts.push({ text: `SMA60: ${formatNum(currentHover?.sma_60)}`, color: "cyan" });
      if (overlaysRef.current.kama10)
        parts.push({ text: `KAMA10: ${formatNum(currentHover?.kama_10)}`, color: "#ff9800" });
      if (overlaysRef.current.boll) {
        parts.push({ text: `UP: ${formatNum(currentHover?.boll_upper)}`, color: "gray" });
        parts.push({ text: `DN: ${formatNum(currentHover?.boll_lower)}`, color: "gray" });
      }
      // AVWAP 图例颜色随收盘相对位置变化（同 LuxAlgo bull/bear/neutral）
      if (overlaysRef.current.avwap) {
        const a = currentHover?.avwap, cl = currentHover?.close;
        const col = a != null && cl != null && Number.isFinite(a) && Number.isFinite(cl)
          ? cl > a ? AVWAP_BULL : cl < a ? AVWAP_BEAR : AVWAP_NEUTRAL
          : "magenta";
        parts.push({ text: `AVWAP: ${formatNum(a)}`, color: col });
        if (String(paramsRef.current["avwap_bands"] ?? "off") === "on") {
          parts.push({ text: `UB: ${formatNum(currentHover?.avwap_upper)}`, color: AVWAP_BANDS_COLOR });
          parts.push({ text: `LB: ${formatNum(currentHover?.avwap_lower)}`, color: AVWAP_BANDS_COLOR });
        }
      }
      mainPrimitiveRef.current.updateParts(parts);
    }
    // 2. 副图图例
    activeSubIndicatorsRef.current.forEach((id) => {
      const p = subPrimitivesMap.current.get(id);
      if (!p) return;
      let parts: TitlePart[] = [];
      if (id === "volume") {
        const fmtHands = (v: any) => {
          const n = Number(v);
          return Number.isFinite(n) ? (n / 100 / 10000).toFixed(2) + "万手" : "-";
        };
        parts = [
          { text: `VOL: ${currentHover?.vol != null ? (Number(currentHover.vol) / 100).toFixed(0) + "手" : "-"}`, color: colors.textColor },
        ];
        const periods = String(paramsRef.current["vol_ma"] ?? VOL_MA_DEFAULT)
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
        (["vol_ma1", "vol_ma2", "vol_ma3"] as const).forEach((key, i) => {
          if (!periods[i]) return;
          parts.push({ text: `MA${periods[i]}: ${fmtHands(currentHover?.[key])}`, color: VOL_MA_COLORS[i] });
        });
      } else if (id === "macd") {
        const h = Number(currentHover?.macd_hist);
        parts = [
          { text: `MACD: ${isNaN(h) ? "-" : h.toFixed(2)}`, color: colors.textColor },
          { text: `DIF: ${formatNum(currentHover?.macd_dif)}`, color: "orange" },
          { text: `DEA: ${formatNum(currentHover?.macd_dea)}`, color: "yellow" },
        ];
      } else if (id === "kdj") {
        parts = [
          { text: `K: ${formatNum(currentHover?.kdj_k)}`, color: themeRef.current === "dark" ? "white" : "#333333" },
          { text: `D: ${formatNum(currentHover?.kdj_d)}`, color: "yellow" },
          { text: `J: ${formatNum(currentHover?.kdj_j)}`, color: "magenta" },
        ];
      } else if (id === "cvd") {
        parts = [{ text: `CVD: ${currentHover?.cvd?.toLocaleString() || "-"}`, color: "#2962ff" }];
      } else if (id === "delta") {
        const d = Number(currentHover?.delta);
        parts = [
          { text: `Delta: ${isNaN(d) ? "-" : Math.round(d).toLocaleString()}`, color: isNaN(d) ? colors.textColor : d >= 0 ? colors.upColor : colors.downColor },
        ];
      } else if (id === "squeeze") {
        const on = !!currentHover?.squeeze_on;
        parts = [
          { text: `SQZ: ${Number(currentHover?.squeeze_momentum || 0).toFixed(4)}${on ? " 【挤压中】" : ""}`, color: on ? "#ffeb3b" : colors.textColor },
        ];
      }
      p.updateParts(parts);
    });
  };

  // ★ SMC 改造：K 线着色辅助——Color Candles 开启时按内部趋势 bias 逐 bar 染色
  //   （bias 来自 computeSMC.candleBias；关闭时省略颜色字段 = 回落主题默认色）
  const applyCandleData = () => {
    if (!candleSeriesRef.current) return;
    const data = dataRef.current;
    const fd = (d: any) => String(d).substring(0, 10);
    const safeNum = (v: any) => (Number.isFinite(v) && v !== null ? Number(v) : null);
    const colors = themes[themeRef.current];
    const colorOn = String(paramsRef.current["smc_color_candles"] ?? "off") === "on";
    const bias = colorOn ? smcBiasRef.current : null;
    candleSeriesRef.current.setData(
      data.map((i, idx) => {
        const base = {
          time: fd(i.trade_date),
          open: safeNum(i.open) || 0,
          high: safeNum(i.high) || 0,
          low: safeNum(i.low) || 0,
          close: safeNum(i.close) || 0,
        };
        if (bias && idx < bias.length) {
          // Pine 原样：bias == BULLISH → 多头色，否则（含初始 0）空头色
          const c = bias[idx] === 1 ? colors.upColor : colors.downColor;
          return { ...base, color: c, borderColor: c, wickColor: c };
        }
        return base;
      }),
    );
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
    // ★ SMC：数据就绪 → 版本号自增，驱动 smcBars/smcResult memo 重算
    setDataVersion((v) => v + 1);
    const colors = themes[themeRef.current];
    const fd = (d: any) => String(d).substring(0, 10);
    const safeNum = (v: any) => (Number.isFinite(v) && v !== null ? Number(v) : null);
    const clean = (arr: any[]) =>
      arr.filter((item) => item.value !== null && item.value !== undefined);
    try {
      // ★ SMC 改造：K 线数据统一走 applyCandleData（支持 Color Candles 逐 bar 染色）
      applyCandleData();
      sma20SeriesRef.current?.setData(
        clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.sma_20) }))),
      );
      sma60SeriesRef.current?.setData(
        clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.sma_60) }))),
      );
      kama10SeriesRef.current?.setData(
        clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kama_10) }))),
      );
      bollUpperRef.current?.setData(
        clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.boll_upper) }))),
      );
      bollLowerRef.current?.setData(
        clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.boll_lower) }))),
      );
      // AVWAP 主线按收盘相对位置逐点着色（v5 LineData 支持 per-point color）
      avwapSeriesRef.current?.setData(
        data
          .filter((i) => safeNum(i.avwap) !== null)
          .map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.avwap) as number,
            color: i.close > i.avwap ? AVWAP_BULL : i.close < i.avwap ? AVWAP_BEAR : AVWAP_NEUTRAL,
          })),
      );
      // AVWAP 标准差带数据（值恒由后端输出，显隐由 dedicated effect 控制）
      avwapUpperRef.current?.setData(
        clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.avwap_upper) }))),
      );
      avwapLowerRef.current?.setData(
        clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.avwap_lower) }))),
      );
      activeSubIndicatorsRef.current.forEach((id) => {
        const s = subSeriesMap.current.get(id);
        if (!s || s.length === 0) return;
        if (id === "volume") {
          s[0].setData(
            data.map((i) => ({
              time: fd(i.trade_date),
              value: safeNum(i.vol) || 0,
              color: i.close >= i.open ? colors.upColor : colors.downColor,
            })),
          );
          s[1]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma1) }))));
          s[2]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma2) }))));
          s[3]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma3) }))));
        } else if (id === "macd") {
          s[0].setData(
            data.map((i) => ({
              time: fd(i.trade_date),
              value: safeNum(i.macd_hist) || 0,
              color: (i.macd_hist || 0) >= 0 ? colors.upColor : colors.downColor,
            })),
          );
          s[1]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.macd_dif) }))));
          s[2]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.macd_dea) }))));
        } else if (id === "kdj") {
          s[0]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_k) }))));
          s[1]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_d) }))));
          s[2]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_j) }))));
        } else if (id === "cvd")
          s[0]?.setData(clean(data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.cvd) }))));
        else if (id === "delta")
          s[0]?.setData(
            data.map((i) => ({
              time: fd(i.trade_date),
              value: safeNum(i.delta) || 0,
              color: (i.delta || 0) >= 0 ? colors.upColor : colors.downColor,
            })),
          );
        else if (id === "squeeze") {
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
            clean(data.map((i) => ({ time: fd(i.trade_date), value: i.squeeze_on ? 0 : null }))),
          );
        }
      });
      refreshWatermarkText(data.length > 0 ? data[data.length - 1] : null);
    } catch (e) {
      console.warn("渲染拦截", e);
    }
  };

  // ★ SMC 改造：以下 fetchSmcData（GET /api/smc）已退役——SMC 全部由前端计算
  const fetchAllData = async (
    before_date: string | null = null,
    isAppend = false,
  ) => {
    try {
      const klineUrl = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbol}&limit=300${before_date ? `&before_date=${before_date}` : ""}&adjust_type=${adjustType}`;
      const payload = {
        symbol: symbol,
        limit: 300,
        before_date: before_date,
        anchor_date: anchorDate,
        indicators: paramsRef.current, // avwap_* 参数在此字典中随请求传给后端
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
          indicatorDataRef.current = [...indRes.data, ...indicatorDataRef.current];
        } else {
          klineDataRef.current = klineRes.data || [];
          indicatorDataRef.current = indRes.data || [];
        }
        if (klineDataRef.current.length > 0) {
          firstDateRef.current = String(klineDataRef.current[0].trade_date).substring(0, 10);
        }
        updateAllSeries();
        if (!isAppend && chartRef.current && candleSeriesRef.current) {
          chartRef.current.priceScale("right").applyOptions({ autoScale: true });
          chartRef.current.timeScale().fitContent();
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
    sma20SeriesRef.current = chart.addSeries(LineSeries, {
      color: "orange", lineWidth: 1, crosshairMarkerVisible: false,
      lastValueVisible: false, priceLineVisible: false,
    });
    sma60SeriesRef.current = chart.addSeries(LineSeries, {
      color: "cyan", lineWidth: 1, crosshairMarkerVisible: false,
      lastValueVisible: false, priceLineVisible: false,
    });
    kama10SeriesRef.current = chart.addSeries(LineSeries, {
      color: "#ff9800", lineWidth: 1, crosshairMarkerVisible: false,
      lastValueVisible: false, priceLineVisible: false,
    });
    bollUpperRef.current = chart.addSeries(LineSeries, {
      color: "gray", lineWidth: 1, lineStyle: 2,
      lastValueVisible: false, priceLineVisible: false,
    });
    bollLowerRef.current = chart.addSeries(LineSeries, {
      color: "gray", lineWidth: 1, lineStyle: 2,
      lastValueVisible: false, priceLineVisible: false,
    });
    avwapSeriesRef.current = chart.addSeries(LineSeries, {
      color: "magenta", lineWidth: 2, crosshairMarkerVisible: false,
      lastValueVisible: false, priceLineVisible: false,
    });
    avwapUpperRef.current = chart.addSeries(LineSeries, {
      color: AVWAP_BANDS_COLOR, lineWidth: 1, lineStyle: 2,
      lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
      visible: false,
    });
    avwapLowerRef.current = chart.addSeries(LineSeries, {
      color: AVWAP_BANDS_COLOR, lineWidth: 1, lineStyle: 2,
      lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false,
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
    // ★ SMC：绘制原语挂到 K 线 series（坐标实时换算，滚动缩放自动跟随）
    const smcPrim = new SmcDrawPrimitive();
    (candleSeriesRef.current as any).attachPrimitive(smcPrim);
    smcPrimitiveRef.current = smcPrim;
    chartRef.current = chart;
    chart.panes()[0].setHeight(400);
    setIsChartReady(true);
    // 齿轮点击路由 —— 原生 DOM 事件（权威坐标系）
    let downPos: { x: number; y: number } | null = null;
    const onContainerMouseDown = (e: MouseEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
    };
    const onContainerClick = (e: MouseEvent) => {
      const c = chartRef.current;
      if (!c || !(e.target instanceof HTMLCanvasElement)) return;
      if (
        downPos &&
        (Math.abs(e.clientX - downPos.x) > 4 || Math.abs(e.clientY - downPos.y) > 4)
      )
        return;
      const rect = containerEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const tops = measurePaneTops(containerEl, c);
      let paneIdx = -1;
      for (let i = tops.length - 1; i >= 0; i--) {
        if (y >= tops[i]) {
          paneIdx = i;
          break;
        }
      }
      if (paneIdx < 0) return;
      const relY = y - tops[paneIdx];
      if (
        x < GEAR_ZONE.x1 || x > GEAR_ZONE.x2 ||
        relY < GEAR_ZONE.y1 || relY > GEAR_ZONE.y2
      )
        return;
      const target = paneIdx === 0 ? "main" : activeSubIndicatorsRef.current[paneIdx - 1];
      if (target && onOpenParamsRef.current) onOpenParamsRef.current(target);
    };
    const onContainerMouseMove = (e: MouseEvent) => {
      const c = chartRef.current;
      if (!c || !(e.target instanceof HTMLCanvasElement)) return;
      const rect = containerEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      setMousePos({ x, y });
      const tops = measurePaneTops(containerEl, c);
      let paneIdx = -1;
      for (let i = tops.length - 1; i >= 0; i--) {
        if (y >= tops[i]) {
          paneIdx = i;
          break;
        }
      }
      let inGear = false;
      if (paneIdx >= 0) {
        const relY = y - tops[paneIdx];
        inGear = x >= GEAR_ZONE.x1 && x <= GEAR_ZONE.x2 && relY >= GEAR_ZONE.y1 && relY <= GEAR_ZONE.y2;
      }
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
        const currentHover = { ...d, prevClose, amplitude: ((d.high - d.low) / prevClose) * 100 };
        setHoverData(currentHover);
        refreshWatermarkText(currentHover);
      }
    });
    chart
      .timeScale()
      .subscribeVisibleLogicalRangeChange((range: LogicalRange | null) => {
        if (
          !range || isFetchingRef.current || !hasMoreRef.current ||
          dataRef.current.length === 0
        )
          return;
        if (range.from < 5) {
          if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
          loadDebounceRef.current = setTimeout(() => loadHistoryRef.current(), 200);
        }
      });
    return () => {
      containerEl.removeEventListener("mousedown", onContainerMouseDown);
      containerEl.removeEventListener("click", onContainerClick);
      containerEl.removeEventListener("mousemove", onContainerMouseMove);
      chart.remove();
      resizeObserver.disconnect();
      if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
      smcPrimitiveRef.current = null; // ★ SMC 清理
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

  // 4. 动态增删副图
  useEffect(() => {
    if (!chartRef.current || !isChartReady) return;
    const chart = chartRef.current;
    const colors = themes[themeRef.current];
    let changed = false;
    const toRemove = activeSubIndicatorsRef.current.filter(
      (id) => !subIndicators.includes(id),
    );
    for (const id of toRemove) {
      const paneIndex = activeSubIndicatorsRef.current.indexOf(id) + 1;
      chart.removePane(paneIndex);
      subSeriesMap.current.delete(id);
      subPrimitivesMap.current.delete(id);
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
          { priceFormat: { type: "volume" }, priceScaleId: "vol_scale", lastValueVisible: true, priceLineVisible: false },
          paneIndex,
        );
        const ma1 = chart.addSeries(
          LineSeries,
          { color: VOL_MA_COLORS[0], lineWidth: 1, priceScaleId: "vol_scale", lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false },
          paneIndex,
        );
        const ma2 = chart.addSeries(
          LineSeries,
          { color: VOL_MA_COLORS[1], lineWidth: 1, priceScaleId: "vol_scale", lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false },
          paneIndex,
        );
        const ma3 = chart.addSeries(
          LineSeries,
          { color: VOL_MA_COLORS[2], lineWidth: 1, priceScaleId: "vol_scale", lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false },
          paneIndex,
        );
        subSeriesMap.current.set(id, [s, ma1, ma2, ma3]);
        (s as any).attachPrimitive(prim);
      } else if (id === "macd") {
        const h = chart.addSeries(
          HistogramSeries,
          { priceScaleId: "macd_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        const d = chart.addSeries(
          LineSeries,
          { color: "orange", lineWidth: 1, priceScaleId: "macd_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        const e = chart.addSeries(
          LineSeries,
          { color: "yellow", lineWidth: 1, priceScaleId: "macd_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h, d, e]);
        (h as any).attachPrimitive(prim);
      } else if (id === "kdj") {
        const k = chart.addSeries(
          LineSeries,
          { color: "white", lineWidth: 1, priceScaleId: "kdj_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        const d = chart.addSeries(
          LineSeries,
          { color: "yellow", lineWidth: 1, priceScaleId: "kdj_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        const j = chart.addSeries(
          LineSeries,
          { color: "magenta", lineWidth: 1, priceScaleId: "kdj_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        subSeriesMap.current.set(id, [k, d, j]);
        (k as any).attachPrimitive(prim);
      } else if (id === "cvd") {
        const l = chart.addSeries(
          LineSeries,
          { color: "#2962ff", lineWidth: 2, priceScaleId: "cvd_scale", lastValueVisible: true, priceLineVisible: false },
          paneIndex,
        );
        subSeriesMap.current.set(id, [l]);
        (l as any).attachPrimitive(prim);
      } else if (id === "delta") {
        const h = chart.addSeries(
          HistogramSeries,
          { priceScaleId: "delta_scale", lastValueVisible: true, priceLineVisible: false },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h]);
        (h as any).attachPrimitive(prim);
      } else if (id === "squeeze") {
        const h = chart.addSeries(
          HistogramSeries,
          { priceScaleId: "sqz_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        const l = chart.addSeries(
          LineSeries,
          { color: "yellow", lineWidth: 2, lineStyle: 1, priceScaleId: "sqz_scale", lastValueVisible: false, priceLineVisible: false },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h, l]);
        (h as any).attachPrimitive(prim);
      }
      subPrimitivesMap.current.set(id, prim);
      activeSubIndicatorsRef.current.push(id);
      chart.panes()[paneIndex].setHeight(110);
      changed = true;
    }
    if (changed && dataRef.current.length > 0) {
      updateAllSeries();
      chart.timeScale().fitContent();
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

  // 6. 参数变化静默刷新 —— Bands 显隐开关与全部 smc_* 参数除外
  //    （Bands 只影响前端显隐；SMC 为纯前端计算，均不应触发网络重取）
  const fetchSigRef = useRef<string>("");
  useEffect(() => {
    if (!isChartReady) return;
    const sig = Object.entries(indicatorParams)
      .filter(([k]) => k !== "avwap_bands" && !String(k).startsWith("smc_"))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join("&");
    if (fetchSigRef.current && sig === fetchSigRef.current) return;
    fetchSigRef.current = sig;
    fetchAllData(null, false);
  }, [indicatorParams, isChartReady]);

  // ============================================================
  // ★ SMC：纯前端计算链（参数变化零网络请求，见 effect 6 签名排除）
  // ============================================================
  // 算法参数（仅影响计算本体的子集；纯显隐/样式项在下方 smcDraw 过滤）
  const smcComputeParams = useMemo(
    () => ({
      swingsLength: Math.max(10, Number(indicatorParams.smc_swings_length ?? 50) || 50),
      confluenceFilter: indicatorParams.smc_confluence === "on",
      obFilter: (String(indicatorParams.smc_ob_filter ?? "Atr") === "Cumulative Mean Range" ? "cmr" : "atr") as "cmr" | "atr",
      obMitigation: (String(indicatorParams.smc_ob_mitigation ?? "High/Low") === "Close" ? "close" : "hl") as "close" | "hl",
      eqLength: Math.max(1, Number(indicatorParams.smc_eq_length ?? 3) || 3),
      eqThreshold: Number(indicatorParams.smc_eq_threshold ?? 0.1),
      fvgAutoThreshold: indicatorParams.smc_fvg_auto_threshold !== "off",
    }),
    [indicatorParams],
  );
  // 全量已加载 K 线（updateAllSeries 去重排序后的 dataRef）→ SmcBar[]
  // 索引与 series logical 一一对应（Time 为秒；computeMtfLevels 内部兼容秒/毫秒）
  const smcBars = useMemo<SmcBar[]>(() => {
    return dataRef.current.map((d) => ({
      time: Math.floor(Date.parse(`${String(d.trade_date).substring(0, 10)}T00:00:00Z`) / 1000),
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
  // 显示开关 + Mode（Present = 每类结构只保留最新一条，Pine var 覆盖语义）
  const smcView = useMemo<SmcResult | null>(() => {
    if (!smcVisible) return null;
    return String(indicatorParams["smc_mode"] ?? "Historical") === "Present"
      ? applyPresentMode(smcResult)
      : smcResult;
  }, [smcVisible, smcResult, indicatorParams]);
  // 绘制数据：按显隐/数量/方向过滤/风格(Monochrome)组装，注入 SmcDrawPrimitive
  const smcDraw = useMemo<SmcDrawData>(() => {
    const empty: SmcDrawData = {
      structures: [], swingPoints: [], obs: [], equals: [],
      fvgs: [], trailing: null, zones: [], mtf: [],
    };
    if (!smcView) return empty;
    const P = (k: string, dflt: string) => String(indicatorParams[k] ?? dflt);
    const on = (k: string, dflt = "on") => P(k, dflt) === "on";
    const mono = P("smc_style", "Colored") === "Monochrome";
    const cBull = mono ? SMC_MONO_BULL : SMC_BULL;
    const cBear = mono ? SMC_MONO_BEAR : SMC_BEAR;
    const sz = (k: string, dflt: string) => SMC_SIZE_MAP[P(k, dflt)] ?? 10;
    const clampCount = (k: string) =>
      Math.max(1, Math.min(20, Number(indicatorParams[k] ?? 5) || 5));
    // 结构线：internal/swing 显隐 + 方向 tag 过滤（All / BOS / CHoCH）
    const structures = smcView.structures
      .filter((s) => {
        const show = s.internal ? on("smc_show_internal") : on("smc_show_swing");
        if (!show) return false;
        const opt = s.internal
          ? P(s.dir === "bull" ? "smc_internal_bull" : "smc_internal_bear", "All")
          : P(s.dir === "bull" ? "smc_swing_bull" : "smc_swing_bear", "All");
        return opt === "All" || opt === s.kind;
      })
      .map((s) => ({
        startIdx: s.startIdx, endIdx: s.endIdx, level: s.level,
        dir: s.dir, internal: s.internal, text: s.kind,
        color: s.dir === "bull" ? cBull : cBear,
        size: s.internal ? sz("smc_internal_label", "tiny") : sz("smc_swing_label", "small"),
      }));
    const swingPoints = on("smc_show_swing_points", "off")
      ? smcView.swingPoints.map((p) => ({
          idx: p.idx, price: p.price, text: p.text,
          color: p.text === "HL" || p.text === "LL" ? cBull : cBear,
          size: sz("smc_swing_label", "small"),
        }))
      : [];
    const obs: SmcDrawData["obs"] = [];
    if (on("smc_show_internal_ob")) {
      smcView.internalOBs.slice(0, clampCount("smc_internal_ob_count")).forEach((ob) =>
        obs.push({
          startIdx: ob.startIdx, top: ob.top, bottom: ob.bottom, border: false,
          color: mono
            ? ob.dir === "bear" ? "rgba(93,96,107,0.2)" : "rgba(178,181,190,0.2)"
            : ob.dir === "bull" ? SMC_INTERNAL_OB_BULL : SMC_INTERNAL_OB_BEAR,
        }),
      );
    }
    if (on("smc_show_swing_ob", "off")) {
      smcView.swingOBs.slice(0, clampCount("smc_swing_ob_count")).forEach((ob) =>
        obs.push({
          startIdx: ob.startIdx, top: ob.top, bottom: ob.bottom, border: true,
          color: mono
            ? ob.dir === "bear" ? "rgba(93,96,107,0.2)" : "rgba(178,181,190,0.2)"
            : ob.dir === "bull" ? SMC_SWING_OB_BULL : SMC_SWING_OB_BEAR,
        }),
      );
    }
    const equals = on("smc_show_equal")
      ? smcView.equalHLs.map((e) => ({
          idx1: e.idx1, price1: e.price1, idx2: e.idx2, price2: e.price2, kind: e.kind,
          color: mono ? (e.kind === "EQH" ? cBear : cBull) : SMC_EQ_COLORS[e.kind] ?? cBear,
          size: sz("smc_eq_label", "tiny"),
        }))
      : [];
    const fvgs = on("smc_show_fvg", "off")
      ? smcView.fvgs.map((f) => ({
          startIdx: f.startIdx,
          extend: Math.max(0, Number(indicatorParams.smc_fvg_extend ?? 1) || 0),
          top: f.top, bottom: f.bottom,
          color: mono
            ? f.dir === "bull" ? "rgba(178,181,190,0.3)" : "rgba(93,96,107,0.3)"
            : f.dir === "bull" ? SMC_FVG_BULL : SMC_FVG_BEAR,
        }))
      : [];
    const trailing =
      on("smc_show_strong_weak") && smcView.trailing
        ? { ...smcView.trailing, bull: cBull, bear: cBear }
        : null;
    const zones =
      on("smc_show_pd", "off") && smcView.zones.length > 0
        ? smcView.zones.map((z) => ({
            startIdx: z.startIdx, top: z.top, bottom: z.bottom, kind: z.kind,
            fill: mono
              ? z.kind === "Premium" ? "rgba(93,96,107,0.2)"
                : z.kind === "Discount" ? "rgba(178,181,190,0.2)"
                  : "rgba(135,139,148,0.2)"
              : z.kind === "Premium" ? "rgba(242,54,69,0.2)"
                : z.kind === "Discount" ? "rgba(8,153,129,0.2)"
                  : "rgba(135,139,148,0.2)",
            text: mono
              ? z.kind === "Premium" ? SMC_MONO_BEAR
                : z.kind === "Discount" ? SMC_MONO_BULL : "#878b94"
              : z.kind === "Premium" ? SMC_BEAR
                : z.kind === "Discount" ? SMC_BULL : "#878b94",
          }))
        : [];
    const mtf: SmcDrawData["mtf"] = [];
    const pushMtf = (
      lv: SmcMtfLevels["daily"], onKey: string, hi: string, lo: string,
    ) => {
      if (!on(onKey, "off") || !lv) return;
      mtf.push({ idx: lv.highIdx, price: lv.high, label: hi });
      mtf.push({ idx: lv.lowIdx, price: lv.low, label: lo });
    };
    pushMtf(smcMtf.daily, "smc_show_daily", "PDH", "PDL");
    pushMtf(smcMtf.weekly, "smc_show_weekly", "PWH", "PWL");
    pushMtf(smcMtf.monthly, "smc_show_monthly", "PMH", "PML");
    return { structures, swingPoints, obs, equals, fvgs, trailing, zones, mtf };
  }, [smcView, smcMtf, indicatorParams]);
  // 绘制数据注入 primitive（空数据 = 全部不画，等价隐藏）
  useEffect(() => {
    if (!isChartReady) return;
    smcPrimitiveRef.current?.updateData(smcDraw);
  }, [smcDraw, isChartReady]);
  // Color Candles：bias 缓存 + K 线重着色（关闭时回落主题默认色）
  useEffect(() => {
    smcBiasRef.current =
      smcVisible && String(indicatorParams["smc_color_candles"] ?? "off") === "on"
        ? smcResult.candleBias
        : null;
    applyCandleData();
  }, [smcResult, smcVisible, indicatorParams, isChartReady, dataVersion, theme]);

  // 主图开关
  useEffect(() => {
    sma20SeriesRef.current?.applyOptions({ visible: overlays.sma20 });
    sma60SeriesRef.current?.applyOptions({ visible: overlays.sma60 });
    kama10SeriesRef.current?.applyOptions({ visible: overlays.kama10 });
    bollUpperRef.current?.applyOptions({ visible: overlays.boll });
    bollLowerRef.current?.applyOptions({ visible: overlays.boll });
    avwapSeriesRef.current?.applyOptions({ visible: overlays.avwap });
    if (dataRef.current.length > 0)
      refreshWatermarkText(hoverData || dataRef.current[dataRef.current.length - 1]);
  }, [overlays]);

  // AVWAP 标准差带显隐（主图 AVWAP 勾选 + avwap_bands 参数共同决定）
  useEffect(() => {
    const bandsOn =
      overlays.avwap &&
      String(indicatorParams["avwap_bands"] ?? "off") === "on";
    avwapUpperRef.current?.applyOptions({ visible: bandsOn });
    avwapLowerRef.current?.applyOptions({ visible: bandsOn });
  }, [overlays.avwap, indicatorParams]);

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
      refreshWatermarkText(hoverData || dataRef.current[dataRef.current.length - 1]);
    }
  }, [theme]);

  const loadHistoryData = async () => {
    if (isFetchingRef.current || !hasMoreRef.current || !firstDateRef.current) return;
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
                ((hoverData.open - hoverData.prevClose) / hoverData.prevClose) * 100,
              )}
            </span>
            <span>
              高: {formatNum(hoverData.high)}{" "}
              {renderPct(
                ((hoverData.high - hoverData.prevClose) / hoverData.prevClose) * 100,
              )}
            </span>
            <span>
              低: {formatNum(hoverData.low)}{" "}
              {renderPct(
                ((hoverData.low - hoverData.prevClose) / hoverData.prevClose) * 100,
              )}
            </span>
            <span>
              收: {formatNum(hoverData.close)}{" "}
              {renderPct(
                ((hoverData.close - hoverData.prevClose) / hoverData.prevClose) * 100,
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
      {/* ★ SMC 改造：SMCOverlay 已退役——全部图形由 SmcDrawPrimitive 绘制 */}
    </div>
  );
}
