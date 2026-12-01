// src/components/KLineChart.tsx
import { useEffect, useRef, useState } from 'react';
import { createChart, ColorType, CandlestickSeries, HistogramSeries, LineSeries } from 'lightweight-charts';
import type {
  IChartApi, ISeriesApi, LogicalRange, MouseEventParams,
  ISeriesPrimitive, SeriesAttachedParameter, IPrimitivePaneRenderer,
  Time, SeriesType
} from 'lightweight-charts';
import { themes } from '../themes';
import type { ThemeType } from '../themes';
import VolumeProfile from './VolumeProfile';

type SubIndicatorType = 'volume' | 'macd' | 'kdj' | 'cvd' | 'delta' | 'squeeze';

interface Props {
  symbol: string;
  theme: ThemeType;
  subIndicators: SubIndicatorType[];
  overlays: { sma20: boolean; sma60: boolean; kama10: boolean; boll: boolean; avwap: boolean };
  anchorDate?: string;
  isVpvrVisible: boolean;
  stockName?: string;
  indicatorParams: Record<string, string>;
  adjustType: 'qfq' | 'hfq' | 'none';
  onSwitchSymbol?: (direction: 'up' | 'down') => void;
  onOpenParams?: (targetIndicator: string) => void;
}

const hexToRgba = (hex: string, alpha: number): string => {
  const h = hex.replace('#', '');
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

// 均量线配置
// 颜色顺序对应后端返回的 vol_ma1 / vol_ma2 / vol_ma3
// 默认周期 "5,10,20"，由 App.tsx 的 indicatorParams['vol_ma'] 随请求传给后端
const VOL_MA_COLORS = ['#ffeb3b', '#26c6da', '#e040fb'];
const VOL_MA_DEFAULT = '5,10,20';

// ★★★ 修改点：齿轮热区（窗格内相对坐标，与绘制位置对应，略放宽便于点中）★★★
const GEAR_ZONE = { x1: 3, y1: 1, x2: 30, y2: 25 };

// ★★★ 修改点：现场量测各窗格画布顶部（容器相对坐标）★★★
// 原理：v5 每个窗格是独立的 DOM/画布。宽度 ≥ 容器一半、高度 ≥ 40px 的 canvas
// 即窗格画布（价格轴窄、时间轴矮，均被排除）；同一窗格可能有主/overlay 两层
// 画布（top 相同），按 top 去重。每次事件现场量测，天然兼容用户拖动分隔条调整
// 窗格高度的场景（库没有窗格尺寸变化回调，见 Discussion #1858）。
// 若量得的窗格数与 chart.panes() 不符，回退用 getHeight() 累加。
const measurePaneTops = (container: HTMLElement, chart: IChartApi): number[] => {
  const containerRect = container.getBoundingClientRect();
  const canvases = Array.from(container.querySelectorAll('canvas')) as HTMLCanvasElement[];
  const tops: number[] = [];
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    if (r.width < containerRect.width * 0.5 || r.height < 40) continue;
    const top = r.top - containerRect.top;
    if (!tops.some(t => Math.abs(t - top) < 3)) tops.push(top);
  }
  tops.sort((a, b) => a - b);
  if (tops.length === chart.panes().length) return tops;
  const fallback: number[] = [];
  try {
    let acc = 0;
    for (const p of chart.panes()) { fallback.push(acc); acc += p.getHeight(); }
    return fallback;
  } catch {
    return tops.length > 0 ? tops : [0];
  }
};

// ============================================================
// 指标标题 Primitive：齿轮 + "名称: 数值" 分段彩色排布（纯视觉）
// ★★★ 修改点说明：移除了 hitTest / clicked —— 库的 hitTest 传全图坐标、
//      param.point 却是窗格坐标，两套坐标系互相矛盾，基于它们的命中/路由
//      在多窗格下必然出错（副图齿轮会被误判为主图）。齿轮点击改由
//      原生 DOM 事件路由（见初始化 effect），本组件只负责画。
// ============================================================
type TitlePart = { text: string; color?: string };

