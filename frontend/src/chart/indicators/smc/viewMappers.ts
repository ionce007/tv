// ======================================================================
// chart/indicators/smc/viewMappers.ts SMC 绘制视图链（重构 Step 4：自 KLineChart 迁入）
//  职责：SmcResult + SmcMtfLevels + indicatorParams  SmcDrawData（纯函数，无 React）
//  迁入纪律：函数体为原 smcDraw useMemo 体 verbatim（整体去一级缩进）；
//   P/on/clampCount/sz/mono/cBull/cBear 均为体内 verbatim 自带；主题色经 palette + smc_style 体内派生
// ======================================================================
import type { SmcDrawData } from "../../../chart/overlays/smc/SmcDrawPrimitive";
import type { SmcMtfLevels, SmcResult } from "../../../analysis/smc";
import { SMC_BEAR, SMC_BULL, SMC_FVG_BEAR, SMC_FVG_BULL, SMC_INTERNAL_OB_BEAR, SMC_INTERNAL_OB_BULL, SMC_MONO_BEAR, SMC_MONO_BULL, SMC_SIZE_MAP, SMC_SWING_OB_BEAR, SMC_SWING_OB_BULL, smcKindText } from "../../theme/palette";

/** 原 KLineChart smcDraw useMemo 体，逐行等价迁入 */

// ---- ctx：参数读取面（P/on/mono/配色/尺寸/计数/原参），helpers 自原 buildSmcDraw 体 verbatim 搬入 ----
type Ctx = {
  P: (k: string, dflt: string) => string;
  on: (k: string, dflt?: string) => boolean;
  mono: boolean;
  cBull: string;
  cBear: string;
  sz: (k: string, dflt: string) => number;
  clampCount: (k: string) => number;
  indicatorParams: Record<string, string>;
};

const buildCtx = (indicatorParams: Record<string, string>): Ctx => {
  const P = (k: string, dflt: string) => String(indicatorParams[k] ?? dflt);
  const on = (k: string, dflt = "on") => P(k, dflt) === "on";
  const mono = P("smc_style", "彩色") === "单色";
  const cBull = mono ? SMC_MONO_BULL : SMC_BULL;
  const cBear = mono ? SMC_MONO_BEAR : SMC_BEAR;
  const sz = (k: string, dflt: string) => SMC_SIZE_MAP[P(k, dflt)] ?? 10;
  const clampCount = (k: string) =>
    Math.max(1, Math.min(20, Number(indicatorParams[k] ?? 5) || 5));
  return { P, on, mono, cBull, cBear, sz, clampCount, indicatorParams };
};

export const mapStructures = (smcView: SmcResult, ctx: Ctx): SmcDrawData["structures"] => {
  const { P, on, cBull, cBear, sz } = ctx;
  const structures = smcView.structures
    .filter((s) => {
      const show = s.internal ? on("smc_show_internal") : on("smc_show_swing");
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
      size: s.internal ? sz("smc_internal_label", "极小") : sz("smc_swing_label", "小"),
    }));
  return structures;
};

export const mapSwingPoints = (smcView: SmcResult, ctx: Ctx): SmcDrawData["swingPoints"] => {
  const { on, cBull, cBear, sz } = ctx;
  const swingPoints = on("smc_show_swing_points", "off")
    ? smcView.swingPoints.map((p) => ({
        idx: p.idx,
        price: p.price,
        text: p.text,
        color: p.text === "HL" || p.text === "LL" ? cBull : cBear,
        size: sz("smc_swing_label", "小"),
      }))
    : [];
  return swingPoints;
};

export const mapObs = (smcView: SmcResult, ctx: Ctx): SmcDrawData["obs"] => {
  const { on, mono, clampCount } = ctx;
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
  return obs;
};

export const mapEquals = (smcView: SmcResult, ctx: Ctx): SmcDrawData["equals"] => {
  const { on, mono, cBull, cBear, sz } = ctx;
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
  return equals;
};

export const mapFvgs = (smcView: SmcResult, ctx: Ctx): SmcDrawData["fvgs"] => {
  const { on, mono, indicatorParams } = ctx;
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
  return fvgs;
};

export const mapTrailing = (smcView: SmcResult, ctx: Ctx): SmcDrawData["trailing"] => {
  const { on, cBull, cBear } = ctx;
  const trailing =
    on("smc_show_strong_weak") && smcView.trailing
      ? { ...smcView.trailing, bull: cBull, bear: cBear }
      : null;
  return trailing;
};

export const mapZones = (smcView: SmcResult, ctx: Ctx): SmcDrawData["zones"] => {
  const { on, mono } = ctx;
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
  return zones;
};

export const mapMtf = (smcMtf: SmcMtfLevels, ctx: Ctx): SmcDrawData["mtf"] => {
  const { on } = ctx;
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
  return mtf;
};

// ---- 编排：与原 buildSmcDraw 体同序求值，返回形状不变 ----
export function mapSmcView(
  smcView: SmcResult,
  smcMtf: SmcMtfLevels,
  indicatorParams: Record<string, string>,
): SmcDrawData {
  const ctx = buildCtx(indicatorParams);
  return {
    structures: mapStructures(smcView, ctx),
    swingPoints: mapSwingPoints(smcView, ctx),
    obs: mapObs(smcView, ctx),
    equals: mapEquals(smcView, ctx),
    fvgs: mapFvgs(smcView, ctx),
    trailing: mapTrailing(smcView, ctx),
    zones: mapZones(smcView, ctx),
    mtf: mapMtf(smcMtf, ctx),
  };
}
