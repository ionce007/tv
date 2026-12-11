// src/analysis/profitunity.ts
// ==============================================================================
// Bill Williams Profitunity（利润统一）—— 纯前端计算
// 移植自 LuxAlgo "Bill Williams Profitunity" (Pine v6, CC BY-NC-SA 4.0，非商业用途)
// - 鳄鱼线：SMMA(RMA) 位移均线（下颌/牙齿/嘴唇），保留原始序列供未来位移投影
// - AO / AC 与威廉区域（绿/红/灰）及区域连续计数
// - 三位智者：背离K线（第一智者，ATR 张口过滤）、AO 连三（第二智者加仓挂单）、
//   分形突破（第三智者，牙齿线过滤）
// - 挂单状态机：分形买/卖触发线 + 背离K线触发线（失效撤销整线删除 / 触发保留至触发K线）
// - 交易管理：初始止损 / 反向智者反手 / 牙齿线或反向分形移动退出、加仓标注、
//   交易连线（入场价 → 最新收盘/离场价）
// ==============================================================================

export interface PftBar {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type PftSide = "both" | "long" | "off";
export type PftExitMode = "teeth" | "fractal";

export interface ProfitunityParams {
  jawLen: number; jawOff: number;
  teethLen: number; teethOff: number;
  lipsLen: number; lipsOff: number;
  side: PftSide;
  useWm1: boolean;
  angulation: number;
  useWm2: boolean;
  useWm3: boolean;
  zoneFilter: boolean;
  exitMode: PftExitMode;
}

const TICK = 0.01;

// ---------- 基础序列 ----------
const smaN = (src: (number | null)[], len: number): (number | null)[] => {
  const n = src.length;
  const out: (number | null)[] = new Array(n).fill(null);
  if (len <= 0) return out;
  for (let i = len - 1; i < n; i++) {
    let s = 0;
    let ok = true;
    for (let k = i - len + 1; k <= i; k++) {
      const v = src[k];
      if (v == null) { ok = false; break; }
      s += v;
    }
    if (ok) out[i] = s / len;
  }
  return out;
};

// Wilder 平滑（SMMA），SMA 种子 —— 等价 ta.rma
const rmaArr = (src: number[], len: number): (number | null)[] => {
  const n = src.length;
  const out: (number | null)[] = new Array(n).fill(null);
  if (len <= 0 || n < len) return out;
  let sum = 0;
  for (let i = 0; i < len; i++) sum += src[i];
  let v = sum / len;
  out[len - 1] = v;
  for (let i = len; i < n; i++) {
    v = (v * (len - 1) + src[i]) / len;
    out[i] = v;
  }
  return out;
};

// ---------- 事件与结果 ----------
export interface PftFractalMark { idx: number; dir: 1 | -1; price: number; valid: boolean; }
export interface PftDivMark { idx: number; dir: 1 | -1; anchor: number; squat: boolean; }
export interface PftStopSeg {
  kind: "buy" | "sell" | "wm1buy" | "wm1sell";
  level: number; startIdx: number; endIdx: number; triggered: boolean;
}
export interface PftTradeSeg {
  dir: 1 | -1; startIdx: number; startPrice: number;
  endIdx: number; endPrice: number; open: boolean;
}
export interface PftEntryMark {
  idx: number; dir: 1 | -1; src: "wm1" | "wm3"; anchor: number;
  closedDir: 0 | 1 | -1; closedPct: number | null;
}
export interface PftExitMark { idx: number; dir: 1 | -1; pct: number; anchor: number; }
export interface PftAddMark { idx: number; dir: 1 | -1; src: "wm2" | "wm3"; anchor: number; }

export interface ProfitunityResult {
  jawD: (number | null)[]; teethD: (number | null)[]; lipsD: (number | null)[];
  jawRaw: (number | null)[]; teethRaw: (number | null)[]; lipsRaw: (number | null)[];
  zone: Int8Array;
  fractals: PftFractalMark[];
  divergents: PftDivMark[];
  stopSegs: PftStopSeg[];
  tradeSegs: PftTradeSeg[];
  entries: PftEntryMark[];
  exits: PftExitMark[];
  addOns: PftAddMark[];
  last: {
    zone: number; zoneStreak: number; gatorDir: number;
    aoRising: boolean; acRising: boolean;
    buyStop: number | null; sellStop: number | null;
    position: 0 | 1 | -1; pnlPct: number | null;
    jawD: number | null; teethD: number | null; lipsD: number | null;
  };
}

// ---------- 格式化（对齐 Pine fmtPct / fmtPrice） ----------
export const fmtPftPct = (x: number | null | undefined): string =>
  x == null || !Number.isFinite(x) ? "-" : `${x >= 0 ? "+" : ""}${x.toFixed(2)}%`;

export const fmtPftPrice = (x: number | null | undefined): string =>
  x == null || !Number.isFinite(x) ? "-" : x.toFixed(2);

// ---------- 主计算 ----------
export const computeProfitunity = (
  bars: PftBar[],
  p: ProfitunityParams,
): ProfitunityResult => {
  const empty: ProfitunityResult = {
    jawD: [], teethD: [], lipsD: [],
    jawRaw: [], teethRaw: [], lipsRaw: [],
    zone: new Int8Array(0),
    fractals: [], divergents: [], stopSegs: [], tradeSegs: [],
    entries: [], exits: [], addOns: [],
    last: {
      zone: 0, zoneStreak: 0, gatorDir: 0,
      aoRising: false, acRising: false,
      buyStop: null, sellStop: null,
      position: 0, pnlPct: null,
      jawD: null, teethD: null, lipsD: null,
    },
  };
  const n = bars.length;
  if (n === 0) return empty;

  const hl2: number[] = bars.map((b) => (b.high + b.low) / 2);
  const jawLen = Math.max(1, Math.floor(p.jawLen));
  const teethLen = Math.max(1, Math.floor(p.teethLen));
  const lipsLen = Math.max(1, Math.floor(p.lipsLen));
  const jawOff = Math.max(0, Math.floor(p.jawOff));
  const teethOff = Math.max(0, Math.floor(p.teethOff));
  const lipsOff = Math.max(0, Math.floor(p.lipsOff));

  const jawRaw = rmaArr(hl2, jawLen);
  const teethRaw = rmaArr(hl2, teethLen);
  const lipsRaw = rmaArr(hl2, lipsLen);
  const disp = (a: (number | null)[], off: number): (number | null)[] =>
    a.map((_, i) => (i - off >= 0 ? a[i - off] : null));
  const jawD = disp(jawRaw, jawOff);
  const teethD = disp(teethRaw, teethOff);
  const lipsD = disp(lipsRaw, lipsOff);

  const s5 = smaN(hl2, 5);
  const s34 = smaN(hl2, 34);
  const ao: (number | null)[] = s5.map((v, i) =>
    v != null && s34[i] != null ? v - (s34[i] as number) : null,
  );
  const aoS5 = smaN(ao, 5);
  const ac: (number | null)[] = ao.map((v, i) =>
    v != null && aoS5[i] != null ? v - (aoS5[i] as number) : null,
  );

  // 威廉区域 + 连续计数
  const zone = new Int8Array(n);
  let zoneStreakFinal: number;
  {
    let streak = 0;
    let prevZ = 0;
    for (let i = 0; i < n; i++) {
      const a0 = ao[i], a1 = i > 0 ? ao[i - 1] : null;
      const c0 = ac[i], c1 = i > 0 ? ac[i - 1] : null;
      const ok = a0 != null && a1 != null && c0 != null && c1 != null;
      const z = !ok ? 0
        : a0 > (a1 as number) && c0 > (c1 as number) ? 1
        : a0 < (a1 as number) && c0 < (c1 as number) ? -1 : 0;
      zone[i] = z;
      streak = z !== 0 ? (z === prevZ ? streak + 1 : 1) : 0;
      prevZ = z;
    }
    zoneStreakFinal = streak;
  }

  // 5 根高低锚点（标签摆放）
  const topA: number[] = new Array(n).fill(0);
  const botA: number[] = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = Math.max(0, i - 4); k <= i; k++) {
      if (bars[k].high > hi) hi = bars[k].high;
      if (bars[k].low < lo) lo = bars[k].low;
    }
    topA[i] = hi;
    botA[i] = lo;
  }

  // ATR(14)
  const tr: number[] = bars.map((b, i) =>
    i === 0
      ? b.high - b.low
      : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close)),
  );
  const atrArr = rmaArr(tr, 14);

  const fractals: PftFractalMark[] = [];
  const divergents: PftDivMark[] = [];
  const stopSegs: PftStopSeg[] = [];
  const tradeSegs: PftTradeSeg[] = [];
  const entries: PftEntryMark[] = [];
  const exits: PftExitMark[] = [];
  const addOns: PftAddMark[] = [];

  let lastUpFractal: number | null = null;
  let lastDownFractal: number | null = null;
  let buyStop: number | null = null;
  let buyStopSeg: PftStopSeg | null = null;
  let sellStop: number | null = null;
  let sellStopSeg: PftStopSeg | null = null;
  let wm1Buy: number | null = null;
  let wm1BuyInv: number | null = null;
  let wm1BuySeg: PftStopSeg | null = null;
  let wm1Sell: number | null = null;
  let wm1SellInv: number | null = null;
  let wm1SellSeg: PftStopSeg | null = null;
  let position: 0 | 1 | -1 = 0;
  let entryPrice = 0;
  let initStop: number | null = null;
  let trailActive = false;
  let wm2Stop: number | null = null;
  let curTrade: PftTradeSeg | null = null;
  let aoUp3Prev = false;
  let aoDn3Prev = false;
  let prevMfi: number | null = null;
  let prevVol = 0;

  // 替换旧挂单时整线删除（等价 Pine line.delete）
  const dropSeg = (seg: PftStopSeg | null) => {
    if (!seg) return;
    const ix = stopSegs.indexOf(seg);
    if (ix >= 0) stopSegs.splice(ix, 1);
  };

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const prevLastUp = lastUpFractal;
    const prevLastDown = lastDownFractal;

    // ① 分形（中心 i-2，本根确认）
    let upF = false, dnF = false, upValid = false, dnValid = false;
    if (i >= 4) {
      const h2 = bars[i - 2].high;
      const l2 = bars[i - 2].low;
      upF = h2 > bars[i - 3].high && h2 > bars[i - 4].high && h2 > bars[i - 1].high && h2 > b.high;
      dnF = l2 < bars[i - 3].low && l2 < bars[i - 4].low && l2 < bars[i - 1].low && l2 < b.low;
      const teethAtF = teethD[i - 2];
      upValid = upF && teethAtF != null && h2 > teethAtF;
      dnValid = dnF && teethAtF != null && l2 < teethAtF;
      if (upF) lastUpFractal = h2;
      if (dnF) lastDownFractal = l2;
    }
    if (upF) fractals.push({ idx: i - 2, dir: 1, price: bars[i - 2].high, valid: upValid });
    if (dnF) fractals.push({ idx: i - 2, dir: -1, price: bars[i - 2].low, valid: dnValid });

    // ② AO 连三 / 鳄鱼状态 / 背离K线 / squat
    const a0 = ao[i], a1 = i > 0 ? ao[i - 1] : null, a2 = i > 1 ? ao[i - 2] : null, a3 = i > 2 ? ao[i - 3] : null;
    const aoOk = a0 != null && a1 != null && a2 != null && a3 != null;
    const aoUp3 = aoOk && a0 > (a1 as number) && (a1 as number) > (a2 as number) && (a2 as number) > (a3 as number);
    const aoDn3 = aoOk && a0 < (a1 as number) && (a1 as number) < (a2 as number) && (a2 as number) < (a3 as number);
    const aoUp3New = aoUp3 && !aoUp3Prev;
    const aoDn3New = aoDn3 && !aoDn3Prev;

    const jawV = jawD[i], teethV = teethD[i], lipsV = lipsD[i];
    const gatorDir = jawV != null && teethV != null && lipsV != null
      ? lipsV > teethV && teethV > jawV ? 1 : lipsV < teethV && teethV < jawV ? -1 : 0
      : 0;

    const vol = Number.isFinite(b.volume) ? b.volume : 0;
    const mfi = vol > 0 ? (b.high - b.low) / vol : null;
    const squat = mfi != null && prevMfi != null && mfi < (prevMfi as number) && vol > prevVol;
    prevMfi = mfi;
    prevVol = vol;

    let bullDiv = false;
    let bearDiv = false;
    if (i >= 5) {
      let minL = Infinity;
      let maxH = -Infinity;
      for (let k = i - 5; k < i; k++) {
        if (bars[k].low < minL) minL = bars[k].low;
        if (bars[k].high > maxH) maxH = bars[k].high;
      }
      const atrV = atrArr[i];
      const atrOk = atrV != null && jawV != null && teethV != null && lipsV != null;
      bullDiv =
        b.low < minL && b.close > hl2[i] &&
        a0 != null && a1 != null && a0 < a1 &&
        gatorDir === -1 &&
        atrOk && Math.min(jawV as number, teethV as number, lipsV as number) - b.high >= p.angulation * (atrV as number);
      bearDiv =
        b.high > maxH && b.close < hl2[i] &&
        a0 != null && a1 != null && a0 > a1 &&
        gatorDir === 1 &&
        atrOk && b.low - Math.max(jawV as number, teethV as number, lipsV as number) >= p.angulation * (atrV as number);
    }
    if (bullDiv) divergents.push({ idx: i, dir: 1, anchor: b.low, squat });
    if (bearDiv) divergents.push({ idx: i, dir: -1, anchor: b.high, squat });

    // ③ 挂单状态机（触发按开盘时点的挂单读取；先快照再变更）
    const buyHit = buyStop != null && b.high > buyStop;
    const sellHit = sellStop != null && b.low < sellStop;
    const wm1BuyHit = wm1Buy != null && b.high > wm1Buy;
    const wm1SellHit = wm1Sell != null && b.low < wm1Sell;
    const buyLevel = buyStop;
    const sellLevel = sellStop;
    const wm1BLevel = wm1Buy;
    const wm1SLevel = wm1Sell;

    // 背离K线挂单失效：先穿越另一极值 → 整线删除
    if (wm1Buy != null && !wm1BuyHit && wm1BuyInv != null && b.low < wm1BuyInv) {
      dropSeg(wm1BuySeg);
      wm1Buy = null; wm1BuyInv = null; wm1BuySeg = null;
    }
    if (wm1Sell != null && !wm1SellHit && wm1SellInv != null && b.high > wm1SellInv) {
      dropSeg(wm1SellSeg);
      wm1Sell = null; wm1SellInv = null; wm1SellSeg = null;
    }
    // 触发：挂单清除，触发线保留至触发K线（转实线）
    if (buyHit) { if (buyStopSeg) { buyStopSeg.endIdx = i; buyStopSeg.triggered = true; } buyStop = null; buyStopSeg = null; }
    if (sellHit) { if (sellStopSeg) { sellStopSeg.endIdx = i; sellStopSeg.triggered = true; } sellStop = null; sellStopSeg = null; }
    if (wm1BuyHit) { if (wm1BuySeg) { wm1BuySeg.endIdx = i; wm1BuySeg.triggered = true; } wm1Buy = null; wm1BuyInv = null; wm1BuySeg = null; }
    if (wm1SellHit) { if (wm1SellSeg) { wm1SellSeg.endIdx = i; wm1SellSeg.triggered = true; } wm1Sell = null; wm1SellInv = null; wm1SellSeg = null; }

    // 本K线确认的新挂单（下一根起生效）；替换旧挂单时删除旧线
    if (p.useWm3 && upValid) {
      dropSeg(buyStopSeg);
      buyStop = bars[i - 2].high + TICK;
      buyStopSeg = { kind: "buy", level: buyStop, startIdx: i - 2, endIdx: i, triggered: false };
      stopSegs.push(buyStopSeg);
    }
    if (p.useWm3 && dnValid) {
      dropSeg(sellStopSeg);
      sellStop = bars[i - 2].low - TICK;
      sellStopSeg = { kind: "sell", level: sellStop, startIdx: i - 2, endIdx: i, triggered: false };
      stopSegs.push(sellStopSeg);
    }
    if (p.useWm1 && bullDiv) {
      dropSeg(wm1BuySeg);
      wm1Buy = b.high + TICK;
      wm1BuyInv = b.low;
      wm1BuySeg = { kind: "wm1buy", level: wm1Buy, startIdx: i, endIdx: i, triggered: false };
      stopSegs.push(wm1BuySeg);
    }
    if (p.useWm1 && bearDiv) {
      dropSeg(wm1SellSeg);
      wm1Sell = b.low - TICK;
      wm1SellInv = b.high;
      wm1SellSeg = { kind: "wm1sell", level: wm1Sell, startIdx: i, endIdx: i, triggered: false };
      stopSegs.push(wm1SellSeg);
    }
    if (buyStopSeg) buyStopSeg.endIdx = i;
    if (sellStopSeg) sellStopSeg.endIdx = i;
    if (wm1BuySeg) wm1BuySeg.endIdx = i;
    if (wm1SellSeg) wm1SellSeg.endIdx = i;

    // ④ 交易管理
    let anyExit = false;
    let reversal = false;
    let exitPct: number | null = null;
    const wasPos = position;
    const allowLong = p.side !== "off";
    const allowShort = p.side === "both";
    const longOk = !p.zoneFilter || zone[i] !== -1;
    const shortOk = !p.zoneFilter || zone[i] !== 1;
    const longTrig = allowLong && longOk && ((p.useWm1 && wm1BuyHit) || (p.useWm3 && buyHit));
    const shortTrig = allowShort && shortOk && ((p.useWm1 && wm1SellHit) || (p.useWm3 && sellHit));
    const teethNow = teethD[i];

    const doExit = (price: number, rev: boolean) => {
      const dir = position as 1 | -1;
      const pct = dir * ((price - entryPrice) / entryPrice) * 100;
      anyExit = true;
      reversal = rev;
      exitPct = pct;
      exits.push({ idx: i, dir, pct, anchor: dir === 1 ? topA[i] : botA[i] });
      if (curTrade) {
        curTrade.endIdx = i;
        curTrade.endPrice = price;
        curTrade.open = false;
        curTrade = null;
      }
      position = 0;
    };

    if (position === 1) {
      trailActive = trailActive || (teethNow != null && b.close > teethNow);
      if (initStop != null && b.low <= initStop) {
        doExit(Math.min(b.open, initStop), false);
      } else if (shortTrig) {
        doExit(Math.min(b.open, wm1SellHit ? (wm1SLevel as number) : (sellLevel as number)), true);
      } else if (p.exitMode === "teeth" && trailActive && teethNow != null && b.close < teethNow) {
        doExit(b.close, false);
      } else if (p.exitMode === "fractal" && prevLastDown != null && b.low < prevLastDown) {
        doExit(Math.min(b.open, prevLastDown), false);
      }
    } else if (position === -1) {
      trailActive = trailActive || (teethNow != null && b.close < teethNow);
      if (initStop != null && b.high >= initStop) {
        doExit(Math.max(b.open, initStop), false);
      } else if (longTrig) {
        doExit(Math.max(b.open, wm1BuyHit ? (wm1BLevel as number) : (buyLevel as number)), true);
      } else if (p.exitMode === "teeth" && trailActive && teethNow != null && b.close > teethNow) {
        doExit(b.close, false);
      } else if (p.exitMode === "fractal" && prevLastUp != null && b.high > prevLastUp) {
        doExit(Math.max(b.open, prevLastUp), false);
      }
    }

    // 第二智者（AO 连三）加仓挂单的布防与触发
    let wm2Hit = false;
    if (position === 1 && wm2Stop != null) {
      if (b.high > wm2Stop) { wm2Hit = true; wm2Stop = null; }
      else if (a0 != null && a1 != null && a0 < a1) wm2Stop = null;
    } else if (position === -1 && wm2Stop != null) {
      if (b.low < wm2Stop) { wm2Hit = true; wm2Stop = null; }
      else if (a0 != null && a1 != null && a0 > a1) wm2Stop = null;
    }
    if (position === 0) wm2Stop = null;
    if (p.useWm2 && position === 1 && aoUp3New && wm2Stop == null && !wm2Hit) wm2Stop = b.high + TICK;
    if (p.useWm2 && position === -1 && aoDn3New && wm2Stop == null && !wm2Hit) wm2Stop = b.low - TICK;
    const addOn =
      (position === 1 && ((p.useWm3 && buyHit) || wm2Hit)) ||
      (position === -1 && ((p.useWm3 && sellHit) || wm2Hit));
    if (addOn && position !== 0) {
      addOns.push({
        idx: i,
        dir: position as 1 | -1,
        src: wm2Hit ? "wm2" : "wm3",
        anchor: position === 1 ? b.low : b.high,
      });
    }

    // 入场（仅空仓；同根反手需满足 reversal 条件）
    if (position === 0 && longTrig && (!anyExit || (reversal && wasPos === -1))) {
      const src: "wm1" | "wm3" = p.useWm1 && wm1BuyHit ? "wm1" : "wm3";
      const lvl = src === "wm1" ? (wm1BLevel as number) : (buyLevel as number);
      entryPrice = Math.max(b.open, lvl);
      const st = src === "wm1" ? wm1BuyInv : lastDownFractal;
      initStop = st != null && st < entryPrice ? st : null;
      trailActive = teethNow != null && b.close > teethNow;
      position = 1;
      entries.push({
        idx: i, dir: 1, src, anchor: botA[i],
        closedDir: anyExit ? (wasPos as 1 | -1) : 0,
        closedPct: anyExit ? exitPct : null,
      });
      curTrade = { dir: 1, startIdx: i, startPrice: entryPrice, endIdx: i, endPrice: b.close, open: true };
      tradeSegs.push(curTrade);
    } else if (position === 0 && shortTrig && (!anyExit || (reversal && wasPos === 1))) {
      const src: "wm1" | "wm3" = p.useWm1 && wm1SellHit ? "wm1" : "wm3";
      const lvl = src === "wm1" ? (wm1SLevel as number) : (sellLevel as number);
      entryPrice = Math.min(b.open, lvl);
      const st = src === "wm1" ? wm1SellInv : lastUpFractal;
      initStop = st != null && st > entryPrice ? st : null;
      trailActive = teethNow != null && b.close < teethNow;
      position = -1;
      entries.push({
        idx: i, dir: -1, src, anchor: topA[i],
        closedDir: anyExit ? (wasPos as 1 | -1) : 0,
        closedPct: anyExit ? exitPct : null,
      });
      curTrade = { dir: -1, startIdx: i, startPrice: entryPrice, endIdx: i, endPrice: b.close, open: true };
      tradeSegs.push(curTrade);
    }
    if (position !== 0 && curTrade && curTrade.open && !anyExit) {
      curTrade.endIdx = i;
      curTrade.endPrice = b.close;
    }

    aoUp3Prev = aoUp3;
    aoDn3Prev = aoDn3;
  }

  // 末态（面板 / 图例）
  const L = n - 1;
  const jawL = jawD[L], teethL = teethD[L], lipsL = lipsD[L];
  const gatorDirL = jawL != null && teethL != null && lipsL != null
    ? lipsL > teethL && teethL > jawL ? 1 : lipsL < teethL && teethL < jawL ? -1 : 0
    : 0;
  const a0L = ao[L], a1L = L > 0 ? ao[L - 1] : null;
  const c0L = ac[L], c1L = L > 0 ? ac[L - 1] : null;
  const aoRising = a0L != null && a1L != null && a0L > a1L;
  const acRising = c0L != null && c1L != null && c0L > c1L;
  const bsLive = wm1Buy != null ? (buyStop != null ? Math.min(buyStop, wm1Buy) : wm1Buy) : buyStop;
  const ssLive = wm1Sell != null ? (sellStop != null ? Math.max(sellStop, wm1Sell) : wm1Sell) : sellStop;
  const closeL = bars[L].close;
  const pnl = position === 1 ? ((closeL - entryPrice) / entryPrice) * 100
    : position === -1 ? ((entryPrice - closeL) / entryPrice) * 100
    : null;

  return {
    jawD, teethD, lipsD, jawRaw, teethRaw, lipsRaw,
    zone,
    fractals, divergents, stopSegs, tradeSegs, entries, exits, addOns,
    last: {
      zone: zone[L], zoneStreak: zoneStreakFinal, gatorDir: gatorDirL,
      aoRising, acRising,
      buyStop: bsLive, sellStop: ssLive,
      position, pnlPct: pnl,
      jawD: jawL, teethD: teethL, lipsD: lipsL,
    },
  };
};
