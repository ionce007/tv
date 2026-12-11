// ==============================================================================
// chart/indicators/smc/runner.ts —— SMC 链 hook（Step 3 candleBias + Step 5/6 useSmcChain 全链）
// —— rows 以【值】传入（非 ref）：chart/ 严格层启用 react-hooks/refs，渲染期不得读
//    ref.current。useMemo 依赖 rows 与原实现的 dataVersion 依赖触发时机一致
// ==============================================================================
import { useMemo } from "react";
import { applyPresentMode, computeMtfLevels, computeSMC } from "../../../analysis/smc";
import type { SmcResult } from "../../../analysis/smc";
import { buildSmcDraw } from "./view";
import type { SmcDrawData } from "../../../chart/overlays/smc/SmcDrawPrimitive";
import type { ChartDataRow } from "../../types";
import { buildSmcBars, buildSmcComputeParams, gateSmcBias } from "./adapter";

export type UseSmcCandleBiasArgs = {
  rows: ChartDataRow[];
  indicatorParams: Record<string, string>;
  /** = overlays.smc */
  enabled: boolean;
};

export function useSmcCandleBias(
  args: UseSmcCandleBiasArgs,
): Int8Array | null {
  const computeParams = useMemo(
    () => buildSmcComputeParams(args.indicatorParams),
    [args.indicatorParams],
  );
  const bars = useMemo(() => buildSmcBars(args.rows), [args.rows]);
  const result = useMemo(
    () => computeSMC(bars, computeParams),
    [bars, computeParams],
  );
  return useMemo(
    () => gateSmcBias(result, args.enabled, args.indicatorParams),
    [result, args.enabled, args.indicatorParams],
  );
}

// 
// Step 5/6：SMC 全链 hook（computeParamsbarsresultmtfviewdraw），供 KLineChart 单点接线。
//  view memo 体为原组件 verbatim（overlays.smcargs.enabled、smcResultresult、
//   indicatorParamsargs.indicatorParams 改名；view deps 自原 deps 行逐 token 映射）；
//  返回 raw result（非 presentMode 后的 view），供 candleBias effect verbatim 保形消费；
//  rows 传值纪律与 useSmcCandleBias 相同（dataVersion 触发时机一致）。
// 
export type UseSmcChainArgs = {
  rows: ChartDataRow[];
  indicatorParams: Record<string, string>;
  /** = overlays.smc */
  enabled: boolean;
};

export function useSmcChain(
  args: UseSmcChainArgs,
): { result: SmcResult; draw: SmcDrawData } {
  const computeParams = useMemo(
    () => buildSmcComputeParams(args.indicatorParams),
    [args.indicatorParams],
  );
  const bars = useMemo(() => buildSmcBars(args.rows), [args.rows]);
  const result = useMemo(
    () => computeSMC(bars, computeParams),
    [bars, computeParams],
  );
  const mtf = useMemo(() => computeMtfLevels(bars), [bars]);
  const view = useMemo<SmcResult | null>(
    () => {
      if (!args.enabled) return null;
      return String(args.indicatorParams["smc_mode"] ?? "历史") === "当前"
        ? applyPresentMode(result)
        : result;
    },
    [args.enabled, result, args.indicatorParams],
  );
  const draw = useMemo<SmcDrawData>(
    () => buildSmcDraw(view, mtf, args.indicatorParams),
    [view, mtf, args.indicatorParams],
  );
  return useMemo(() => ({ result, draw }), [result, draw]);
}