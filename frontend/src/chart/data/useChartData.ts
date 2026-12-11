// ==============================================================================
// chart/data/useChartData.ts —— 数据层（重构 Step 2）
// —— 架构：取数管线为模块级异步函数 fetchChartData，全部可变依赖
//    （refs + setState setters）以参数注入。这既是 react-hooks/set-state-in-effect
//    的追踪边界（该规则沿组件作用域函数追踪 setState 调用链，模块级函数是终点；
//    setter 以参数传递属于规则允许的「回调外部系统」形态——结算发生在 await 之后，
//    本就不是同步级联渲染），也让管线可独立单测
// —— loading 为派生值（loadedSig !== requestSig）：签名在请求【发起时】捕获，
//    换股竞态下旧请求晚到不会误撤新股票的遮罩
// —— 发布时序与原实现逐行等价：合并 → setDataVersion → 同步回调组件推 series →
//    autoScale（仅非追加）→ 结算 loading（仅非追加）
// —— fetchAllData 为空 deps useCallback（引用恒定）：exhaustive-deps 要求显式列入
//    依赖数组；因其稳定，列入不改变任何 effect 的实际重跑条件
// ==============================================================================
import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { IChartApi } from "lightweight-charts";
import { useChartInstance } from "../context";
import { parseMultiLines } from "../utils/parse";
import type { ChartDataRow, IndicatorRow } from "../types";

export type UseChartDataArgs = {
  symbol: string;
  anchorDate?: string;
  adjustType: "qfq" | "hfq" | "none";
  indicatorParams: Record<string, string>;
  /** 合并发布后的同步回调（组件侧把数据推入各 series，保持原时序） */
  onDataMerged: () => void;
};

export type ChartDataApi = {
  dataRef: RefObject<ChartDataRow[]>;
  dataVersion: number;
  loading: boolean;
  loadingHistory: boolean;
  hasMoreRef: RefObject<boolean>;
  isFetchingRef: RefObject<boolean>;
  loadHistory: () => Promise<void>;
};

// 纯函数：K线行 + 指标行 合并/排序/去重（原 updateAllSeries 头部逐行等价）
function mergeAndDedupe(
  kline: ChartDataRow[],
  indicators: IndicatorRow[],
): ChartDataRow[] {
  const indMap = new Map<string, IndicatorRow>();
  indicators.forEach((row) => indMap.set(row.trade_date, row));
  const merged = kline.map(
    (k): ChartDataRow => ({ ...k, ...(indMap.get(k.trade_date) ?? {}) }),
  );
  return [...merged]
    .sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
    .filter(
      (item, index, self) =>
        index === 0 ||
        String(item.trade_date) !== String(self[index - 1].trade_date),
    );
}

// 模块级取数管线：无组件作用域闭包，全部依赖经 ctx 注入
type FetchContext = {
  argsRef: RefObject<UseChartDataArgs>;
  klineDataRef: RefObject<ChartDataRow[]>;
  indicatorDataRef: RefObject<IndicatorRow[]>;
  dataRef: RefObject<ChartDataRow[]>;
  firstDateRef: RefObject<string | null>;
  chartRef: RefObject<IChartApi | null>;
  setDataVersion: Dispatch<SetStateAction<number>>;
  setLoadedSig: Dispatch<SetStateAction<string | null>>;
};

async function fetchChartData(
  ctx: FetchContext,
  beforeDate: string | null,
  isAppend: boolean,
): Promise<void> {
  const { symbol, anchorDate, adjustType, indicatorParams } =
    ctx.argsRef.current;
  // ★ 请求【发起时】捕获签名：结算 loading 时用（换股竞态下旧请求不会误撤新遮罩）
  const startedSig = `${symbol}|${anchorDate ?? ""}|${adjustType}`;
  try {
    const klineUrl = `${import.meta.env.VITE_API_URL}/kline?symbol=${symbol}&limit=${beforeDate ? 300 : 600}${beforeDate ? `&before_date=${beforeDate}` : ""}&adjust_type=${adjustType}`;
    const indicators: Record<string, string> = {
      ...indicatorParams,
    };
    indicators.sma = parseMultiLines(indicatorParams, "sma", [20, 60]).join(
      ",",
    );
    indicators.kama = parseMultiLines(indicatorParams, "kama", [10]).join(
      ",",
    );
    const payload = {
      symbol: symbol,
      limit: beforeDate ? 300 : 600, // 初始窗口加深：SMC 结构需更深摆动历史（600000 实测 300 根0 结构、600 根23）
      before_date: beforeDate,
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
        ctx.klineDataRef.current = [
          ...klineRes.data,
          ...ctx.klineDataRef.current,
        ];
        ctx.indicatorDataRef.current = [
          ...indRes.data,
          ...ctx.indicatorDataRef.current,
        ];
      } else {
        ctx.klineDataRef.current = klineRes.data || [];
        ctx.indicatorDataRef.current = indRes.data || [];
      }
      if (ctx.klineDataRef.current.length > 0) {
        ctx.firstDateRef.current = String(
          ctx.klineDataRef.current[0].trade_date,
        ).substring(0, 10);
      }
      // 合并发布（原 mergeAndPublish，时序不变：合并 → 版本号 → 通知组件推 series）
      ctx.dataRef.current = mergeAndDedupe(
        ctx.klineDataRef.current,
        ctx.indicatorDataRef.current,
      );
      ctx.setDataVersion((v) => v + 1);
      ctx.argsRef.current.onDataMerged();
      const ch = ctx.chartRef.current;
      if (!isAppend && ch) {
        ch.priceScale("right").applyOptions({ autoScale: true });
      }
    } else {
      console.error("后端返回数据异常", { klineRes, indRes });
    }
  } catch (err) {
    console.error("数据拉取失败:", err);
  }
  // ★ 非追加加载（首载/换股/参数刷新）完成后结算 loading；追加（翻页）不结算。
  //   失败同样结算（遮罩不会卡死）。本调用位于 await 之后——非同步级联渲染
  if (!isAppend) ctx.setLoadedSig(startedSig);
}

