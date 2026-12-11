// chart/indicators/smc/index.ts —— SMC 链桶文件
export { buildSmcBars, buildSmcComputeParams, gateSmcBias } from "./adapter";
export type { SmcComputeParams } from "./adapter";
export { useSmcCandleBias } from "./runner";
export type { UseSmcCandleBiasArgs } from "./runner";
export { useSmcChain } from "./runner";
export type { UseSmcChainArgs } from "./runner";
