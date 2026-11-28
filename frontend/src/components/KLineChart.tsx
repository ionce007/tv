// src/components/KLineChart.tsx
import { useEffect, useRef, useState } from 'react';
import { createChart, ColorType, CandlestickSeries, HistogramSeries, LineSeries } from 'lightweight-charts';
import type { IChartApi, ISeriesApi, LogicalRange, MouseEventParams, IPaneApi, ISeriesPrimitive, SeriesAttachedParameter } from 'lightweight-charts';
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
  stockName?: string; // <--- 新增
}

// ================= 自定义水印渲染类 =================
class CustomTextPrimitive implements ISeriesPrimitive<number> {
  private _pane: IPaneApi<number>;
  private _text: string = '';
  private _color: string = '#000';
  private _fontSize: number = 12;
  private _requestUpdate?: () => void;

  constructor(pane: IPaneApi<number>, color: string) {
    this._pane = pane;
    this._color = color;
  }

  attached(param: SeriesAttachedParameter<number>) {
    this._requestUpdate = param.requestUpdate;
  }

  detached() {
    this._requestUpdate = undefined;
  }

  updateText(text: string) {
    this._text = text;
    if (this._requestUpdate) this._requestUpdate();
  }

  updateColor(color: string) {
    this._color = color;
    if (this._requestUpdate) this._requestUpdate();
  }

  paneViews() {
    return [{
      renderer: () => ({
        draw: (target: any) => {
          if (!this._text) return;
          const ctx = target.useBitmapCoordinateSpace((scope: any) => scope.context);
          const pixelRatio = window.devicePixelRatio || 1;
          
          const x = 10 * pixelRatio;
          const y = 20 * pixelRatio;

          ctx.save();
          ctx.fillStyle = this._color;
          ctx.font = `${this._fontSize * pixelRatio}px sans-serif`;
          ctx.fillText(this._text, x, y);
          ctx.restore();
        }
      })
    }];
  }
}
// ====================================================

