// src/components/KLineChart.tsx
// ==============================================================================
// K 线主图组件（重构 Step 2 完成态）
// —— Step 1：7 个绘制 Primitive / 类型 / 常量 / 工具已外移至 src/chart/**
// —— Step 2：图表实例生命周期 → chart/ChartProvider（callback-ref 创建/销毁）；
//    数据拉取/合并/翻页/loading → chart/data/useChartData。
//    本文件职责：指标 series 池与 Primitive 注册、五条计算链
//    （SMC / WYCK / PFT / FIB / LIQ）、图例组装、交互（齿轮/键盘/十字线）、tooltip
//  注意：实际渲染链 = KLineChart 内 SmcDrawPrimitive（useSmcChain  buildSmcDraw  updateData）；SMCOverlay.tsx 为休眠平行件，已删除（死文件清理）
//    死活将在 Step 5 裁决（smcBiasRef 仍喂 applyCandleData 的 K 线染色，故保留）
// ==============================================================================
import { useEffect, useRef, useState } from "react";
import { formatAmount } from "../analysis/wyckoffWave";
import { ColorType, HistogramSeries, LineSeries } from "lightweight-charts";
import type {
  IChartApi,
  ISeriesApi,
  LogicalRange,
  MouseEventParams,
  SeriesType,
} from "lightweight-charts";
import { themes } from "../themes";
import VolumeProfile from "./VolumeProfile";
import type {
  WyckoffResult,
} from "../analysis/wyckoffWave";
import type {
  ProfitunityResult,
} from "../analysis/profitunity";
import type { FtsResult } from "../analysis/fibTrailingStop";

// —— chart/ 新架构模块 ——
import { ChartProvider } from "../chart/ChartProvider";
import { useChartInstance } from "../chart/context";
import { useChartData } from "../chart/data/useChartData";
import { useProfitunity } from "../chart/indicators/profitunity";
import { useWyckoffChain } from "../chart/indicators/wyckoff";
import { useSmcChain } from "../chart/indicators/smc";
import type { KLineChartProps, SubIndicatorType, TitlePart } from "../chart/types";
import { hexToRgba, safeColor } from "../chart/utils/color";
import { parseMultiLines } from "../chart/utils/parse";
import { measurePaneTops } from "../chart/utils/paneTop";
import { VOL_MA_COLORS, VOL_MA_DEFAULT, SMA_COLORS, KAMA_COLORS, AVWAP_BULL, AVWAP_BEAR, AVWAP_NEUTRAL, AVWAP_BANDS_COLOR, WYCKOFF_DASH_SIZE_MAP, PFT_DASH_COLORS } from "../chart/theme/palette";
import { IndicatorTitlePrimitive } from "../chart/legend/IndicatorTitlePrimitive";
import { WyckoffDashboardPrimitive } from "../chart/ui/dashboardPrimitive";
import { SmcDrawPrimitive } from "../chart/overlays/smc/SmcDrawPrimitive";
import { WyckoffChartPrimitive } from "../chart/overlays/wyckoff/WyckoffChartPrimitive";
import { ProfitunityChartPrimitive } from "../chart/overlays/profitunity/ProfitunityChartPrimitive";
import { FibStopChartPrimitive } from "../chart/overlays/fibstop/FibStopChartPrimitive";
import { LiquidityChartPrimitive } from "../chart/overlays/liquidity/LiquidityChartPrimitive";
import { usePropSyncRefs } from "../chart/usePropSyncRefs";
import { useLiquidity } from "../chart/useLiquidity";
import { useFib } from "../chart/useFib";