export function useChartData(args: UseChartDataArgs): ChartDataApi {
  const instance = useChartInstance();
  const chart = instance ? instance.chart : null;

  const klineDataRef = useRef<ChartDataRow[]>([]);
  const indicatorDataRef = useRef<IndicatorRow[]>([]);
  const dataRef = useRef<ChartDataRow[]>([]);
  const hasMoreRef = useRef(true);
  const firstDateRef = useRef<string | null>(null);
  const isFetchingRef = useRef(false);

  const [dataVersion, setDataVersion] = useState(0);
  const [loadingHistory, setLoadingHistory] = useState(false);
  // ★ loading 派生（见文件头注释）
  const [loadedSig, setLoadedSig] = useState<string | null>(null);
  const requestSig = `${args.symbol}|${args.anchorDate ?? ""}|${args.adjustType}`;
  const loading = loadedSig !== requestSig;

  // —— 最新参数 / 实例镜像（写 ref 一律在 effect 内，满足 react-hooks/refs）——
  const argsRef = useRef(args);
  useEffect(() => {
    argsRef.current = args;
  });
  const chartRef = useRef<IChartApi | null>(chart);
  useEffect(() => {
    chartRef.current = chart;
  });

  // 稳定标识（空 deps：体内只引用 refs / setState setters / 模块级函数，均为稳定值）
  const fetchAllData = useCallback(
    (beforeDate: string | null, isAppend: boolean) =>
      fetchChartData(
        {
          argsRef,
          klineDataRef,
          indicatorDataRef,
          dataRef,
          firstDateRef,
          chartRef,
          setDataVersion,
          setLoadedSig,
        },
        beforeDate,
        isAppend,
      ),
    [],
  );

  // 5. 初始加载与换股/复权重载（chart 就绪即触发；
  //    fetchAllData 引用恒定，列入 deps 不改变实际重跑条件——exhaustive-deps 要求列出）
  useEffect(() => {
    if (!chart) return;
    klineDataRef.current = [];
    indicatorDataRef.current = [];
    dataRef.current = [];
    firstDateRef.current = null;
    hasMoreRef.current = true;
    isFetchingRef.current = false;
    chart.timeScale().applyOptions({
      rightOffset: 5,
      barSpacing: 6,
      fixLeftEdge: false,
      fixRightEdge: false,
    });
    void fetchAllData(null, false).then(() => {
      chartRef.current?.timeScale().scrollToRealTime();
    });
  }, [chart, requestSig, fetchAllData]);

  // 6. 参数变化静默刷新（liquidity_* 前端计算不触发重取；
  //    首次运行跳过——由 effect 5 负责同一窗口，避免挂载时双取）
  const fetchSigRef = useRef("");
  useEffect(() => {
    if (!chart) return;
    const sig = Object.entries(args.indicatorParams)
      .filter(([k]) => !k.startsWith("liquidity_"))
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${k}=${String(v)}`)
      .join("&");
    if (fetchSigRef.current && sig === fetchSigRef.current) return;
    const isFirstRun = fetchSigRef.current === "";
    fetchSigRef.current = sig;
    if (isFirstRun) return;
    void fetchAllData(null, false);
  }, [args.indicatorParams, chart, fetchAllData]);

  // 翻页加载（由组件的可见区订阅防抖触发）
  const loadHistory = useCallback(async () => {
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
  }, [fetchAllData]);

  return {
    dataRef,
    dataVersion,
    loading,
    loadingHistory,
    hasMoreRef,
    isFetchingRef,
    loadHistory,
  };
}
