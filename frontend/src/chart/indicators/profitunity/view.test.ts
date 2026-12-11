// src/chart/indicators/profitunity/view.test.ts —— 6/6：view 纯函数单测
// 覆盖：dash 门控与布局查表 / zone 门控 / draw 三段（segments/glyphs/bubbles）/ dash 行序与配色契约
import { describe, it, expect } from "vitest";
import {
  buildPftDraw,
  buildPftZone,
  buildPftDashRows,
  isPftDashShown,
  getPftDashPos,
  getPftDashFontPx,
} from "./view";
import { parsePftIndicatorParams } from "./adapter";
import { fmtPftPct, fmtPftPrice, type ProfitunityResult } from "../../../analysis/profitunity";
import { hexToRgba } from "../../utils/color";
import { WYCKOFF_DASH_POS_MAP, WYCKOFF_DASH_SIZE_MAP } from "../../theme/palette";

/** 局部夹具：仅构造 view 触碰的字段，其余交 Partial 覆盖；字段形状受编译器校验 */
const mkResult = (over: Partial<ProfitunityResult> = {}): ProfitunityResult =>
  ({
    zone: new Int8Array([1, -1, 0]),
    jawD: [1, 2, 3],
    jawRaw: [1, 2, 3],
    teethD: [1, 2, 3],
    teethRaw: [1, 2, 3],
    lipsD: [1, 2, 3],
    lipsRaw: [1, 2, 3],
    stopSegs: [],
    tradeSegs: [],
    fractals: [],
    divergents: [],
    addOns: [],
    entries: [],
    exits: [],
    last: {
      gatorDir: 0, zone: 0, zoneStreak: 0, aoRising: false, acRising: false,
      position: 0, pnlPct: 0, buyStop: null, sellStop: null,
    },
    ...over,
  }) as ProfitunityResult;

describe("dash 门控与布局", () => {
  it("isPftDashShown：缺省 on；显式 off 关", () => {
    expect(isPftDashShown({})).toBe(true);
    expect(isPftDashShown({ profitunity_show_dash: "off" })).toBe(false);
    expect(isPftDashShown({ profitunity_show_dash: "on" })).toBe(true);
  });

  it("getPftDashPos：缺省走「右上」映射；未知键回 top-right", () => {
    expect(getPftDashPos({})).toBe(WYCKOFF_DASH_POS_MAP["右上"] ?? "top-right");
    expect(getPftDashPos({ profitunity_dash_pos: "不存在" })).toBe("top-right");
  });

  it("getPftDashFontPx：缺省走「小」映射；未知键回 10", () => {
    expect(getPftDashFontPx({})).toBe(WYCKOFF_DASH_SIZE_MAP["小"] ?? 10);
    expect(getPftDashFontPx({ profitunity_dash_size: "不存在" })).toBe(10);
  });
});

describe("buildPftZone", () => {
  it("on 直传 compute 产物引用（零拷贝）；off 为 null", () => {
    const r = mkResult();
    expect(buildPftZone(r, true)).toBe(r.zone);
    expect(buildPftZone(r, false)).toBeNull();
  });
});

