// ======================================================================
// chart/indicators/smc/view.ts  SMC 绘制视图链（重构 Step 4：自 KLineChart 迁入）
//  职责：SmcResult + SmcMtfLevels + indicatorParams  SmcDrawData（纯函数，无 React）
//  迁入纪律：函数体为原 smcDraw useMemo 体 verbatim（整体去一级缩进）；
//   P/on/clampCount/sz/mono/cBull/cBear 均为体内 verbatim 自带；主题色经 palette + smc_style 体内派生
// ======================================================================
import type { SmcDrawData } from "../../../chart/overlays/smc/SmcDrawPrimitive";
import type { SmcMtfLevels, SmcResult } from "../../../analysis/smc";
import { mapSmcView } from "./viewMappers";

/** 原 KLineChart smcDraw useMemo 体，逐行等价迁入 */
export function buildSmcDraw(
  smcView: SmcResult | null,
  smcMtf: SmcMtfLevels,
  indicatorParams: Record<string, string>,
): SmcDrawData {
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
  return mapSmcView(smcView, smcMtf, indicatorParams);
}