function KLineChartInner({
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
}: KLineChartProps) {
  // —— Step 2：图表实例来自 ChartProvider（本组件不再创建/销毁实例）——
  const instance = useChartInstance();
  const chart = instance ? instance.chart : null;
  const candleSeries = instance ? instance.candleSeries : null;
  const containerEl = instance ? instance.containerEl : null;
  const chartWidth = instance ? instance.width : 1000;

  // chartRef/candleSeriesRef 保留原名，改为 context 实例的渲染期镜像——
  // 键盘/VPVR 等事件闭包读取最新实例，相关 effect 正文零改动
  //（渲染期写 ref：本文件在 legacy 豁免名单；Step 5 迁入 chart/ 时改 effect 镜像）
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  chartRef.current = chart;
  candleSeriesRef.current = candleSeries;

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
  const subSeriesMap = useRef<
    Map<SubIndicatorType, ISeriesApi<SeriesType>[]>
  >(new Map());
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

  const [hoverData, setHoverData] = useState<any>(null);
  const [mousePos, setMousePos] = useState({ x: 0, y: 0 });

  const loadDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    themeRef,
    overlaysRef,
    stockNameRef,
    paramsRef,
    onSwitchSymbolRef,
    onOpenParamsRef,
  } = usePropSyncRefs({
    symbol,
    theme,
    overlays,
    subIndicators,
    anchorDate,
    stockName,
    indicatorParams,
    onSwitchSymbol,
    onOpenParams,
    adjustType,
  });

  // —— Step 2：数据层（拉取/合并/翻页/loading 已移入 chart/data/useChartData）——
  // pushRef 蹦床：hook 发布合并数据后同步回调最新的 updateAllSeries（保持原时序）
  const pushRef = useRef<() => void>(() => {});
  const {
    dataRef,
    dataVersion,
    loading,
    loadingHistory,
    hasMoreRef,
    isFetchingRef,
    loadHistory,
  } = useChartData({
    symbol,
    anchorDate,
    adjustType,
    indicatorParams,
    onDataMerged: () => pushRef.current(),
  });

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
        parts.push({ text: `AVWAP: ${formatNum(a)}`, color: col, target: "avwap" });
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
        parts.push({ text: "PFT", color: colors.textColor, target: "profitunity" });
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
        parts.push({ text: "LIQ", color: colors.textColor, target: "liquidity" });
        if (lr?.hasData && lqdProbeDoneRef.current) {
          // ★ 与主图门控保持一致
          parts.push({ text: ` POC ${formatNum(lr.pocPrice)}`, color: "#ff9800" });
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
          return Number.isFinite(n) ? (n / 100 / 10000).toFixed(2) + "万手" : "-";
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
          { text: `DIF: ${formatNum(currentHover?.macd_dif)}`, color: "orange" },
          { text: `DEA: ${formatNum(currentHover?.macd_dea)}`, color: "yellow" },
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
    const safeNum = (v: any) => (Number.isFinite(v) && v !== null ? Number(v) : null);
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
    const safeNum = (v: any) => (Number.isFinite(v) && v !== null ? Number(v) : null);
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
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma1) })),
        ),
      );
      s[2]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma2) })),
        ),
      );
      s[3]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.vol_ma3) })),
        ),
      );
    } else if (id === "macd") {
      s[0].setData(
        data.map((i) => ({
          time: fd(i.trade_date),
          value: safeNum(i.macd_hist) || 0,
          color: (safeNum(i.macd_hist) || 0) >= 0 ? colors.upColor : colors.downColor,
        })),
      );
      s[1]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.macd_dif) })),
        ),
      );
      s[2]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.macd_dea) })),
        ),
      );
    } else if (id === "kdj") {
      s[0]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_k) })),
        ),
      );
      s[1]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_d) })),
        ),
      );
      s[2]?.setData(
        clean(
          data.map((i) => ({ time: fd(i.trade_date), value: safeNum(i.kdj_j) })),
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
          color: (safeNum(i.delta) || 0) >= 0 ? colors.upColor : colors.downColor,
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

  // 数据发布后的渲染推送（合并/去重/版本发布已移入 chart/data/useChartData；
  // 由 pushRef 蹦床在发布时同步调用，执行顺序与原 updateAllSeries 一致）
  const updateAllSeries = () => {
    if (!chartRef.current || !candleSeriesRef.current) return;
    const data = dataRef.current;
    const fd = (d: any) => String(d).substring(0, 10);
    const safeNum = (v: any) => (Number.isFinite(v) && v !== null ? Number(v) : null);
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
        .map((i) => {
        const a = safeNum(i.avwap) as number;
        return {
            time: fd(i.trade_date),
            value: a,
            color: i.close > a ? AVWAP_BULL : i.close < a ? AVWAP_BEAR : AVWAP_NEUTRAL,
        };
        }),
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
  useEffect(() => {
    pushRef.current = updateAllSeries;
  });

  // 1. 实例就绪后注册：系列池 / Primitive / 交互监听
  //    （实例创建销毁、初始主题、主窗格高度、ResizeObserver 已移入 ChartProvider）
  useEffect(() => {
    if (!chart || !candleSeries || !containerEl) return;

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
    const mainPrim = new IndicatorTitlePrimitive();
    mainPrim.updateColor(currentColors.textColor);
    mainPrim.updateBgColor(hexToRgba(currentColors.headerBg, 0.85));
    (candleSeries as any).attachPrimitive(mainPrim);
    mainPrimitiveRef.current = mainPrim;

    const smcPrim = new SmcDrawPrimitive();
    (candleSeries as any).attachPrimitive(smcPrim);
    smcPrimitiveRef.current = smcPrim;

    const wyckoffPrim = new WyckoffChartPrimitive();
    (candleSeries as any).attachPrimitive(wyckoffPrim);
    wyckoffChartPrimRef.current = wyckoffPrim;

    const pftPrim = new ProfitunityChartPrimitive();
    (candleSeries as any).attachPrimitive(pftPrim);
    pftChartPrimRef.current = pftPrim;

    const pftDash = new WyckoffDashboardPrimitive();
    (candleSeries as any).attachPrimitive(pftDash);
    pftDashPrimRef.current = pftDash;

    const fibPrim = new FibStopChartPrimitive();
    (fibStopSeriesRef.current as any).attachPrimitive(fibPrim);
    fibPrimRef.current = fibPrim;

    // 流动性结构与订单流：绘制 Primitive + 信息面板（挂主窗格K线系列）
    const lqdPrim = new LiquidityChartPrimitive();
    (candleSeries as any).attachPrimitive(lqdPrim);
    lqdPrimRef.current = lqdPrim;
    const lqdDash = new WyckoffDashboardPrimitive();
    (candleSeries as any).attachPrimitive(lqdDash);
    lqdDashPrimRef.current = lqdDash;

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
          : (subPrimitivesMap.current.get(
              activeSubIndicatorsRef.current[paneIdx - 1],
            )?.getGearZones() ?? []);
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
          loadDebounceRef.current = setTimeout(() => {
            void loadHistory();
          }, 200);
        }
      });

    return () => {
      containerEl.removeEventListener("mousedown", onContainerMouseDown);
      containerEl.removeEventListener("click", onContainerClick);
      containerEl.removeEventListener("mousemove", onContainerMouseMove);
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
  }, [chart, candleSeries, containerEl, loadHistory]);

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

  // 3. 监听 VPVR（初始宽度由 ChartProvider 创建期快照覆盖，此处只管后续切换）
  useEffect(() => {
    adjustRightScale(isVpvrVisible);
  }, [isVpvrVisible]);

  // 4. 动态增删副图（不重载数据、不重置视图；含空窗格自愈检测）
  useEffect(() => {
    if (!chartRef.current) return;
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
  }, [subIndicators, chart]);

  // 5/6. 初始加载与参数静默刷新 → 已移入 chart/data/useChartData（本步）

  // ============ SMC 计算链 ============
  const { result: smcResult, draw: smcDraw } = useSmcChain({
    rows: dataRef.current,
    indicatorParams,
    enabled: overlays.smc,
  });
  useEffect(() => {
    if (!chart) return;
    smcPrimitiveRef.current?.updateData(smcDraw);
  }, [smcDraw, chart]);
  useEffect(() => {
    smcBiasRef.current =
      overlays.smc &&
      String(indicatorParams["smc_color_candles"] ?? "off") === "on"
        ? smcResult.candleBias
        : null;
    applyCandleData();
  }, [smcResult, overlays.smc, indicatorParams, chart, dataVersion, theme]);

  // ============ Wyckoff 计算链 ============
const {
  result: wyckoffResult,
  draw: wyckoffDraw,
  dashRows: wyckoffDashRows,
  dashColors: wyckoffDashColors,
  dashPos: wyckoffDashPos,
  dashFontPx: wyckoffDashFontPx,
} = useWyckoffChain({
  rows: dataRef.current,
  indicatorParams,
  active: subIndicators.includes("wyckoff"),
  theme,
});
wyckoffResultRef.current = wyckoffResult;
  useEffect(() => {
    if (!chart) return;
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
      ?.update(wyckoffDashRows, wyckoffDashColors, wyckoffDashPos, wyckoffDashFontPx);
  }, [
    wyckoffDraw,
    wyckoffResult,
    wyckoffDashRows,
    wyckoffDashColors,
    wyckoffDashPos,
    wyckoffDashFontPx,
    subIndicators,
    indicatorParams,
    chart,
    dataVersion,
  ]);

  // ============ Profitunity 计算链 ============
const {
  result: pftResult,
  draw: pftDraw,
  dashRows: pftDashRows,
  dashPos: pftDashPos,
  dashFontPx: pftDashFontPx,
} = useProfitunity({
  rows: dataRef.current,
  indicatorParams,
  active: overlays.profitunity,
});
pftResultRef.current = pftResult;
    WYCKOFF_DASH_SIZE_MAP[String(indicatorParams["profitunity_dash_size"] ?? "小")] ?? 10;
  useEffect(() => {
    if (!chart) return;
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
    chart,
    dataVersion,
  ]);

  // ============ 斐波那契移动止损 计算链 ============
  const { fibResult, fibDraw } = useFib(fibResultRef, dataRef, dataVersion, indicatorParams, overlays);
  useEffect(() => {
    if (!chart) return;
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
  }, [overlays.fibstop, fibResult, fibDraw, indicatorParams, chart, dataVersion]);

  const {
    lqdPrimRef,
    lqdDashPrimRef,
    lqdResultRef,
    lqdProbeDoneRef,
    lqdProbeDone,
  } = useLiquidity({
    symbol,
    overlays,
    indicatorParams,
    loading,
    dataVersion,
    dataRef,
    chart,
    theme,
  });
  useEffect(() => {
    if (!chart || dataRef.current.length === 0) return;
    refreshWatermarkText(
      hoverData || dataRef.current[dataRef.current.length - 1],
    );
  }, [lqdProbeDone, chart]);
  // 逐笔数据探测：换股/翻页/数据变化时按需探测；同窗口不重复；结果合并不清空

  // 主图开关 effect（★ deps 含 chart：实例到达后重放一次，覆盖默认开启的 SMA 等）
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
    if (dataRef.current.length > 0) {
      refreshWatermarkText(
        hoverData || dataRef.current[dataRef.current.length - 1],
      );
    }
  }, [overlays, chart]);

  // AVWAP 标准差带显隐（deps 含 chart，同上）
  useEffect(() => {
    const bandsOn =
      overlays.avwap &&
      String(indicatorParams["avwap_bands"] ?? "off") === "on";
    avwapUpperRef.current?.applyOptions({ visible: bandsOn });
    avwapLowerRef.current?.applyOptions({ visible: bandsOn });
  }, [overlays.avwap, indicatorParams, chart]);

  // 主题切换（deps 含 chart：实例到达后应用一次初始主题，与原 effect1 内联应用等价）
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
  }, [theme, chart]);

  const renderPct = (pct: number) => {
    const color = pct >= 0 ? themes[theme].upColor : themes[theme].downColor;
    return (
      <span style={{ color }}>
        {" "}
        {pct >= 0 ? "+" : ""}
        {pct.toFixed(2)}%{" "}
      </span>
    );
  };

  const tooltipWidth = 220;
  const isRightSide = mousePos.x > chartWidth - tooltipWidth - 30;
  const tooltipLeft = isRightSide
    ? mousePos.x - tooltipWidth - 15
    : mousePos.x + 15;

  const colors = themes[theme];

  // 遮罩 / tooltip / VPVR：绝对定位于 ChartProvider 的相对容器内（zIndex 显式，压画布之上）
  return (
    <>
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
              {" "}
              {formatNum(hoverData.close)}{" "}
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
              {" "}
              开: {formatNum(hoverData.open)}{" "}
              {renderPct(
                ((hoverData.open - hoverData.prevClose) / hoverData.prevClose) * 100,
              )}{" "}
            </span>
            <span>
              {" "}
              高: {formatNum(hoverData.high)}{" "}
              {renderPct(
                ((hoverData.high - hoverData.prevClose) / hoverData.prevClose) * 100,
              )}{" "}
            </span>
            <span>
              {" "}
              低: {formatNum(hoverData.low)}{" "}
              {renderPct(
                ((hoverData.low - hoverData.prevClose) / hoverData.prevClose) * 100,
              )}{" "}
            </span>
            <span>
              {" "}
              收: {formatNum(hoverData.close)}{" "}
              {renderPct(
                ((hoverData.close - hoverData.prevClose) / hoverData.prevClose) * 100,
              )}{" "}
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
            {" "}
            量:{" "}
            {hoverData.vol
              ? (hoverData.vol / 100).toLocaleString() + "手"
              : "0"}{" "}
          </div>
        </div>
      )}
      {isVpvrVisible && (
        <VolumeProfile
          chart={chart}
          series={candleSeries}
          symbol={symbol}
          data={dataRef.current}
          theme={theme}
          adjustType={adjustType}
        />
      )}
    </>
  );
}

// 对外默认导出：App.tsx 零改动。Provider 持有实例生命周期，Inner 消费 Context。
export default function KLineChart(props: KLineChartProps) {
  return (
    <ChartProvider theme={props.theme} isVpvrVisible={props.isVpvrVisible}>
      <KLineChartInner {...props} />
    </ChartProvider>
  );
}

