// src/chart/indicators/profitunity/adapter.test.ts —— 可选第 7 块：adapter 纯函数单测
// 覆盖：buildPftBars 强转与 || 0 兜底 / parsePftIndicatorParams 13 参的边界行为
// （intOr 回默认非钳制、angulation max(0,·)、side 三态、exitMode 三元）
import { describe, it, expect } from "vitest";
import { buildPftBars, parsePftIndicatorParams } from "./adapter";
import type { ChartDataRow } from "../../types";

/** ChartDataRow 全形本弧未 dump，buildPftBars 仅读 5 字段 → unknown 兜底转（不制造假审计） */
const mkRows = (r: object[]): ChartDataRow[] => r as unknown as ChartDataRow[];

describe("buildPftBars", () => {
  it("数值字符串强转；volume 取 vol", () => {
    expect(
      buildPftBars(mkRows([{ open: "1.5", high: "2", low: 1, close: 1.8, vol: "99" }])),
    ).toEqual([{ open: 1.5, high: 2, low: 1, close: 1.8, volume: 99 }]);
  });

  it("非法值/缺失 → || 0 兜底（NaN/undefined/null 全归零）", () => {
    expect(
      buildPftBars(mkRows([{ open: "abc", high: undefined, low: null, close: NaN, vol: "x" }])),
    ).toEqual([{ open: 0, high: 0, low: 0, close: 0, volume: 0 }]);
  });

  it("合法 0 原样保留（|| 0 不改写合法零）", () => {
    expect(buildPftBars(mkRows([{ open: 0, high: "0", low: 0, close: 0, vol: 0 }]))).toEqual([
      { open: 0, high: 0, low: 0, close: 0, volume: 0 },
    ]);
  });
});

describe("parsePftIndicatorParams", () => {
  it("空参 → 13 参全默认", () => {
    expect(parsePftIndicatorParams({})).toEqual({
      jawLen: 13, jawOff: 8, teethLen: 8, teethOff: 5, lipsLen: 5, lipsOff: 3,
      side: "both", useWm1: true, angulation: 1, useWm2: true, useWm3: true,
      zoneFilter: true, exitMode: "teeth",
    });
  });

  it("intOr：小数 floor、负数/NaN 回默认（非钳制）、0 合法保留", () => {
    const p = parsePftIndicatorParams({
      profitunity_jaw_len: "7.9", // floor → 7
      profitunity_jaw_off: "-1", // 负 → 默认 8（不是钳到 0）
      profitunity_teeth_len: "abc", // NaN → 默认 8
      profitunity_lips_off: "0", // 0 ≥ 0 合法 → 0
    });
    expect(p.jawLen).toBe(7);
    expect(p.jawOff).toBe(8);
    expect(p.teethLen).toBe(8);
    expect(p.lipsOff).toBe(0);
  });

  it("angulation：fltOr 直转 + 外层 max(0, ·)", () => {
    expect(parsePftIndicatorParams({ profitunity_angulation: "2.5" }).angulation).toBe(2.5);
    expect(parsePftIndicatorParams({ profitunity_angulation: "-3" }).angulation).toBe(0);
    expect(parsePftIndicatorParams({ profitunity_angulation: "abc" }).angulation).toBe(1);
  });

  it("side 三态：仅多→long、关闭→off、其余（含未知串）→both", () => {
    expect(parsePftIndicatorParams({ profitunity_side: "仅多" }).side).toBe("long");
    expect(parsePftIndicatorParams({ profitunity_side: "关闭" }).side).toBe("off");
    expect(parsePftIndicatorParams({ profitunity_side: "双向" }).side).toBe("both");
    expect(parsePftIndicatorParams({ profitunity_side: "乱码" }).side).toBe("both");
  });

  it("use_wm1/2/3 与 zone_filter：缺省 on，显式 off 关", () => {
    const off = parsePftIndicatorParams({
      profitunity_use_wm1: "off",
      profitunity_use_wm2: "off",
      profitunity_use_wm3: "off",
      profitunity_zone_filter: "off",
    });
    expect(off.useWm1).toBe(false);
    expect(off.useWm2).toBe(false);
    expect(off.useWm3).toBe(false);
    expect(off.zoneFilter).toBe(false);
    const on = parsePftIndicatorParams({
      profitunity_use_wm1: "on",
      profitunity_use_wm2: "on",
      profitunity_use_wm3: "on",
      profitunity_zone_filter: "on",
    });
    expect(on.useWm1 && on.useWm2 && on.useWm3 && on.zoneFilter).toBe(true);
  });

  it("exitMode：仅「反向分形」→fractal，其余（默认串/未知）→teeth", () => {
    expect(parsePftIndicatorParams({ profitunity_exit_mode: "反向分形" }).exitMode).toBe("fractal");
    expect(parsePftIndicatorParams({ profitunity_exit_mode: "收盘穿越牙齿线" }).exitMode).toBe("teeth");
    expect(parsePftIndicatorParams({ profitunity_exit_mode: "乱" }).exitMode).toBe("teeth");
  });
});