class IndicatorTitlePrimitive implements ISeriesPrimitive<Time> {
  private _parts: TitlePart[] = [];
  private _color: string = '#000';
  private _bgColor: string = 'rgba(30, 34, 45, 0.85)';
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._requestUpdate = param.requestUpdate;
  }

  detached() {
    this._requestUpdate = undefined;
  }

  // 兼容旧接口：整串单色文本
  updateText(text: string) {
    this.updateParts(text ? [{ text }] : []);
  }

  // 多段彩色文本，按顺序从左到右排布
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
    return [{
      renderer: (): IPrimitivePaneRenderer => ({
        draw: (target: any) => {
          target.useBitmapCoordinateSpace((scope: any) => {
            const ctx: CanvasRenderingContext2D = scope.context;
            const hpr: number = scope.horizontalPixelRatio || 1;
            const vpr: number = scope.verticalPixelRatio || 1;
            const FONT = `${Math.round(12 * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
            const GEAR = '⚙️';
            const CHIP = { x: 3, y: 3, h: 19 };
            const PAD_X = 5, GAP = 6, SEG_GAP = 12;
            const BASELINE = 18;

            ctx.save();
            ctx.font = FONT;
            ctx.textBaseline = 'alphabetic';

            const gearW = ctx.measureText(GEAR).width;
            const segW = self._parts.map(p => ctx.measureText(p.text).width);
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
              rr
                ? rr.call(ctx, CHIP.x * hpr, CHIP.y * vpr, w, CHIP.h * vpr, 3 * vpr)
                : ctx.rect(CHIP.x * hpr, CHIP.y * vpr, w, CHIP.h * vpr);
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
        }
      })
    }];
  }
}
// ====================================================

export default function KLineChart({ symbol, theme, subIndicators,
  overlays, anchorDate, isVpvrVisible, stockName, indicatorParams, adjustType, onSwitchSymbol, onOpenParams }: Props) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const sma20SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const sma60SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const kama10SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bollUpperRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bollLowerRef = useRef<ISeriesApi<'Line'> | null>(null);
  const avwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const activeSubIndicatorsRef = useRef<SubIndicatorType[]>([]);
  const subSeriesMap = useRef<Map<SubIndicatorType, ISeriesApi<SeriesType>[]>>(new Map());
  const subPrimitivesMap = useRef<Map<SubIndicatorType, IndicatorTitlePrimitive>>(new Map());
  const mainPrimitiveRef = useRef<IndicatorTitlePrimitive | null>(null);
  const [isChartReady, setIsChartReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hoverData, setHoverData] = useState<any>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [chartWidth, setChartWidth] = useState(1000);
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
  useEffect(() => { symbolRef.current = symbol; }, [symbol]);
  useEffect(() => { themeRef.current = theme; }, [theme]);
  useEffect(() => { overlaysRef.current = overlays; }, [overlays]);
  useEffect(() => { subIndicatorsRef.current = subIndicators; }, [subIndicators]);
  useEffect(() => { anchorDateRef.current = anchorDate; }, [anchorDate]);
  useEffect(() => { stockNameRef.current = stockName; }, [stockName]);
  useEffect(() => { paramsRef.current = indicatorParams; }, [indicatorParams]);
  useEffect(() => { onSwitchSymbolRef.current = onSwitchSymbol; }, [onSwitchSymbol]);
  useEffect(() => { onOpenParamsRef.current = onOpenParams; }, [onOpenParams]);
  const loadHistoryRef = useRef<() => void>(() => {});
  const formatNum = (num: number | undefined | null) => (num === undefined || num === null || isNaN(num)) ? '-' : num.toFixed(2);

  const adjustRightScale = (visible: boolean) => {
    if (chartRef.current) {
      chartRef.current.applyOptions({
        rightPriceScale: { minimumWidth: visible ? 200 : 60 }
      });
    }
  };

  const refreshWatermarkText = (currentHover: any) => {
    const colors = themes[themeRef.current];
    // 1. 主图图例
    if (mainPrimitiveRef.current) {
      const parts: TitlePart[] = [];
      if (stockNameRef.current) parts.push({ text: `[${stockNameRef.current}]`, color: colors.textColor });
      if (overlaysRef.current.sma20) parts.push({ text: `SMA20: ${formatNum(currentHover?.sma_20)}`, color: 'orange' });
      if (overlaysRef.current.sma60) parts.push({ text: `SMA60: ${formatNum(currentHover?.sma_60)}`, color: 'cyan' });
      if (overlaysRef.current.kama10) parts.push({ text: `KAMA10: ${formatNum(currentHover?.kama_10)}`, color: '#ff9800' });
      if (overlaysRef.current.boll) {
        parts.push({ text: `UP: ${formatNum(currentHover?.boll_upper)}`, color: 'gray' });
        parts.push({ text: `DN: ${formatNum(currentHover?.boll_lower)}`, color: 'gray' });
      }
      if (overlaysRef.current.avwap) parts.push({ text: `AVWAP: ${formatNum(currentHover?.avwap)}`, color: 'magenta' });
      mainPrimitiveRef.current.updateParts(parts);
    }
    // 2. 副图图例
    activeSubIndicatorsRef.current.forEach((id) => {
      const p = subPrimitivesMap.current.get(id);
      if (!p) return;
      let parts: TitlePart[] = [];
      if (id === 'volume') {
        // 图例加入三条均量线分段，周期标签实时读取 vol_ma 参数
        // 单位约定沿用现有 VOL 图例：后端 vol ÷ 100 = 手；均量线进一步 ÷10000 = 万手
        const fmtHands = (v: any) => {
          const n = Number(v);
          return Number.isFinite(n) ? (n / 100 / 10000).toFixed(2) + '万手' : '-';
        };
        parts = [{
          text: `VOL: ${currentHover?.vol != null ? (Number(currentHover.vol) / 100).toFixed(0) + '手' : '-'}`,
          color: colors.textColor,
        }];
        const periods = String(paramsRef.current['vol_ma'] ?? VOL_MA_DEFAULT)
          .split(',').map(t => t.trim()).filter(Boolean);
        (['vol_ma1', 'vol_ma2', 'vol_ma3'] as const).forEach((key, i) => {
          if (!periods[i]) return;
          parts.push({ text: `MA${periods[i]}: ${fmtHands(currentHover?.[key])}`, color: VOL_MA_COLORS[i] });
        });
      } else if (id === 'macd') {
        const h = Number(currentHover?.macd_hist);
        parts = [
          { text: `MACD: ${isNaN(h) ? '-' : h.toFixed(2)}`, color: colors.textColor },
          { text: `DIF: ${formatNum(currentHover?.macd_dif)}`, color: 'orange' },
          { text: `DEA: ${formatNum(currentHover?.macd_dea)}`, color: 'yellow' },
        ];
      } else if (id === 'kdj') {
        parts = [
          { text: `K: ${formatNum(currentHover?.kdj_k)}`, color: themeRef.current === 'dark' ? 'white' : '#333333' },
          { text: `D: ${formatNum(currentHover?.kdj_d)}`, color: 'yellow' },
          { text: `J: ${formatNum(currentHover?.kdj_j)}`, color: 'magenta' },
        ];
      } else if (id === 'cvd') {
        parts = [{ text: `CVD: ${currentHover?.cvd?.toLocaleString() || '-'}`, color: '#2962ff' }];
      } else if (id === 'delta') {
        const d = Number(currentHover?.delta);
        parts = [{
          text: `Delta: ${isNaN(d) ? '-' : Math.round(d).toLocaleString()}`,
          color: isNaN(d) ? colors.textColor : (d >= 0 ? colors.upColor : colors.downColor),
        }];
      } else if (id === 'squeeze') {
        const on = !!currentHover?.squeeze_on;
        parts = [{
          text: `SQZ: ${Number(currentHover?.squeeze_momentum || 0).toFixed(4)}${on ? ' 【挤压中】' : ''}`,
          color: on ? '#ffeb3b' : colors.textColor,
        }];
      }
      p.updateParts(parts);
    });
  };

  const updateAllSeries = () => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    const indMap = new Map();
    indicatorDataRef.current.forEach(row => indMap.set(row.trade_date, row));
    const merged = klineDataRef.current.map(k => {
      const ind = indMap.get(k.trade_date) || {};
      return { ...k, ...ind };
    });
    const data = [...merged]
      .sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
      .filter((item, index, self) => index === 0 || String(item.trade_date) !== String(self[index - 1].trade_date));
    dataRef.current = data;
    const colors = themes[themeRef.current];
    const fd = (d: any) => String(d).substring(0, 10);
    const safeNum = (v: any) => (Number.isFinite(v) && v !== null) ? Number(v) : null;
    const clean = (arr: any[]) => arr.filter(item => item.value !== null && item.value !== undefined);
    try {
      candleSeriesRef.current.setData(data.map(i => ({ time: fd(i.trade_date), open: safeNum(i.open) || 0, high: safeNum(i.high) || 0, low: safeNum(i.low) || 0, close: safeNum(i.close) || 0 })));
      sma20SeriesRef.current?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.sma_20) }))));
      sma60SeriesRef.current?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.sma_60) }))));
      kama10SeriesRef.current?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.kama_10) }))));
      bollUpperRef.current?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.boll_upper) }))));
      bollLowerRef.current?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.boll_lower) }))));
      avwapSeriesRef.current?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.avwap) }))));
      activeSubIndicatorsRef.current.forEach(id => {
        const s = subSeriesMap.current.get(id);
        if (!s || s.length === 0) return;
        if (id === 'volume') {
          s[0].setData(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.vol) || 0, color: i.close >= i.open ? colors.upColor : colors.downColor })));
          // 三条均量线数据（后端返回 vol_ma1/2/3 列；窗口未满的前 n-1 根为 null，clean() 自动跳过）
          s[1]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma1) }))));
          s[2]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma2) }))));
          s[3]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma3) }))));
        }
        else if (id === 'macd') {
          s[0].setData(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.macd_hist) || 0, color: (i.macd_hist || 0) >= 0 ? colors.upColor : colors.downColor })));
          s[1]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.macd_dif) }))));
          s[2]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.macd_dea) }))));
        }
        else if (id === 'kdj') {
          s[0].setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.kdj_k) }))));
          s[1]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.kdj_d) }))));
          s[2]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.kdj_j) }))));
        }
        else if (id === 'cvd') s[0].setData(clean(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.cvd) }))));
        else if (id === 'delta') s[0].setData(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.delta) || 0, color: (i.delta || 0) >= 0 ? colors.upColor : colors.downColor })));
        else if (id === 'squeeze') {
          s[0].setData(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.squeeze_momentum) || 0, color: i.squeeze_on ? '#ffeb3b' : (safeNum(i.squeeze_momentum) || 0) >= 0 ? colors.upColor : colors.downColor })));
          s[1]?.setData(clean(data.map(i => ({ time: fd(i.trade_date), value: i.squeeze_on ? 0 : null }))));
        }
      });
      refreshWatermarkText(data.length > 0 ? data[data.length - 1] : null);
    } catch (e) {
      console.warn("渲染拦截", e);
    }
  };

  const fetchAllData = async (before_date: string | null = null, isAppend = false) => {
    try {
      const klineUrl = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbol}&limit=300${before_date ? `&before_date=${before_date}` : ''}&adjust_type=${adjustType}`;
      const payload = {
        symbol: symbol,
        limit: 300,
        before_date: before_date,
        anchor_date: anchorDate,
        indicators: paramsRef.current,  // vol_ma 在此字典中随请求传给后端
        adjust_type: adjustType
      };
      const [klineRes, indRes] = await Promise.all([
        fetch(klineUrl).then(r => r.json()),
        fetch(`${import.meta.env.VITE_API_URL}/indicators`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }).then(r => r.json())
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
          chartRef.current.priceScale('right').applyOptions({ autoScale: true });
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
      rightPriceScale: { minimumWidth: isVpvrVisible ? 200 : 60 }
    });
    const resizeObserver = new ResizeObserver((entries) => {
      if (entries[0]) setChartWidth(entries[0].contentRect.width);
    });
    resizeObserver.observe(containerEl);
    candleSeriesRef.current = chart.addSeries(CandlestickSeries, { borderVisible: false, lastValueVisible: true });
    sma20SeriesRef.current = chart.addSeries(LineSeries, { color: 'orange', lineWidth: 1, crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false });
    sma60SeriesRef.current = chart.addSeries(LineSeries, { color: 'cyan', lineWidth: 1, crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false });
    kama10SeriesRef.current = chart.addSeries(LineSeries, { color: '#ff9800', lineWidth: 1, crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false });
    bollUpperRef.current = chart.addSeries(LineSeries, { color: 'gray', lineWidth: 1, lineStyle: 2, lastValueVisible: false, priceLineVisible: false });
    bollLowerRef.current = chart.addSeries(LineSeries, { color: 'gray', lineWidth: 1, lineStyle: 2, lastValueVisible: false, priceLineVisible: false });
    avwapSeriesRef.current = chart.addSeries(LineSeries, { color: 'magenta', lineWidth: 2, crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false });
    const currentColors = themes[themeRef.current];
    chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: currentColors.background }, textColor: currentColors.textColor },
      grid: { vertLines: { color: currentColors.gridLines }, horzLines: { color: currentColors.gridLines } },
    });
    candleSeriesRef.current.applyOptions({
      upColor: currentColors.upColor, downColor: currentColors.downColor,
      wickUpColor: currentColors.upColor, wickDownColor: currentColors.downColor
    });
    const mainPrim = new IndicatorTitlePrimitive();
    mainPrim.updateColor(currentColors.textColor);
    mainPrim.updateBgColor(hexToRgba(currentColors.headerBg, 0.85));
    (candleSeriesRef.current as any).attachPrimitive(mainPrim);
    mainPrimitiveRef.current = mainPrim;
    chartRef.current = chart;
    chart.panes()[0].setHeight(400);
    setIsChartReady(true);

    // ★★★ 修改点：齿轮点击路由 —— 改用原生 DOM 事件（权威坐标系）★★★
    // 根因复盘：v5 中库事件 param.point 是【窗格内相对坐标】（每个窗格独立画布
    // 接收事件），而 primitive.hitTest 收到的又是【全图坐标】，两套坐标系互相
    // 矛盾。任何基于库坐标的"判定窗格"在副图上都会误判（点副图齿轮 → 弹出
    // 主图弹窗，正是你截图看到的现象）。
    // 方案：改用浏览器原生事件坐标（clientX/Y → 容器相对，绝无歧义），点击瞬间
    //       现场量测各窗格画布位置判定窗格归属（兼容拖动分隔条调整高度）。
    let downPos: { x: number; y: number } | null = null;
    const onContainerMouseDown = (e: MouseEvent) => {
      downPos = { x: e.clientX, y: e.clientY };
    };
    const onContainerClick = (e: MouseEvent) => {
      const c = chartRef.current;
      if (!c || !(e.target instanceof HTMLCanvasElement)) return;
      // 拖拽平移后松手也会触发 click，位移超过 4px 视为拖拽，不当作点击
      if (downPos && (Math.abs(e.clientX - downPos.x) > 4 || Math.abs(e.clientY - downPos.y) > 4)) return;
      const rect = containerEl.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const tops = measurePaneTops(containerEl, c);
      let paneIdx = -1;
      for (let i = tops.length - 1; i >= 0; i--) {
        if (y >= tops[i]) { paneIdx = i; break; }
      }
      if (paneIdx < 0) return;
      const relY = y - tops[paneIdx];
      if (x < GEAR_ZONE.x1 || x > GEAR_ZONE.x2 || relY < GEAR_ZONE.y1 || relY > GEAR_ZONE.y2) return;
      // 窗格序号 → 指标 target：0 = 主图，i ≥ 1 = 第 i-1 个副图（与创建顺序一致）
      const target = paneIdx === 0 ? 'main' : activeSubIndicatorsRef.current[paneIdx - 1];
      if (target && onOpenParamsRef.current) onOpenParamsRef.current(target);
    };
    // 原生 mousemove：tooltip 定位 + 齿轮悬停指针
    // （param.point 是窗格相对坐标，直接拿来定位 tooltip 在副图会飘到顶部，弃用）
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
        if (y >= tops[i]) { paneIdx = i; break; }
      }
      let inGear = false;
      if (paneIdx >= 0) {
        const relY = y - tops[paneIdx];
        inGear = x >= GEAR_ZONE.x1 && x <= GEAR_ZONE.x2 && relY >= GEAR_ZONE.y1 && relY <= GEAR_ZONE.y2;
      }
      const el = e.target as HTMLElement;
      const want = inGear ? 'pointer' : '';
      if (el.style.cursor !== want) el.style.cursor = want;
    };
    containerEl.addEventListener('mousedown', onContainerMouseDown);
    containerEl.addEventListener('click', onContainerClick);
    containerEl.addEventListener('mousemove', onContainerMouseMove);

    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (!param.point || !param.time) {
        setHoverData(null);
        if (dataRef.current.length > 0) refreshWatermarkText(dataRef.current[dataRef.current.length - 1]);
        return;
      }
      // 注意：param.point 为窗格内相对坐标，仅用于数据联动；
      // tooltip 定位已改由原生 mousemove 提供（容器相对坐标）。
      const dateStr = String(param.time).substring(0, 10);
      const idx = dataRef.current.findIndex(d => String(d.trade_date).substring(0, 10) === dateStr);
      if (idx !== -1) {
        const d = dataRef.current[idx];
        const prevClose = idx > 0 ? dataRef.current[idx - 1].close : d.open;
        const currentHover = { ...d, prevClose, amplitude: ((d.high - d.low) / prevClose) * 100 };
        setHoverData(currentHover);
        refreshWatermarkText(currentHover);
      }
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange((range: LogicalRange | null) => {
      if (!range || isFetchingRef.current || !hasMoreRef.current || dataRef.current.length === 0) return;
      if (range.from < 5) {
        if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
        loadDebounceRef.current = setTimeout(() => loadHistoryRef.current(), 200);
      }
    });
    return () => {
      containerEl.removeEventListener('mousedown', onContainerMouseDown);
      containerEl.removeEventListener('click', onContainerClick);
      containerEl.removeEventListener('mousemove', onContainerMouseMove);
      chart.remove();
      resizeObserver.disconnect();
      if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
    };
  }, []);

  // 2. 全局键盘快捷键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const chart = chartRef.current;
      if (!chart) return;
      const timeScale = chart.timeScale();
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const visibleRange = timeScale.getVisibleLogicalRange();
        if (visibleRange) {
          const shift = e.key === 'ArrowLeft' ? -1 : 1;
          timeScale.setVisibleLogicalRange({ from: visibleRange.from + shift, to: visibleRange.to + shift });
        }
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const currentSpacing = timeScale.options().barSpacing;
        let newSpacing = currentSpacing;
        if (e.key === 'ArrowUp') newSpacing = currentSpacing * 1.1;
        if (e.key === 'ArrowDown') newSpacing = currentSpacing * 0.9;
        timeScale.applyOptions({ barSpacing: Math.max(1, newSpacing) });
      }
      if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault();
        if (onSwitchSymbolRef.current) {
          onSwitchSymbolRef.current(e.key === 'PageUp' ? 'up' : 'down');
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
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
    const toRemove = activeSubIndicatorsRef.current.filter(id => !subIndicators.includes(id));
    for (const id of toRemove) {
      const paneIndex = activeSubIndicatorsRef.current.indexOf(id) + 1;
      chart.removePane(paneIndex);
      subSeriesMap.current.delete(id);
      subPrimitivesMap.current.delete(id);
      activeSubIndicatorsRef.current = activeSubIndicatorsRef.current.filter(x => x !== id);
      changed = true;
    }
    const toAdd = subIndicators.filter(id => !activeSubIndicatorsRef.current.includes(id));
    for (const id of toAdd) {
      const paneIndex = activeSubIndicatorsRef.current.length + 1;
      const prim = new IndicatorTitlePrimitive();
      prim.updateColor(colors.textColor);
      prim.updateBgColor(hexToRgba(colors.headerBg, 0.85));
      if (id === 'volume') {
        const s = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol_scale', lastValueVisible: true, priceLineVisible: false }, paneIndex);
        // 成交量窗格三条均量线（周期由请求参数 vol_ma 决定，数值来自 vol_ma1/2/3 列）
        const ma1 = chart.addSeries(LineSeries, { color: VOL_MA_COLORS[0], lineWidth: 1, priceScaleId: 'vol_scale', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }, paneIndex);
        const ma2 = chart.addSeries(LineSeries, { color: VOL_MA_COLORS[1], lineWidth: 1, priceScaleId: 'vol_scale', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }, paneIndex);
        const ma3 = chart.addSeries(LineSeries, { color: VOL_MA_COLORS[2], lineWidth: 1, priceScaleId: 'vol_scale', lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [s, ma1, ma2, ma3]);
        (s as any).attachPrimitive(prim);
      } else if (id === 'macd') {
        const h = chart.addSeries(HistogramSeries, { priceScaleId: 'macd_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const d = chart.addSeries(LineSeries, { color: 'orange', lineWidth: 1, priceScaleId: 'macd_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const e = chart.addSeries(LineSeries, { color: 'yellow', lineWidth: 1, priceScaleId: 'macd_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [h, d, e]);
        (h as any).attachPrimitive(prim);
      } else if (id === 'kdj') {
        const k = chart.addSeries(LineSeries, { color: 'white', lineWidth: 1, priceScaleId: 'kdj_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const d = chart.addSeries(LineSeries, { color: 'yellow', lineWidth: 1, priceScaleId: 'kdj_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const j = chart.addSeries(LineSeries, { color: 'magenta', lineWidth: 1, priceScaleId: 'kdj_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [k, d, j]);
        (k as any).attachPrimitive(prim);
      } else if (id === 'cvd') {
        const l = chart.addSeries(LineSeries, { color: '#2962ff', lineWidth: 2, priceScaleId: 'cvd_scale', lastValueVisible: true, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [l]);
        (l as any).attachPrimitive(prim);
      } else if (id === 'delta') {
        const h = chart.addSeries(HistogramSeries, { priceScaleId: 'delta_scale', lastValueVisible: true, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [h]);
        (h as any).attachPrimitive(prim);
      } else if (id === 'squeeze') {
        const h = chart.addSeries(HistogramSeries, { priceScaleId: 'sqz_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const l = chart.addSeries(LineSeries, { color: 'yellow', lineWidth: 2, lineStyle: 1, priceScaleId: 'sqz_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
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

  // 6. 参数变化静默刷新
  useEffect(() => {
    if (!isChartReady) return;
    fetchAllData(null, false);
  }, [indicatorParams, isChartReady]);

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

  // 主图开关
  useEffect(() => {
    sma20SeriesRef.current?.applyOptions({ visible: overlays.sma20 });
    sma60SeriesRef.current?.applyOptions({ visible: overlays.sma60 });
    kama10SeriesRef.current?.applyOptions({ visible: overlays.kama10 });
    bollUpperRef.current?.applyOptions({ visible: overlays.boll });
    bollLowerRef.current?.applyOptions({ visible: overlays.boll });
    avwapSeriesRef.current?.applyOptions({ visible: overlays.avwap });
    if (dataRef.current.length > 0) refreshWatermarkText(hoverData || dataRef.current[dataRef.current.length - 1]);
  }, [overlays]);

  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    const colors = themes[theme];
    chartRef.current.applyOptions({
      layout: { background: { type: ColorType.Solid, color: colors.background }, textColor: colors.textColor },
      grid: { vertLines: { color: colors.gridLines }, horzLines: { color: colors.gridLines } },
    });
    candleSeriesRef.current.applyOptions({ upColor: colors.upColor, downColor: colors.downColor, wickUpColor: colors.upColor, wickDownColor: colors.downColor });
    const chipBg = hexToRgba(colors.headerBg, 0.85);
    mainPrimitiveRef.current?.updateColor(colors.textColor);
    mainPrimitiveRef.current?.updateBgColor(chipBg);
    subPrimitivesMap.current.forEach(p => {
      p.updateColor(colors.textColor);
      p.updateBgColor(chipBg);
    });
    if (dataRef.current.length > 0) {
      refreshWatermarkText(hoverData || dataRef.current[dataRef.current.length - 1]);
    }
  }, [theme]);

  const renderPct = (pct: number) => {
    const color = pct >= 0 ? themes[theme].upColor : themes[theme].downColor;
    return <span style={{ color }}>{pct >= 0 ? '+' : ''}{pct.toFixed(2)}%</span>;
  };
  const tooltipWidth = 220;
  const isRightSide = mousePos.x > chartWidth - tooltipWidth - 30;
  const tooltipLeft = isRightSide ? mousePos.x - tooltipWidth - 15 : mousePos.x + 15;
  const colors = themes[theme];
  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
      {loading && (
        <div style={{ position: 'absolute', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', zIndex: 20, color: colors.textColor, fontSize: 14 }}>
          加载中...
        </div>
      )}
      {loadingHistory && (
        <div style={{ position: 'absolute', top: 10, left: '50%', transform: 'translateX(-50%)', zIndex: 20, color: colors.textColor, fontSize: 12 }}>
          加载历史...
        </div>
      )}
      {hoverData && (
        <div style={{
          position: 'absolute', left: tooltipLeft, top: mousePos.y + 15, zIndex: 30, width: tooltipWidth,
          background: colors.headerBg, border: `1px solid ${colors.headerBorder}`, borderRadius: 4,
          padding: '8px 10px', fontSize: 12, color: colors.textColor, pointerEvents: 'none',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
            <span>{hoverData.trade_date}</span>
            <span style={{ color: hoverData.close >= hoverData.prevClose ? colors.upColor : colors.downColor, fontWeight: 600 }}>
              {formatNum(hoverData.close)}
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', rowGap: 4 }}>
            <span>开: {formatNum(hoverData.open)} {renderPct(((hoverData.open - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
            <span>高: {formatNum(hoverData.high)} {renderPct(((hoverData.high - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
            <span>低: {formatNum(hoverData.low)} {renderPct(((hoverData.low - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
            <span>收: {formatNum(hoverData.close)} {renderPct(((hoverData.close - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', marginTop: 6 }}>
            <span>振幅: {formatNum(hoverData.amplitude)}%</span>
            <span>换手: {formatNum(hoverData.turnover_rate)}%</span>
          </div>
          <div style={{ marginTop: 4 }}>
            量: {hoverData.vol ? (hoverData.vol / 100).toLocaleString() + '手' : '0'}
          </div>
        </div>
      )}
      <div ref={chartContainerRef} style={{ width: '100%', height: '100%' }} />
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
