// src/chart/indicators/profitunity/view.ts —— 定稿：draw 投影（4/6a，本轮修正 anchor/文案/fill）+ zone 门控（3/6a）+ dash 四件套（3/6b）
import {
  fmtPftPct,
  fmtPftPrice,
  type ProfitunityParams,
  type ProfitunityResult,
} from "../../../analysis/profitunity";
import { type WyckoffDashRow, type WyckoffDashPosition } from "../../types";
import { safeColor, hexToRgba } from "../../utils/color";
import { WYCKOFF_DASH_POS_MAP, WYCKOFF_DASH_SIZE_MAP } from "../../theme/palette";
import {
  type PftDrawData,
  type PftDrawSegment,
  type PftDrawBubble,
  type PftDrawGlyph,
} from "../../overlays/profitunity/ProfitunityChartPrimitive";

// ---- 4/6a：draw 投影（原 pftDraw useMemo 体，KLineChart 1883–2017，逐行等价）----
export const buildPftDraw = (
  r: ProfitunityResult,
  pftParams: ProfitunityParams,
  indicatorParams: Record<string, string>,
  active: boolean,
): PftDrawData => {
  if (!active) return { segments: [], bubbles: [], glyphs: [] };
  const P = (k: string, d: string): string => String(indicatorParams[k] ?? d);
  const bull = safeColor(P("profitunity_bull_color", ""), "#089981");
  const bear = safeColor(P("profitunity_bear_color", ""), "#f23645");
  const gray = safeColor(P("profitunity_gray_color", ""), "#787b86");
  const jc = safeColor(P("profitunity_jaw_color", ""), "#ab47bc");
  const tc = safeColor(P("profitunity_teeth_color", ""), "#ff9800");
  const lc = safeColor(P("profitunity_lips_color", ""), "#ffd700");
  const showAlli = P("profitunity_show_alligator", "on") === "on";
  const showFractals = P("profitunity_show_fractals", "on") === "on";
  const showStops = P("profitunity_show_stops", "on") === "on";
  const showTrades = P("profitunity_show_trades", "on") === "on";

  const segments: PftDrawSegment[] = [];
  const bubbles: PftDrawBubble[] = [];
  const glyphs: PftDrawGlyph[] = [];

  if (showStops) {
    for (const s of r.stopSegs) {
      const color = s.kind === "buy" || s.kind === "wm1buy" ? bull : bear;
      const dash = s.triggered
        ? undefined
        : s.kind === "wm1buy" || s.kind === "wm1sell"
          ? ("dotted" as const)
          : ("dashed" as const);
      segments.push({ i1: s.startIdx, p1: s.level, i2: s.endIdx, p2: s.level, color, width: 1, dash });
    }
  }
  if (showTrades) {
    for (const t of r.tradeSegs) {
      segments.push({
        i1: t.startIdx, p1: t.startPrice, i2: t.endIdx, p2: t.endPrice,
        color: t.dir === 1 ? bull : bear, width: 2, dash: "dashed",
      });
    }
  }
  if (showAlli) {
    const L = r.jawD.length - 1;
    const proj = (raw: (number | null)[], off: number, color: string) => {
      if (off <= 0 || L < 0) return;
      for (let k = 1; k <= off; k++) {
        const a = L - off + k - 1;
        const bIdx = L - off + k;
        if (a < 0 || bIdx < 0 || bIdx > L) continue;
        const va = raw[a],
          vb = raw[bIdx];
        if (va == null || vb == null) continue;
        segments.push({ i1: L + k - 1, p1: va, i2: L + k, p2: vb, color, width: 1 });
      }
    };
    proj(r.jawRaw, pftParams.jawOff, jc);
    proj(r.teethRaw, pftParams.teethOff, tc);
    proj(r.lipsRaw, pftParams.lipsOff, lc);
  }
  if (showFractals) {
    for (const f of r.fractals) {
      glyphs.push({
        idx: f.idx,
        price: f.price,
        text: f.dir === 1 ? "▲" : "▼",
        color: f.valid ? (f.dir === 1 ? bull : bear) : hexToRgba(gray, 0.35),
        above: f.dir === 1,
        size: 10,
      });
    }
  }
  if (pftParams.useWm1) {
    for (const d of r.divergents) {
      glyphs.push({
        idx: d.idx,
        price: d.anchor,
        text: "1",
        color: d.dir === 1 ? bull : bear,
        above: d.dir === -1,
        size: 11,
      });
    }
  }
  if (showTrades) {
    for (const a of r.addOns) {
      glyphs.push({
        idx: a.idx,
        price: a.anchor,
        text: "+",
        color: a.dir === 1 ? bull : bear,
        above: a.dir === -1,
        size: 11,
      });
    }
    for (const e of r.entries) {
      const lines: string[] = [];
      if (e.closedPct !== null && e.closedDir !== 0) {
        lines.push(`${e.closedDir === 1 ? "多头" : "空头"} ${fmtPftPct(e.closedPct)}`);
      }
      lines.push(`${e.dir === 1 ? "做多" : "做空"} · ${e.src === "wm1" ? "背离K线" : "分形"}`);
      bubbles.push({
        idx: e.idx,
        anchor: e.anchor,
        lines,
        fill: e.dir === 1 ? bull : bear,
        text: "#ffffff",
        above: e.dir === -1,
        size: 11,
      });
    }
    for (const x of r.exits) {
      bubbles.push({
        idx: x.idx,
        anchor: x.anchor,
        lines: [`离场 ${fmtPftPct(x.pct)}`],
        fill: hexToRgba(gray, 0.8),
        text: "#dbdbdb",
        above: x.dir === 1,
        size: 11,
      });
    }
  }
  return { segments, bubbles, glyphs };
};