describe("buildPftDraw", () => {
  const pftParams = parsePftIndicatorParams({});
  const noAlli = { profitunity_show_alligator: "off" };

  it("未激活 → 三数组全空", () => {
    expect(buildPftDraw(mkResult(), pftParams, {}, false)).toEqual({
      segments: [], bubbles: [], glyphs: [],
    });
  });

  it("stops/trades 段：kind 配色、triggered 实线、wm1* dotted、trades 宽2 dashed", () => {
    const r = mkResult({
      stopSegs: [
        { kind: "buy", startIdx: 1, level: 10, endIdx: 5, triggered: false },
        { kind: "wm1buy", startIdx: 2, level: 11, endIdx: 6, triggered: false },
        { kind: "sell", startIdx: 3, level: 9, endIdx: 7, triggered: true },
      ],
      tradeSegs: [{ startIdx: 1, startPrice: 10, endIdx: 4, endPrice: 12, dir: 1, open: false }],
    });
    expect(buildPftDraw(r, pftParams, noAlli, true).segments).toEqual([
      { i1: 1, p1: 10, i2: 5, p2: 10, color: "#089981", width: 1, dash: "dashed" },
      { i1: 2, p1: 11, i2: 6, p2: 11, color: "#089981", width: 1, dash: "dotted" },
      { i1: 3, p1: 9, i2: 7, p2: 9, color: "#f23645", width: 1 },
      { i1: 1, p1: 10, i2: 4, p2: 12, color: "#089981", width: 2, dash: "dashed" },
    ]);
  });

  it("鳄鱼投影：取 off 根前的 raw 值画到 off 根后；off=0 不画；null 跳过", () => {
    const pp = parsePftIndicatorParams({
      profitunity_jaw_off: "2", profitunity_teeth_off: "0", profitunity_lips_off: "0",
    });
    const jawRaw = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
    const d = buildPftDraw(mkResult({ jawD: jawRaw.map(() => 1), jawRaw }), pp, {}, true);
    expect(d.segments).toEqual([
      { i1: 9, p1: 17, i2: 10, p2: 18, color: "#ab47bc", width: 1 },
      { i1: 10, p1: 18, i2: 11, p2: 19, color: "#ab47bc", width: 1 },
    ]);
    // raw[8]=null：k=1 的 vb 与 k=2 的 va 均命中 → 两段全跳过
    const jawRawNull: (number | null)[] = [10, 11, 12, 13, 14, 15, 16, 17, null, 19];
    expect(
      buildPftDraw(mkResult({ jawD: jawRaw.map(() => 1), jawRaw: jawRawNull }), pp, {}, true).segments,
    ).toEqual([]);
  });

  it("glyph：fractal ▲/▼ 与无效降透明；div 受 use_wm1、add 受 show_trades 门控；above 语义保真", () => {
    const r = mkResult({
      fractals: [
        { idx: 1, dir: 1, price: 10, valid: true },
        { idx: 2, dir: -1, price: 9, valid: false },
      ],
      divergents: [{ idx: 3, dir: 1, anchor: 8, squat: false }],
      addOns: [{ idx: 4, dir: -1, anchor: 7, src: "wm3" }],
    });
    expect(buildPftDraw(r, pftParams, noAlli, true).glyphs).toEqual([
      { idx: 1, price: 10, text: "▲", color: "#089981", above: true, size: 10 },
      { idx: 2, price: 9, text: "▼", color: hexToRgba("#787b86", 0.35), above: false, size: 10 },
      { idx: 3, price: 8, text: "1", color: "#089981", above: false, size: 11 },
      { idx: 4, price: 7, text: "+", color: "#f23645", above: true, size: 11 },
    ]);
    expect(
      buildPftDraw(r, parsePftIndicatorParams({ profitunity_use_wm1: "off" }), noAlli, true)
        .glyphs.map((g) => g.text),
    ).toEqual(["▲", "▼", "+"]);
    expect(
      buildPftDraw(r, pftParams, { ...noAlli, profitunity_show_trades: "off" }, true)
        .glyphs.map((g) => g.text),
    ).toEqual(["▲", "▼", "1"]);
  });

  it("entry/exit 气泡：多行文案、fill 不对称（entry 直传 / exit 半透明灰）", () => {
    const r = mkResult({
      entries: [
        { idx: 5, dir: 1, src: "wm3", anchor: 10, closedPct: 12.5, closedDir: 1 },
        { idx: 6, dir: -1, src: "wm1", anchor: 9, closedPct: null, closedDir: 0 },
      ],
      exits: [{ idx: 7, dir: -1, anchor: 8, pct: -3.2 }],
    });
    expect(buildPftDraw(r, pftParams, noAlli, true).bubbles).toEqual([
      { idx: 5, anchor: 10, lines: [`多头 ${fmtPftPct(12.5)}`, "做多 · 分形"],
        fill: "#089981", text: "#ffffff", above: false, size: 11 },
      { idx: 6, anchor: 9, lines: ["做空 · 背离K线"],
        fill: "#f23645", text: "#ffffff", above: true, size: 11 },
      { idx: 7, anchor: 8, lines: [`离场 ${fmtPftPct(-3.2)}`],
        fill: hexToRgba("#787b86", 0.8), text: "#dbdbdb", above: false, size: 11 },
    ]);
  });
});

describe("buildPftDashRows", () => {
  it("未激活或面板关 → 空数组", () => {
    expect(buildPftDashRows(mkResult(), {}, true, false)).toEqual([]);
    expect(buildPftDashRows(mkResult(), {}, false, true)).toEqual([]);
  });

  it("六行顺序与配色契约（行序即契约，勿重排）", () => {
    const r = mkResult({
      last: {
        gatorDir: 1, zone: -1, zoneStreak: 3, aoRising: true, acRising: false,
        position: 1, pnlPct: 4.2, buyStop: 100.5, sellStop: null,
        jawD: 3, teethD: 3, lipsD: 3,
      },
    });
    const rows = buildPftDashRows(r, {}, true, true);
    expect(rows.map((x) => x.label)).toEqual([
      "鳄鱼线", "区域", "AO / AC", "买入挂单", "卖出挂单", "持仓",
    ]);
    expect(rows[0]).toEqual({ label: "鳄鱼线", value: "进食 ▲", valueColor: "#089981" });
    expect(rows[1]).toEqual({ label: "区域", value: "红 x3", valueColor: "#f23645" });
    expect(rows[2]).toEqual({ label: "AO / AC", value: "▲ / ▼" });
    expect(rows[3]).toEqual({ label: "买入挂单", value: fmtPftPrice(100.5), valueColor: "#089981" });
    expect(rows[4]).toEqual({ label: "卖出挂单", value: fmtPftPrice(null), valueColor: "#808080" });
    expect(rows[5]).toEqual({ label: "持仓", value: `多头 ${fmtPftPct(4.2)}`, valueColor: "#089981" });
  });

  it("中性态：沉睡 / 灰 / 空仓的文案与灰阶配色", () => {
    const rows = buildPftDashRows(mkResult(), {}, true, true);
    expect(rows[0]).toEqual({ label: "鳄鱼线", value: "沉睡", valueColor: "#787b86" });
    expect(rows[1]).toEqual({ label: "区域", value: "灰", valueColor: "#787b86" });
    expect(rows[5]).toEqual({ label: "持仓", value: "空仓", valueColor: "#808080" });
  });
});
