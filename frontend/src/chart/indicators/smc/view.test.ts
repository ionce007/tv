// chart/indicators/smc/view.test.ts  buildSmcDraw 门控/裁剪行为面（Step 4 随建）
// 夹具纪律：按接口 verbatim 全类型构造，零强转字段名错误由 tsc 当场裁决，不潜伏到运行时
import { describe, expect, it } from "vitest";
import type { SmcMtfLevels, SmcResult } from "../../../analysis/smc";
import { SMC_BULL } from "../../theme/palette";
import { buildSmcDraw } from "./view";

const ob = (dir: "bull" | "bear", startIdx: number) => ({ dir, top: 12, bottom: 11, startIdx });

// SmcMtfLevels 三字段均可 null（接口 verbatim）直接构造，无需强转
const noMtf: SmcMtfLevels = { daily: null, weekly: null, monthly: null };

// SmcResult 九字段全量构造（含本文件不断言的 swingPoints/equalHLs/fvgs/candleBias
// 懒消费字段缺失会潜伏：structures 空数组时 swingPoints 根本不被读，缺了也不炸）
function mkView(): SmcResult {
  return {
    structures: [],
    swingPoints: [],
    internalOBs: [ob("bull", 1), ob("bear", 2)],
    swingOBs: [ob("bull", 3)],
    equalHLs: [],
    fvgs: [],
    trailing: null,
    zones: [{ kind: "Premium", top: 13, bottom: 10, startIdx: 0 }],
    candleBias: new Int8Array(0),
  };
}

// strong_weak 门控证明需要「有数据但被 off 拦截」trailing 全六字段
const trailingView: SmcResult = {
  ...mkView(),
  trailing: { topIdx: 1, top: 12, bottomIdx: 2, bottom: 11, topStrong: true, bottomStrong: false },
};

const draw = (params: Record<string, string>) => buildSmcDraw(mkView(), noMtf, params);

describe("buildSmcDraw", () => {
  it("internal OB：显式 off 不产出", () => {
    expect(draw({ smc_show_internal_ob: "off", smc_show_swing_ob: "off" }).obs).toHaveLength(0);
  });
  it("internal OB：on + count=10  2 条全量", () => {
    expect(draw({ smc_show_internal_ob: "on", smc_internal_ob_count: "10", smc_show_swing_ob: "off" }).obs).toHaveLength(2);
  });
  it("internal OB：count=1 裁剪到 1", () => {
    expect(draw({ smc_show_internal_ob: "on", smc_internal_ob_count: "1", smc_show_swing_ob: "off" }).obs).toHaveLength(1);
  });
  it("swing OB：显式 off 不产出；on  产出", () => {
    expect(draw({ smc_show_swing_ob: "off", smc_show_internal_ob: "off" }).obs).toHaveLength(0);
    expect(draw({ smc_show_swing_ob: "on", smc_swing_ob_count: "10", smc_show_internal_ob: "off" }).obs).toHaveLength(1);
  });
  it("strong_weak：off  trailing null（有数据被拦截）；on  携带 palette 派生色", () => {
    expect(buildSmcDraw(trailingView, noMtf, { smc_show_strong_weak: "off" }).trailing).toBeNull();
    const t = buildSmcDraw(trailingView, noMtf, { smc_show_strong_weak: "on" }).trailing;
    expect(t).not.toBeNull();
    expect(JSON.stringify(t)).toContain(SMC_BULL);
  });
  it("pd：off  zones 空；on  映射中文文案", () => {
    expect(draw({ smc_show_pd: "off" }).zones).toHaveLength(0);
    const z = draw({ smc_show_pd: "on" }).zones;
    expect(z).toHaveLength(1);
    expect(JSON.stringify(z)).toContain("溢价区");
  });
  it("null view（overlays.smc 关） 空产出", () => {
    const d = buildSmcDraw(null, noMtf, {});
    expect(d?.obs ?? []).toHaveLength(0);
    expect(d?.zones ?? []).toHaveLength(0);
  });
  it("mtf：全空输入透传为空数组", () => {
    expect(draw({}).mtf).toEqual([]);
  });
});