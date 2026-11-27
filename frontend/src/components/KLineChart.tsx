// src/components/KLineChart.tsx
import { useEffect, useRef, useState } from "react";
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
} from "lightweight-charts";
import { themes } from "../themes";
import type { ThemeType } from "../themes";
import VolumeProfile from "./VolumeProfile";

interface Props {
  symbol: string;
  theme: ThemeType;
  subIndicator: "volume" | "macd" | "kdj" | "cvd" | "squeeze";
  overlays: {
    sma20: boolean;
    sma60: boolean;
    kama10: boolean;
    boll: boolean;
    avwap: boolean;
  };
  anchorDate?: string;
}

export default function KLineChart({
  symbol,
  theme,
  subIndicator,
  overlays,
  anchorDate,
}: Props) {
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  // 主图 Series
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const sma20SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const sma60SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const kama10SeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const bollUpperRef = useRef<ISeriesApi<"Line"> | null>(null);
  const bollLowerRef = useRef<ISeriesApi<"Line"> | null>(null);
  const avwapSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);

  // 副图 Series
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const macdHistSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const macdDifSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const macdDeaSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const kdjKSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const kdjDSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const kdjJSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);

  // 【CVD 改造】：分为柱状图(每天Delta) 和 折线图(累积CVD)
  const cvdHistRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const cvdLineRef = useRef<ISeriesApi<"Line"> | null>(null);

  const squeezeMomentumRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const squeezeOnRef = useRef<ISeriesApi<"Line"> | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [hoverData, setHoverData] = useState<any>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });
  const [chartWidth, setChartWidth] = useState(1000);
  const [mainPaneHeight, setMainPaneHeight] = useState(400);

  const dataRef = useRef<any[]>([]);
  const hasMoreRef = useRef(true);
  const firstDateRef = useRef<string | null>(null);
  const isFetchingRef = useRef(false);
  const loadDebounceRef = useRef<any>(null);

  const symbolRef = useRef(symbol);
  const themeRef = useRef(theme);
  const overlaysRef = useRef(overlays);
  const subIndicatorRef = useRef(subIndicator);
  const anchorDateRef = useRef(anchorDate);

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
    subIndicatorRef.current = subIndicator;
  }, [subIndicator]);
  useEffect(() => {
    anchorDateRef.current = anchorDate;
  }, [anchorDate]);

  const loadHistoryRef = useRef<() => void>(() => {});

  // 1. 初始化图表
  useEffect(() => {
    if (!chartContainerRef.current) return;
    const chart = createChart(chartContainerRef.current, {
      autoSize: true,
      crosshair: { mode: 0 },
      timeScale: { timeVisible: true, secondsVisible: false },
      layout: { fontSize: 12 },
      // 为 VPVR 预留右侧空间
      rightPriceScale: { minimumWidth: 200 },
    });

    const resizeObserver = new ResizeObserver((entries) => {
      if (entries[0]) {
        setChartWidth(entries[0].contentRect.width);
        if (chart.panes().length > 0) {
          setMainPaneHeight(chart.panes()[0].getHeight());
        }
      }
    });
    resizeObserver.observe(chartContainerRef.current);

    // 主图
    candleSeriesRef.current = chart.addSeries(CandlestickSeries, {
      borderVisible: false,
      lastValueVisible: true,
    });
    sma20SeriesRef.current = chart.addSeries(LineSeries, {
      color: "orange",
      lineWidth: 1,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    sma60SeriesRef.current = chart.addSeries(LineSeries, {
      color: "cyan",
      lineWidth: 1,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
    });
    kama10SeriesRef.current = chart.addSeries(LineSeries, {
      color: "#ff9800",
      lineWidth: 1,
      crosshairMarkerVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
    });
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

    // 副图 - 成交量
    volumeSeriesRef.current = chart.addSeries(
      HistogramSeries,
      {
        priceFormat: {
          type: "custom",
          formatter: (price) => (price / 100).toFixed(0),
        },
        priceScaleId: "vol_scale",
        lastValueVisible: true,
        priceLineVisible: false,
      },
      1,
    );

    // 副图 - MACD
    macdHistSeriesRef.current = chart.addSeries(
      HistogramSeries,
      {
        priceScaleId: "macd_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );
    macdDifSeriesRef.current = chart.addSeries(
      LineSeries,
      {
        color: "orange",
        lineWidth: 1,
        priceScaleId: "macd_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );
    macdDeaSeriesRef.current = chart.addSeries(
      LineSeries,
      {
        color: "yellow",
        lineWidth: 1,
        priceScaleId: "macd_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );

    // 副图 - KDJ
    kdjKSeriesRef.current = chart.addSeries(
      LineSeries,
      {
        color: "white",
        lineWidth: 1,
        priceScaleId: "kdj_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );
    kdjDSeriesRef.current = chart.addSeries(
      LineSeries,
      {
        color: "yellow",
        lineWidth: 1,
        priceScaleId: "kdj_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );
    kdjJSeriesRef.current = chart.addSeries(
      LineSeries,
      {
        color: "magenta",
        lineWidth: 1,
        priceScaleId: "kdj_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );

    // 副图 - CVD (改造为：柱状图展示 Delta + 折线图展示累积值)
    cvdHistRef.current = chart.addSeries(
      HistogramSeries,
      {
        priceScaleId: "cvd_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );
    cvdLineRef.current = chart.addSeries(
      LineSeries,
      {
        color: "#2962ff",
        lineWidth: 2,
        priceScaleId: "cvd_scale",
        lastValueVisible: true,
        priceLineVisible: false,
      },
      1,
    );

    // 副图 - SQZ
    squeezeMomentumRef.current = chart.addSeries(
      HistogramSeries,
      {
        priceScaleId: "sqz_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );
    squeezeOnRef.current = chart.addSeries(
      LineSeries,
      {
        color: "yellow",
        lineWidth: 2,
        lineStyle: 1,
        priceScaleId: "sqz_scale",
        lastValueVisible: false,
        priceLineVisible: false,
      },
      1,
    );

    chart.panes()[0].setHeight(400);
    chart.panes()[1].setHeight(150);
    chartRef.current = chart;

    // 十字光标事件
    chart.subscribeCrosshairMove((param: MouseEventParams) => {
      if (!param.point || !param.time) {
        setHoverData(null);
        return;
      }

      setMousePos({ x: param.point.x, y: param.point.y });
      const dateStr = String(param.time).substring(0, 10);
      const idx = dataRef.current.findIndex(
        (d) => String(d.trade_date).substring(0, 10) === dateStr,
      );

      if (idx !== -1) {
        const d = dataRef.current[idx];
        const prevClose = idx > 0 ? dataRef.current[idx - 1].close : d.open;

        setHoverData({
          ...d,
          prevClose,
          amplitude: ((d.high - d.low) / prevClose) * 100,
        });
      }
    });

    // 懒加载监听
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
      chart.remove();
      resizeObserver.disconnect();
      if (loadDebounceRef.current) clearTimeout(loadDebounceRef.current);
    };
  }, []);

  // 2. 副图切换
  useEffect(() => {
    if (!volumeSeriesRef.current) return;

    const hideAll = () => {
      volumeSeriesRef.current?.applyOptions({ visible: false });
      macdHistSeriesRef.current?.applyOptions({ visible: false });
      macdDifSeriesRef.current?.applyOptions({ visible: false });
      macdDeaSeriesRef.current?.applyOptions({ visible: false });
      kdjKSeriesRef.current?.applyOptions({ visible: false });
      kdjDSeriesRef.current?.applyOptions({ visible: false });
      kdjJSeriesRef.current?.applyOptions({ visible: false });
      cvdHistRef.current?.applyOptions({ visible: false });
      cvdLineRef.current?.applyOptions({ visible: false });
      squeezeMomentumRef.current?.applyOptions({ visible: false });
      squeezeOnRef.current?.applyOptions({ visible: false });
    };
    hideAll();

    if (subIndicator === "volume") {
      volumeSeriesRef.current.applyOptions({
        visible: true,
        lastValueVisible: true,
      });
      volumeSeriesRef.current.priceScale().applyOptions({ autoScale: true });
    } else if (subIndicator === "macd") {
      macdHistSeriesRef.current!.applyOptions({
        visible: true,
        lastValueVisible: true,
      });
      macdDifSeriesRef.current!.applyOptions({ visible: true });
      macdDeaSeriesRef.current!.applyOptions({ visible: true });
      macdHistSeriesRef.current!.priceScale().applyOptions({ autoScale: true });
    } else if (subIndicator === "kdj") {
      kdjKSeriesRef.current!.applyOptions({
        visible: true,
        lastValueVisible: true,
      });
      kdjDSeriesRef.current!.applyOptions({ visible: true });
      kdjJSeriesRef.current!.applyOptions({ visible: true });
      kdjKSeriesRef.current!.priceScale().applyOptions({ autoScale: true });
    } else if (subIndicator === "cvd") {
      cvdHistRef.current!.applyOptions({ visible: true });
      cvdLineRef.current!.applyOptions({
        visible: true,
        lastValueVisible: true,
      });
      cvdLineRef.current!.priceScale().applyOptions({ autoScale: true });
    } else if (subIndicator === "squeeze") {
      squeezeMomentumRef.current!.applyOptions({
        visible: true,
        lastValueVisible: true,
      });
      squeezeOnRef.current!.applyOptions({ visible: true });
      squeezeMomentumRef
        .current!.priceScale()
        .applyOptions({ autoScale: true });
    }
  }, [subIndicator]);

  // 3. 主图开关
  useEffect(() => {
    sma20SeriesRef.current?.applyOptions({ visible: overlays.sma20 });
    sma60SeriesRef.current?.applyOptions({ visible: overlays.sma60 });
    kama10SeriesRef.current?.applyOptions({ visible: overlays.kama10 });
    bollUpperRef.current?.applyOptions({ visible: overlays.boll });
    bollLowerRef.current?.applyOptions({ visible: overlays.boll });
    avwapSeriesRef.current?.applyOptions({ visible: overlays.avwap });
  }, [overlays]);

  // 4. 渲染数据
  const updateAllSeries = (data: any[]) => {
    if (!candleSeriesRef.current) return;
    const colors = themes[themeRef.current];
    const fd = (d: any) => String(d).substring(0, 10);

    // 工具函数：安全提取数值
    const safeNum = (v: any) =>
      Number.isFinite(v) && v !== null ? Number(v) : null;

    // 过滤掉 null 的函数，用于画线
    const cleanSeries = (arr: any[]) =>
      arr.filter((item) => item.value !== null && item.value !== undefined);

    // 1. K线
    candleSeriesRef.current.setData(
      data.map((i) => ({
        time: fd(i.trade_date),
        open: safeNum(i.open) || 0,
        high: safeNum(i.high) || 0,
        low: safeNum(i.low) || 0,
        close: safeNum(i.close) || 0,
      })),
    );

    // 2. 主图指标 (过滤掉前期的 null)
    if (sma20SeriesRef.current) {
      sma20SeriesRef.current.setData(
        cleanSeries(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.sma_20),
          })),
        ),
      );
    }
    if (sma60SeriesRef.current) {
      sma60SeriesRef.current.setData(
        cleanSeries(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.sma_60),
          })),
        ),
      );
    }
    if (kama10SeriesRef.current) {
      kama10SeriesRef.current.setData(
        cleanSeries(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.kama_10),
          })),
        ),
      );
    }
    if (bollUpperRef.current && bollLowerRef.current) {
      bollUpperRef.current.setData(
        cleanSeries(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.boll_upper),
          })),
        ),
      );
      bollLowerRef.current.setData(
        cleanSeries(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.boll_lower),
          })),
        ),
      );
    }
    if (avwapSeriesRef.current) {
      avwapSeriesRef.current.setData(
        cleanSeries(
          data.map((i) => ({
            time: fd(i.trade_date),
            value: safeNum(i.avwap),
          })),
        ),
      );
    }

    // 3. 副图指标
    volumeSeriesRef.current!.setData(
      data.map((i) => ({
        time: fd(i.trade_date),
        value: safeNum(i.vol) || 0,
        color: i.close >= i.open ? colors.upColor : colors.downColor,
      })),
    );

    macdHistSeriesRef.current!.setData(
      data.map((i) => ({
        time: fd(i.trade_date),
        value: safeNum(i.macd_hist) || 0,
        color: (i.macd_hist || 0) >= 0 ? colors.upColor : colors.downColor,
      })),
    );
    macdDifSeriesRef.current!.setData(
      cleanSeries(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: safeNum(i.macd_dif),
        })),
      ),
    );
    macdDeaSeriesRef.current!.setData(
      cleanSeries(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: safeNum(i.macd_dea),
        })),
      ),
    );

    kdjKSeriesRef.current!.setData(
      cleanSeries(
        data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_k) })),
      ),
    );
    kdjDSeriesRef.current!.setData(
      cleanSeries(
        data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_d) })),
      ),
    );
    kdjJSeriesRef.current!.setData(
      cleanSeries(
        data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_j) })),
      ),
    );

    // 4. CVD
    cvdHistRef.current!.setData(
      data.map((i) => ({
        time: fd(i.trade_date),
        value: safeNum(i.delta) || 0,
        color: (i.delta || 0) >= 0 ? colors.upColor : colors.downColor,
      })),
    );
    cvdLineRef.current!.setData(
      cleanSeries(
        data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.cvd) })),
      ),
    );

    // 5. SQZ
    squeezeMomentumRef.current!.setData(
      data.map((i) => ({
        time: fd(i.trade_date),
        value: safeNum(i.squeeze_momentum) || 0,
        color: i.squeeze_on
          ? "#ffeb3b"
          : (i.squeeze_momentum || 0) >= 0
            ? colors.upColor
            : colors.downColor,
      })),
    );
    squeezeOnRef.current!.setData(
      cleanSeries(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: i.squeeze_on ? 0 : null,
        })),
      ),
    );
  };

  // 5. 懒加载
  const loadHistoryData = async () => {
    if (isFetchingRef.current || !hasMoreRef.current || !firstDateRef.current)
      return;
    isFetchingRef.current = true;
    setLoadingHistory(true);
    try {
      const url = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbolRef.current}&limit=300&before_date=${firstDateRef.current}${anchorDate ? `&anchor_date=${anchorDate}` : ""}`;
      const res = await fetch(url);
      const resData = await res.json();
      if (resData.code !== 200 || resData.data.length === 0) {
        hasMoreRef.current = false;
        return;
      }
      dataRef.current = [...resData.data, ...dataRef.current];
      firstDateRef.current = String(resData.data[0].trade_date).substring(
        0,
        10,
      );
      updateAllSeries(dataRef.current);
    } finally {
      isFetchingRef.current = false;
      setLoadingHistory(false);
    }
  };
  loadHistoryRef.current = loadHistoryData;

  // 6. 初始加载
  useEffect(() => {
    setLoading(true);
    dataRef.current = [];
    firstDateRef.current = null;
    hasMoreRef.current = true;
    isFetchingRef.current = false;

    const url = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbol}&limit=300${anchorDate ? `&anchor_date=${anchorDate}` : ""}`;
    fetch(url)
      .then((res) => res.json())
      .then((res) => {
        if (res.code !== 200) throw new Error(res.msg);
        dataRef.current = res.data;
        if (res.data.length > 0) {
          firstDateRef.current = String(res.data[0].trade_date).substring(
            0,
            10,
          );
        }
        updateAllSeries(dataRef.current);
        chartRef.current?.timeScale().fitContent();
        setLoading(false);
      })
      .catch((err) => {
        console.error(err);
        setLoading(false);
      });
  }, [symbol, anchorDate]);

  // 7. 键盘快捷键
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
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
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // 8. 主题切换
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
    if (dataRef.current.length > 0) updateAllSeries(dataRef.current);
  }, [theme]);

  const formatNum = (num: number | undefined | null) =>
    num === undefined || num === null || isNaN(num) ? "-" : num.toFixed(2);
  const renderPct = (pct: number) => {
    const color = pct >= 0 ? themes[theme].upColor : themes[theme].downColor;
    return (
      <span style={{ color, marginLeft: "4px", fontSize: "11px" }}>
        ({pct >= 0 ? "+" : ""}
        {pct.toFixed(2)}%)
      </span>
    );
  };

  const tooltipWidth = 220;
  const isRightSide = mousePos.x > chartWidth - tooltipWidth - 30;
  const tooltipLeft = isRightSide
    ? mousePos.x - tooltipWidth - 15
    : mousePos.x + 15;

  return (
    <div
      ref={containerRef}
      style={{ position: "relative", width: "100%", height: "100%" }}
    >
      {loading && (
        <div
          style={{
            position: "absolute",
            zIndex: 10,
            top: "50%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            color: "#2962ff",
          }}
        >
          加载中...
        </div>
      )}
      {loadingHistory && (
        <div
          style={{
            position: "absolute",
            zIndex: 10,
            top: "10px",
            left: "10px",
            background: "rgba(41, 98, 255, 0.8)",
            color: "#fff",
            padding: "4px 8px",
            borderRadius: "4px",
            fontSize: "12px",
          }}
        >
          加载历史...
        </div>
      )}

      {/* 主图左上角水印 */}
      <div
        style={{
          position: "absolute",
          top: "10px",
          left: "10px",
          zIndex: 10,
          pointerEvents: "none",
          fontSize: "12px",
          display: "flex",
          gap: "12px",
        }}
      >
        {overlays.sma20 && (
          <span style={{ color: "orange" }}>
            SMA20: {formatNum(hoverData?.sma_20)}
          </span>
        )}
        {overlays.sma60 && (
          <span style={{ color: "cyan" }}>
            SMA60: {formatNum(hoverData?.sma_60)}
          </span>
        )}
        {overlays.kama10 && (
          <span style={{ color: "#ff9800" }}>
            KAMA10: {formatNum(hoverData?.kama_10)}
          </span>
        )}
        {overlays.boll && (
          <>
            <span style={{ color: "gray" }}>
              BOLL UP: {formatNum(hoverData?.boll_upper)}
            </span>
            <span style={{ color: "gray" }}>
              BOLL DN: {formatNum(hoverData?.boll_lower)}
            </span>
          </>
        )}
        {overlays.avwap && (
          <span style={{ color: "magenta" }}>
            AVWAP: {formatNum(hoverData?.avwap)}
          </span>
        )}
      </div>

      {/* 副图左上角水印 */}
      <div
        style={{
          position: "absolute",
          top: `${mainPaneHeight + 10}px`,
          left: "10px",
          zIndex: 10,
          pointerEvents: "none",
          fontSize: "12px",
          display: "flex",
          gap: "12px",
        }}
      >
        {subIndicator === "volume" && (
          <span style={{ color: themes[theme].textColor }}>
            VOL:{" "}
            {hoverData?.vol ? (hoverData.vol / 100).toFixed(0) + "手" : "-"}
          </span>
        )}
        {subIndicator === "macd" && (
          <>
            <span
              style={{
                color:
                  (hoverData?.macd_hist || 0) >= 0
                    ? themes[theme].upColor
                    : themes[theme].downColor,
              }}
            >
              MACD: {formatNum(hoverData?.macd_hist)}
            </span>
            <span style={{ color: "orange" }}>
              DIF: {formatNum(hoverData?.macd_dif)}
            </span>
            <span style={{ color: "yellow" }}>
              DEA: {formatNum(hoverData?.macd_dea)}
            </span>
          </>
        )}
        {subIndicator === "kdj" && (
          <>
            <span style={{ color: "white" }}>
              K: {formatNum(hoverData?.kdj_k)}
            </span>
            <span style={{ color: "yellow" }}>
              D: {formatNum(hoverData?.kdj_d)}
            </span>
            <span style={{ color: "magenta" }}>
              J: {formatNum(hoverData?.kdj_j)}
            </span>
          </>
        )}
        {subIndicator === "cvd" && (
          <>
            <span style={{ color: "#2962ff" }}>
              CVD: {hoverData?.cvd?.toLocaleString() || "-"}
            </span>
            <span
              style={{
                color:
                  (hoverData?.delta || 0) >= 0
                    ? themes[theme].upColor
                    : themes[theme].downColor,
              }}
            >
              Delta: {hoverData?.delta?.toLocaleString() || "-"}
            </span>
          </>
        )}
        {subIndicator === "squeeze" && (
          <>
            <span style={{ color: "yellow" }}>
              SQZ:{" "}
              {Number(
                hoverData?.squeeze_momentum || hoverData?.squeeze || 0,
              ).toFixed(4)}
            </span>
            {hoverData?.squeeze_on && (
              <span style={{ color: "yellow" }}>【挤压中】</span>
            )}
          </>
        )}
      </div>

      {/* 鼠标跟随 Tooltip */}
      {hoverData && (
        <div
          style={{
            position: "absolute",
            top: mousePos.y + 15,
            left: tooltipLeft,
            zIndex: 20,
            width: `${tooltipWidth}px`,
            backgroundColor: themes[theme].headerBg,
            border: `1px solid ${themes[theme].headerBorder}`,
            borderRadius: "6px",
            padding: "8px 12px",
            boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
            pointerEvents: "none",
            fontSize: "12px",
            color: themes[theme].textColor,
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          }}
        >
          <div
            style={{
              fontWeight: "bold",
              borderBottom: `1px solid ${themes[theme].headerBorder}`,
              paddingBottom: "4px",
              marginBottom: "2px",
              display: "flex",
              justifyContent: "space-between",
            }}
          >
            <span>{hoverData.trade_date}</span>
            <span
              style={{
                color:
                  hoverData.close >= hoverData.prevClose
                    ? themes[theme].upColor
                    : themes[theme].downColor,
              }}
            >
              {formatNum(hoverData.close)}
            </span>
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: "4px 10px",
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
              gap: "4px 10px",
              borderTop: `1px solid ${themes[theme].headerBorder}`,
              paddingTop: "4px",
            }}
          >
            <span>振幅: {formatNum(hoverData.amplitude)}%</span>
            <span>换手: {formatNum(hoverData.turnover_rate)}%</span>
            <span>
              量:{" "}
              {hoverData.vol
                ? (hoverData.vol / 100).toLocaleString() + "手"
                : "0"}
            </span>
          </div>
        </div>
      )}

      <div ref={chartContainerRef} style={{ width: "100%", height: "100%" }} />

      {/* VPVR 挂载点 */}
      <VolumeProfile
        chart={chartRef.current}
        series={candleSeriesRef.current}
        symbol={symbol}
        data={dataRef.current}
        theme={theme}
      />
    </div>
  );
}