// ---- 3/6a：zone 染色门控 ----
/** zone 布尔引用/null 映射；active && zone_bars 的门控组合在 runner（镜像组件 effect，KLineChart 2107）。直传 compute 产物引用，零拷贝 */
export const buildPftZone = (r: ProfitunityResult, zoneBarsOn: boolean): Int8Array | null =>
  zoneBarsOn ? r.zone : null;

// ---- 3/6b：信息面板行与布局（原 pftDashRows / pftDashPos / pftDashFontPx，逐行等价）----
/** 面板显隐门控（原 `show_dash ?? "on"` 判定，与 isWyckoffDashShown 同构） */
export const isPftDashShown = (indicatorParams: Record<string, string>): boolean =>
  String(indicatorParams["profitunity_show_dash"] ?? "on") === "on";

/** 信息面板行（原 pftDashRows useMemo 体，KLineChart 2012–2050，逐行等价；行序即配色契约，勿重排） */
export const buildPftDashRows = (
  result: ProfitunityResult,
  indicatorParams: Record<string, string>,
  active: boolean,
  showDash: boolean,
): WyckoffDashRow[] => {
  if (!active || !showDash) return [];
  const l = result.last;
  const bull = safeColor(String(indicatorParams["profitunity_bull_color"] ?? ""), "#089981");
  const bear = safeColor(String(indicatorParams["profitunity_bear_color"] ?? ""), "#f23645");
  const gray = safeColor(String(indicatorParams["profitunity_gray_color"] ?? ""), "#787b86");
  const gatorText = l.gatorDir === 1 ? "进食 ▲" : l.gatorDir === -1 ? "进食 ▼" : "沉睡";
  const gatorColor = l.gatorDir === 1 ? bull : l.gatorDir === -1 ? bear : gray;
  const zoneText =
    l.zone === 1 ? `绿 x${l.zoneStreak}` : l.zone === -1 ? `红 x${l.zoneStreak}` : "灰";
  const zoneColor = l.zone === 1 ? bull : l.zone === -1 ? bear : gray;
  const aoac = `${l.aoRising ? "▲" : "▼"} / ${l.acRising ? "▲" : "▼"}`;
  const posText =
    l.position === 1
      ? `多头 ${fmtPftPct(l.pnlPct)}`
      : l.position === -1
        ? `空头 ${fmtPftPct(l.pnlPct)}`
        : "空仓";
  const posColor = l.position === 1 ? bull : l.position === -1 ? bear : "#808080";
  return [
    { label: "鳄鱼线", value: gatorText, valueColor: gatorColor },
    { label: "区域", value: zoneText, valueColor: zoneColor },
    { label: "AO / AC", value: aoac },
    { label: "买入挂单", value: fmtPftPrice(l.buyStop), valueColor: l.buyStop !== null ? bull : "#808080" },
    { label: "卖出挂单", value: fmtPftPrice(l.sellStop), valueColor: l.sellStop !== null ? bear : "#808080" },
    { label: "持仓", value: posText, valueColor: posColor },
  ];
};

/** 面板位置（原 pftDashPos 派生，与 getWyckoffDashPos 同构；缺省"右上"） */
export const getPftDashPos = (indicatorParams: Record<string, string>): WyckoffDashPosition =>
  (WYCKOFF_DASH_POS_MAP[String(indicatorParams["profitunity_dash_pos"] ?? "右上")] ?? "top-right") as WyckoffDashPosition;

/** 面板字号（原 pftDashFontPx 派生，与 getWyckoffDashFontPx 同构；缺省"小"→10） */
export const getPftDashFontPx = (indicatorParams: Record<string, string>): number =>
  WYCKOFF_DASH_SIZE_MAP[String(indicatorParams["profitunity_dash_size"] ?? "小")] ?? 10;