export default function KLineChart({ symbol, theme, subIndicators, overlays, anchorDate, isVpvrVisible, stockName }: Props) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  
  // 主图 Series
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const sma20SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const sma60SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const kama10SeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bollUpperRef = useRef<ISeriesApi<'Line'> | null>(null);
  const bollLowerRef = useRef<ISeriesApi<'Line'> | null>(null);
  const avwapSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  
  // 动态管理副图
  const activeSubIndicatorsRef = useRef<SubIndicatorType[]>([]);
  const subSeriesMap = useRef<Map<SubIndicatorType, ISeriesApi<any>[]>>(new Map());
  const subPrimitivesMap = useRef<Map<SubIndicatorType, CustomTextPrimitive>>(new Map());
  const mainPrimitiveRef = useRef<CustomTextPrimitive | null>(null);

  const [isChartReady, setIsChartReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [hoverData, setHoverData] = useState<any>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [chartWidth, setChartWidth] = useState(1000);

  const dataRef = useRef<any[]>([]); 
  const hasMoreRef = useRef(true);
  const firstDateRef = useRef<string | null>(null);
  const isFetchingRef = useRef(false);
  const loadDebounceRef = useRef<any>(null);

  const symbolRef = useRef(symbol);
  const themeRef = useRef(theme);
  const overlaysRef = useRef(overlays);
  const subIndicatorsRef = useRef(subIndicators);
  const anchorDateRef = useRef(anchorDate);
  const stockNameRef = useRef(stockName);

  useEffect(() => { symbolRef.current = symbol; }, [symbol]);
  useEffect(() => { themeRef.current = theme; }, [theme]);
  useEffect(() => { overlaysRef.current = overlays; }, [overlays]);
  useEffect(() => { subIndicatorsRef.current = subIndicators; }, [subIndicators]);
  useEffect(() => { anchorDateRef.current = anchorDate; }, [anchorDate]);
  useEffect(() => { stockNameRef.current = stockName; }, [stockName]);

  const loadHistoryRef = useRef<() => void>(() => {});

  const formatNum = (num: number | undefined | null) => (num === undefined || num === null || isNaN(num)) ? '-' : num.toFixed(2);

  // 动态调整右侧留白
  const adjustRightScale = (visible: boolean) => {
    if (chartRef.current) {
      chartRef.current.applyOptions({
        rightPriceScale: {
          minimumWidth: visible ? 200 : 60
        }
      });
    }
  };

  // 刷新文本逻辑
  const refreshWatermarkText = (currentHover: any) => {
    if (!mainPrimitiveRef.current) return;

    let mainText = "";
    // 【核心修改】：把股票名称作为主图水印的头部
    if (stockNameRef.current) {
      mainText += `[${stockNameRef.current}]   `;
    }
    if (overlaysRef.current.sma20) mainText += `SMA20: ${formatNum(currentHover?.sma_20)}   `;
    if (overlaysRef.current.sma60) mainText += `SMA60: ${formatNum(currentHover?.sma_60)}   `;
    if (overlaysRef.current.kama10) mainText += `KAMA10: ${formatNum(currentHover?.kama_10)}   `;
    if (overlaysRef.current.boll) mainText += `BOLL UP: ${formatNum(currentHover?.boll_upper)}   BOLL DN: ${formatNum(currentHover?.boll_lower)}   `;
    if (overlaysRef.current.avwap) mainText += `AVWAP: ${formatNum(currentHover?.avwap)}`;
    mainPrimitiveRef.current.updateText(mainText.trim());

    activeSubIndicatorsRef.current.forEach((id) => {
      const p = subPrimitivesMap.current.get(id);
      if (!p) return;
      
      let text = "";
      if (id === 'volume') text = `VOL: ${currentHover?.vol ? (currentHover.vol / 100).toFixed(0) + '手' : '-'}`;
      else if (id === 'macd') text = `MACD: ${formatNum(currentHover?.macd_hist)}   DIF: ${formatNum(currentHover?.macd_dif)}   DEA: ${formatNum(currentHover?.macd_dea)}`;
      else if (id === 'kdj') text = `K: ${formatNum(currentHover?.kdj_k)}   D: ${formatNum(currentHover?.kdj_d)}   J: ${formatNum(currentHover?.kdj_j)}`;
      else if (id === 'cvd') text = `CVD: ${currentHover?.cvd?.toLocaleString() || '-'}`;
      else if (id === 'delta') text = `Delta: ${currentHover?.delta?.toLocaleString() || '-'}`;
      else if (id === 'squeeze') text = `SQZ: ${Number(currentHover?.squeeze_momentum || 0).toFixed(4)}   ${currentHover?.squeeze_on ? '【挤压中】' : ''}`;
      
      p.updateText(text.trim());
    });
  };

  // 统一数据渲染
  const updateAllSeries = (originalData: any[]) => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    
    const data = [...originalData]
      .sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
      .filter((item, index, self) => index === 0 || String(item.trade_date) !== String(self[index - 1].trade_date));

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
        
        if (id === 'volume') s[0].setData(data.map(i => ({ time: fd(i.trade_date), value: safeNum(i.vol) || 0, color: i.close >= i.open ? colors.upColor : colors.downColor })));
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
    } catch (e) {
      console.warn("渲染拦截", e);
    }
  };

  // 1. 初始化图表
  useEffect(() => {
    if (!chartContainerRef.current) return;

    const chart = createChart(chartContainerRef.current, {
      autoSize: true,
      crosshair: { mode: 0 },
      timeScale: { timeVisible: true, secondsVisible: false },
      layout: { fontSize: 12, attributionLogo: false }, 
      rightPriceScale: { minimumWidth: isVpvrVisible ? 200 : 60 }
    });
    
    const resizeObserver = new ResizeObserver((entries) => {
      if (entries[0]) setChartWidth(entries[0].contentRect.width);
    });
    resizeObserver.observe(chartContainerRef.current);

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

    const mainPrim = new CustomTextPrimitive(chart.panes()[0], currentColors.textColor);
    (candleSeriesRef.current as any).attachPrimitive(mainPrim);
    mainPrimitiveRef.current = mainPrim;

    chartRef.current = chart;
    chart.panes()[0].setHeight(400);
    setIsChartReady(true);

    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (!param.point || !param.time) { 
        setHoverData(null); 
        if (dataRef.current.length > 0) refreshWatermarkText(dataRef.current[dataRef.current.length - 1]);
        return; 
      }
      setMousePos({ x: param.point.x, y: param.point.y });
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
      chart.remove();
      resizeObserver.disconnect();
      if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
    };
  }, []); 

  // 2. 监听 VPVR 显隐，动态调整右侧留白
  useEffect(() => {
    adjustRightScale(isVpvrVisible);
  }, [isVpvrVisible]);

  // 3. 动态增删副图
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
      
      if (id === 'volume') {
        const s = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol_scale', lastValueVisible: true, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [s]);
        const prim = new CustomTextPrimitive(chart.panes()[paneIndex], colors.textColor);
        (s as any).attachPrimitive(prim);
        subPrimitivesMap.current.set(id, prim);
      } else if (id === 'macd') {
        const h = chart.addSeries(HistogramSeries, { priceScaleId: 'macd_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const d = chart.addSeries(LineSeries, { color: 'orange', lineWidth: 1, priceScaleId: 'macd_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const e = chart.addSeries(LineSeries, { color: 'yellow', lineWidth: 1, priceScaleId: 'macd_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [h, d, e]);
        const prim = new CustomTextPrimitive(chart.panes()[paneIndex], colors.textColor);
        (h as any).attachPrimitive(prim);
        subPrimitivesMap.current.set(id, prim);
      } else if (id === 'kdj') {
        const k = chart.addSeries(LineSeries, { color: 'white', lineWidth: 1, priceScaleId: 'kdj_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const d = chart.addSeries(LineSeries, { color: 'yellow', lineWidth: 1, priceScaleId: 'kdj_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const j = chart.addSeries(LineSeries, { color: 'magenta', lineWidth: 1, priceScaleId: 'kdj_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [k, d, j]);
        const prim = new CustomTextPrimitive(chart.panes()[paneIndex], colors.textColor);
        (k as any).attachPrimitive(prim);
        subPrimitivesMap.current.set(id, prim);
      } else if (id === 'cvd') {
        const l = chart.addSeries(LineSeries, { color: '#2962ff', lineWidth: 2, priceScaleId: 'cvd_scale', lastValueVisible: true, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [l]);
        const prim = new CustomTextPrimitive(chart.panes()[paneIndex], colors.textColor);
        (l as any).attachPrimitive(prim);
        subPrimitivesMap.current.set(id, prim);
      } else if (id === 'delta') {
        const h = chart.addSeries(HistogramSeries, { priceScaleId: 'delta_scale', lastValueVisible: true, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [h]);
        const prim = new CustomTextPrimitive(chart.panes()[paneIndex], colors.textColor);
        (h as any).attachPrimitive(prim);
        subPrimitivesMap.current.set(id, prim);
      } else if (id === 'squeeze') {
        const h = chart.addSeries(HistogramSeries, { priceScaleId: 'sqz_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        const l = chart.addSeries(LineSeries, { color: 'yellow', lineWidth: 2, lineStyle: 1, priceScaleId: 'sqz_scale', lastValueVisible: false, priceLineVisible: false }, paneIndex);
        subSeriesMap.current.set(id, [h, l]);
        const prim = new CustomTextPrimitive(chart.panes()[paneIndex], colors.textColor);
        (h as any).attachPrimitive(prim);
        subPrimitivesMap.current.set(id, prim);
      }

      activeSubIndicatorsRef.current.push(id);
      chart.panes()[paneIndex].setHeight(110);
      changed = true;
    }

    if (changed && dataRef.current.length > 0) {
      updateAllSeries(dataRef.current);
      refreshWatermarkText(hoverData || dataRef.current[dataRef.current.length - 1]);
      chart.timeScale().fitContent();
    }
  }, [subIndicators, isChartReady]);

  // 监听股票代码变化
  useEffect(() => {
    setLoading(true);
    dataRef.current = [];
    firstDateRef.current = null;
    hasMoreRef.current = true;
    isFetchingRef.current = false;

    const url = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbol}&limit=300${anchorDate ? `&anchor_date=${anchorDate}` : ''}`;
    fetch(url)
      .then(res => res.json())
      .then(res => {
        if (res.code !== 200) throw new Error(res.msg);
        dataRef.current = res.data;
        if (res.data.length > 0) firstDateRef.current = String(res.data[0].trade_date).substring(0, 10);
        if (chartRef.current && isChartReady) {
          updateAllSeries(dataRef.current);
          chartRef.current.timeScale().fitContent();
          refreshWatermarkText(dataRef.current[dataRef.current.length - 1]);
        }
        setLoading(false);
      })
      .catch(err => { console.error(err); setLoading(false); });
  }, [symbol, anchorDate, isChartReady]);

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

  const loadHistoryData = async () => {
    if (isFetchingRef.current || !hasMoreRef.current || !firstDateRef.current) return;
    isFetchingRef.current = true;
    setLoadingHistory(true);
    try {
      const url = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbolRef.current}&limit=300&before_date=${firstDateRef.current}${anchorDate ? `&anchor_date=${anchorDate}` : ''}`;
      const res = await fetch(url);
      const resData = await res.json();
      if (resData.code !== 200 || resData.data.length === 0) { hasMoreRef.current = false; return; }
      dataRef.current = [...resData.data, ...dataRef.current];
      firstDateRef.current = String(resData.data[0].trade_date).substring(0, 10);
      updateAllSeries(dataRef.current);
    } finally {
      isFetchingRef.current = false;
      setLoadingHistory(false);
    }
  };
  loadHistoryRef.current = loadHistoryData;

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
          const shift = e.key === 'ArrowLeft' ? -2 : 2;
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
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    const colors = themes[theme];
    chartRef.current.applyOptions({
      layout: { background: { type: ColorType.Solid, color: colors.background }, textColor: colors.textColor },
      grid: { vertLines: { color: colors.gridLines }, horzLines: { color: colors.gridLines } },
    });
    candleSeriesRef.current.applyOptions({ upColor: colors.upColor, downColor: colors.downColor, wickUpColor: colors.upColor, wickDownColor: colors.downColor });
    
    mainPrimitiveRef.current?.updateColor(colors.textColor);
    subPrimitivesMap.current.forEach(p => p.updateColor(colors.textColor));

    if (dataRef.current.length > 0) {
      updateAllSeries(dataRef.current); 
      refreshWatermarkText(hoverData || dataRef.current[dataRef.current.length - 1]);
    }
  }, [theme]);

  const renderPct = (pct: number) => {
    const color = pct >= 0 ? themes[theme].upColor : themes[theme].downColor;
    return <span style={{ color, marginLeft: '4px', fontSize: '11px' }}>({pct >= 0 ? '+' : ''}{pct.toFixed(2)}%)</span>;
  };

  const tooltipWidth = 220;
  const isRightSide = mousePos.x > chartWidth - tooltipWidth - 30;
  const tooltipLeft = isRightSide ? mousePos.x - tooltipWidth - 15 : mousePos.x + 15;

  return (
    <div ref={containerRef} style={{ position: 'relative', width: '100%', height: '100%' }}>
      {loading && <div style={{ position: 'absolute', zIndex: 10, top: '50%', left: '50%', transform: 'translate(-50%, -50%)', color: '#2962ff' }}>加载中...</div>}
      {loadingHistory && <div style={{ position: 'absolute', zIndex: 10, top: '10px', left: '10px', background: 'rgba(41, 98, 255, 0.8)', color: '#fff', padding: '4px 8px', borderRadius: '4px', fontSize: '12px' }}>加载历史...</div>}

      {hoverData && (
        <div style={{
          position: 'absolute', top: mousePos.y + 15, left: tooltipLeft, zIndex: 20,
          width: `${tooltipWidth}px`,
          backgroundColor: themes[theme].headerBg, border: `1px solid ${themes[theme].headerBorder}`, borderRadius: '6px',
          padding: '8px 12px', boxShadow: '0 4px 12px rgba(0,0,0,0.3)', pointerEvents: 'none',
          fontSize: '12px', color: themes[theme].textColor, display: 'flex', flexDirection: 'column', gap: '6px'
        }}>
          <div style={{ fontWeight: 'bold', borderBottom: `1px solid ${themes[theme].headerBorder}`, paddingBottom: '4px', marginBottom: '2px', display: 'flex', justifyContent: 'space-between' }}>
            <span>{hoverData.trade_date}</span>
            <span style={{ color: hoverData.close >= hoverData.prevClose ? themes[theme].upColor : themes[theme].downColor }}>{formatNum(hoverData.close)}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 10px' }}>
            <span>开: {formatNum(hoverData.open)} {renderPct(((hoverData.open - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
            <span>高: {formatNum(hoverData.high)} {renderPct(((hoverData.high - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
            <span>低: {formatNum(hoverData.low)} {renderPct(((hoverData.low - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
            <span>收: {formatNum(hoverData.close)} {renderPct(((hoverData.close - hoverData.prevClose) / hoverData.prevClose) * 100)}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 10px', borderTop: `1px solid ${themes[theme].headerBorder}`, paddingTop: '4px' }}>
            <span>振幅: {formatNum(hoverData.amplitude)}%</span>
            <span>换手: {formatNum(hoverData.turnover_rate)}%</span>
            <span>量: {hoverData.vol ? (hoverData.vol / 100).toLocaleString() + '手' : '0'}</span>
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
        />
      )}
    </div>
  );
}