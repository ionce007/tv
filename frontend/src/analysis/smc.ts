// ==============================================================================
// 文件名: src/analysis/smc.ts
// 功能说明: Smart Money Concepts —— LuxAlgo SMC (Pine v6, smc.txt) 忠实 TS 移植
//   原则: 逐 bar 状态机，执行顺序与 Pine 主块一一对应；计算恒全量执行，
//         显隐/数量/Mode/样式均在渲染层过滤。仅需 OHLC，不经后端。
// ==============================================================================

export interface SmcBar { time: number; open: number; high: number; low: number; close: number }

/** 仅含影响算法本体的参数（纯显隐/样式项在渲染层读取 indicatorParams） */
export interface SmcComputeParams {
  swingsLength: number;         // Swing leg 长度（默认 50，≥10）
  confluenceFilter: boolean;    // 内部结构 Confluence Filter（默认 false）
  obFilter: "atr" | "cmr";      // OB 波动过滤：'Atr' | 'Cumulative Mean Range'
  obMitigation: "close" | "hl"; // OB Mitigation：'Close' | 'High/Low'
  eqLength: number;             // EQH/EQL 确认长度（默认 3，≥1）
  eqThreshold: number;          // EQH/EQL 阈值（0~0.5，默认 0.1）
  fvgAutoThreshold: boolean;    // FVG Auto Threshold（默认 true）
}

export interface SmcStructure { kind: "BOS" | "CHoCH"; dir: "bull" | "bear"; internal: boolean; startIdx: number; endIdx: number; level: number }
export interface SmcSwingPoint { idx: number; price: number; text: "HH" | "HL" | "LH" | "LL" }
export interface SmcOrderBlock { dir: "bull" | "bear"; top: number; bottom: number; startIdx: number } // 延伸至最新 bar
export interface SmcEqualHL { kind: "EQH" | "EQL"; idx1: number; price1: number; idx2: number; price2: number }
export interface SmcFVG { dir: "bull" | "bear"; top: number; bottom: number; startIdx: number }        // 渲染右沿 = startIdx + smc_fvg_extend
export interface SmcTrailing { topIdx: number; top: number; bottomIdx: number; bottom: number; topStrong: boolean; bottomStrong: boolean }
export interface SmcZone { kind: "Premium" | "Equilibrium" | "Discount"; top: number; bottom: number; startIdx: number }
export interface SmcMtfLevel { highIdx: number; high: number; lowIdx: number; low: number }
export interface SmcMtfLevels { daily: SmcMtfLevel | null; weekly: SmcMtfLevel | null; monthly: SmcMtfLevel | null }
export interface SmcResult {
  structures: SmcStructure[];
  swingPoints: SmcSwingPoint[];
  internalOBs: SmcOrderBlock[];  // 新→旧，渲染取前 N
  swingOBs: SmcOrderBlock[];     // 新→旧，渲染取前 N
  equalHLs: SmcEqualHL[];
  fvgs: SmcFVG[];
  trailing: SmcTrailing | null;
  zones: SmcZone[];
  candleBias: Int8Array;         // 每 bar 内部趋势（-1/0/1），Color Candles 用
}

interface LegState { size: number; leg: number; prev: number }
interface PivotState { level: number | null; lastLevel: number | null; crossed: boolean; idx: number }
const newPivot = (): PivotState => ({ level: null, lastLevel: null, crossed: false, idx: -1 });

export function computeSMC(bars: SmcBar[], p: SmcComputeParams): SmcResult {
  const n = bars.length;
  const empty: SmcResult = { structures: [], swingPoints: [], internalOBs: [], swingOBs: [], equalHLs: [], fvgs: [], trailing: null, zones: [], candleBias: new Int8Array(0) };
  if (n < 3) return empty;

  const open = new Float64Array(n), high = new Float64Array(n), low = new Float64Array(n), close = new Float64Array(n);
  for (let i = 0; i < n; i++) { open[i] = bars[i].open; high[i] = bars[i].high; low[i] = bars[i].low; close[i] = bars[i].close; }

  // ---- TR / ATR(200)（Pine ta.atr = RMA，种子=前200根SMA，未就绪=NaN）----
  const tr = new Float64Array(n);
  for (let i = 0; i < n; i++)
    tr[i] = i === 0 ? high[i] - low[i]
      : Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
  const atr200 = new Float64Array(n).fill(NaN);
  { let sum = 0;
    for (let i = 0; i < n; i++) {
      if (i < 199) { sum += tr[i]; continue; }
      if (i === 199) { sum += tr[i]; atr200[i] = sum / 200; }
      else atr200[i] = (atr200[i - 1] * 199 + tr[i]) / 200;
    } }

  // ---- parsed 高低（OB 波动过滤：振幅≥2×volMeasure 的 bar 高低互换；Pine parsedHigh/parsedLow）----
  const parsedHigh = new Float64Array(n), parsedLow = new Float64Array(n);
  { let cumTR = 0;
    for (let i = 0; i < n; i++) {
      cumTR += tr[i];
      const vm = p.obFilter === "atr" ? atr200[i] : (i >= 1 ? cumTR / i : NaN); // CMR: ta.cum(ta.tr)/bar_index
      const hv = Number.isFinite(vm) && high[i] - low[i] >= 2 * vm;
      parsedHigh[i] = hv ? low[i] : high[i];
      parsedLow[i] = hv ? high[i] : low[i];
    } }

  // ---- leg 状态机（Pine leg(size)：每个调用点独立实例，初值=0 空头腿）----
  const legS: LegState = { size: Math.max(10, Math.round(p.swingsLength)), leg: 0, prev: 0 };
  const legI: LegState = { size: 5, leg: 0, prev: 0 };
  const legE: LegState = { size: Math.max(1, Math.round(p.eqLength)), leg: 0, prev: 0 };
  const stepLeg = (st: LegState, i: number): boolean => {
    st.prev = st.leg;
    if (i < st.size) return false;                 // high[size] 尚不存在
    let hMax = -Infinity, lMin = Infinity;
    for (let k = i - st.size + 1; k <= i; k++) {   // ta.highest/lowest(size)：含当前 bar 的窗口
      if (high[k] > hMax) hMax = high[k];
      if (low[k] < lMin) lMin = low[k];
    }
    if (high[i - st.size] > hMax) st.leg = 0;      // 新摆动高 → 空头腿
    else if (low[i - st.size] < lMin) st.leg = 1;  // 新摆动低 → 多头腿
    return st.leg !== st.prev;
  };

  const swingHigh = newPivot(), swingLow = newPivot();
  const internalHigh = newPivot(), internalLow = newPivot();
  const equalHigh = newPivot(), equalLow = newPivot();
  let swingTrend = 0, internalTrend = 0;           // 1 多 / -1 空 / 0 初始

  // trailing 极值（Strong/Weak + PD 区）；NaN=未初始化（首个 swing 枢轴才落值，与 Pine 一致）
  const trailing = { top: NaN, bottom: NaN, topIdx: -1, bottomIdx: -1, barIdx: -1 };

  const internalOBs: SmcOrderBlock[] = [], swingOBs: SmcOrderBlock[] = [];
  interface Fvg extends SmcFVG { mitBelow: number; mitAbove: number }
  const fvgList: Fvg[] = [];

  const structures: SmcStructure[] = [], swingPoints: SmcSwingPoint[] = [], equalHLs: SmcEqualHL[] = [];
  const candleBias = new Int8Array(n);
  let cumAbsBDP = 0;
  // 上一 bar 收盘时的枢轴 level（Pine crossover 的 level[1] 语义）
  let pSH = NaN, pSL = NaN, pIH = NaN, pIL = NaN;

  const storeOB = (arr: SmcOrderBlock[], startIdx: number, endIdx: number, dir: "bull" | "bear") => {
    let best = -1;
    if (dir === "bear") { let mx = -Infinity; for (let k = startIdx; k < endIdx; k++) if (parsedHigh[k] > mx) { mx = parsedHigh[k]; best = k; } }
    else { let mn = Infinity; for (let k = startIdx; k < endIdx; k++) if (parsedLow[k] < mn) { mn = parsedLow[k]; best = k; } }
    if (best < 0) return;
    arr.unshift({ dir, top: parsedHigh[best], bottom: parsedLow[best], startIdx: best });
    if (arr.length >= 100) arr.pop();              // Pine: size≥100 先 pop 再 unshift
  };

  for (let i = 0; i < n; i++) {
    candleBias[i] = internalTrend;                 // Pine candleColor 在主块顶部求值（=上bar收盘趋势态）

    // ① updateTrailingExtremes（棘轮；枢轴稍后可能重置）
    if (!Number.isNaN(trailing.top) && high[i] > trailing.top) { trailing.top = high[i]; trailing.topIdx = i; }
    if (!Number.isNaN(trailing.bottom) && low[i] < trailing.bottom) { trailing.bottom = low[i]; trailing.bottomIdx = i; }

    // ② Swing 枢轴（getCurrentStructure(swingsLength,false,false)）
    if (stepLeg(legS, i)) {
      const pi = i - legS.size;
      if (legS.leg === 1) {
        swingLow.lastLevel = swingLow.level; swingLow.level = low[pi];
        swingLow.crossed = false; swingLow.idx = pi;
        trailing.bottom = swingLow.level; trailing.barIdx = pi; trailing.bottomIdx = pi;   // 重置（非棘轮）
        swingPoints.push({ idx: pi, price: swingLow.level, text: swingLow.lastLevel != null && swingLow.level < swingLow.lastLevel ? "LL" : "HL" });
      } else {
        swingHigh.lastLevel = swingHigh.level; swingHigh.level = high[pi];
        swingHigh.crossed = false; swingHigh.idx = pi;
        trailing.top = swingHigh.level; trailing.barIdx = pi; trailing.topIdx = pi;
        swingPoints.push({ idx: pi, price: swingHigh.level, text: swingHigh.lastLevel != null && swingHigh.level > swingHigh.lastLevel ? "HH" : "LH" });
      }
    }

    // ③ Internal 枢轴（getCurrentStructure(5,false,true)：无 trailing、无标签）
    if (stepLeg(legI, i)) {
      const pi = i - legI.size;
      if (legI.leg === 1) { internalLow.lastLevel = internalLow.level; internalLow.level = low[pi]; internalLow.crossed = false; internalLow.idx = pi; }
      else { internalHigh.lastLevel = internalHigh.level; internalHigh.level = high[pi]; internalHigh.crossed = false; internalHigh.idx = pi; }
    }

    // ④ EQH/EQL（getCurrentStructure(eqLength,true)：阈值恒用 ATR(200)）
    if (stepLeg(legE, i)) {
      const pi = i - legE.size, atr = atr200[i];
      if (legE.leg === 1) {
        if (equalLow.level != null && Number.isFinite(atr) && Math.abs(equalLow.level - low[pi]) < p.eqThreshold * atr)
          equalHLs.push({ kind: "EQL", idx1: equalLow.idx, price1: equalLow.level, idx2: pi, price2: low[pi] });
        equalLow.lastLevel = equalLow.level; equalLow.level = low[pi]; equalLow.crossed = false; equalLow.idx = pi;
      } else {
        if (equalHigh.level != null && Number.isFinite(atr) && Math.abs(equalHigh.level - high[pi]) < p.eqThreshold * atr)
          equalHLs.push({ kind: "EQH", idx1: equalHigh.idx, price1: equalHigh.level, idx2: pi, price2: high[pi] });
        equalHigh.lastLevel = equalHigh.level; equalHigh.level = high[pi]; equalHigh.crossed = false; equalHigh.idx = pi;
      }
    }

    // ⑤ displayStructure(internal=true)（虚线；Confluence + level≠swing 附加条件）
    { let bullBar = true, bearBar = true;
      if (p.confluenceFilter) {
        const uw = high[i] - Math.max(close[i], open[i]), lw = Math.min(close[i], open[i]) - low[i];
        bullBar = uw > lw; bearBar = uw < lw;
      }
      const lh = internalHigh.level;
      if (i > 0 && lh != null && !internalHigh.crossed && close[i] > lh && close[i - 1] <= pIH
          && swingHigh.level != null && lh !== swingHigh.level && bullBar) {
        structures.push({ kind: internalTrend === -1 ? "CHoCH" : "BOS", dir: "bull", internal: true, startIdx: internalHigh.idx, endIdx: i, level: lh });
        internalTrend = 1; internalHigh.crossed = true;
        storeOB(internalOBs, internalHigh.idx, i, "bull");
      }
      const ll = internalLow.level;
      if (i > 0 && ll != null && !internalLow.crossed && close[i] < ll && close[i - 1] >= pIL
          && swingLow.level != null && ll !== swingLow.level && bearBar) {
        structures.push({ kind: internalTrend === 1 ? "CHoCH" : "BOS", dir: "bear", internal: true, startIdx: internalLow.idx, endIdx: i, level: ll });
        internalTrend = -1; internalLow.crossed = true;
        storeOB(internalOBs, internalLow.idx, i, "bear");
      }
    }

    // ⑥ displayStructure(swing)（实线；无附加条件）
    { const lh = swingHigh.level;
      if (i > 0 && lh != null && !swingHigh.crossed && close[i] > lh && close[i - 1] <= pSH) {
        structures.push({ kind: swingTrend === -1 ? "CHoCH" : "BOS", dir: "bull", internal: false, startIdx: swingHigh.idx, endIdx: i, level: lh });
        swingTrend = 1; swingHigh.crossed = true;
        storeOB(swingOBs, swingHigh.idx, i, "bull");
      }
      const ll = swingLow.level;
      if (i > 0 && ll != null && !swingLow.crossed && close[i] < ll && close[i - 1] >= pSL) {
        structures.push({ kind: swingTrend === 1 ? "CHoCH" : "BOS", dir: "bear", internal: false, startIdx: swingLow.idx, endIdx: i, level: ll });
        swingTrend = -1; swingLow.crossed = true;
        storeOB(swingOBs, swingLow.idx, i, "bear");
      }
    }

    // ⑦ deleteOrderBlocks（Mitigation：Close 或 High/Low 触及对侧即删）
    { const mBull = p.obMitigation === "close" ? close[i] : low[i];
      const mBear = p.obMitigation === "close" ? close[i] : high[i];
      for (const arr of [internalOBs, swingOBs])
        for (let k = arr.length - 1; k >= 0; k--) {
          const ob = arr[k];
          if ((ob.dir === "bear" && mBear > ob.top) || (ob.dir === "bull" && mBull < ob.bottom)) arr.splice(k, 1);
        } }

    // ⑧ FVG：先 delete 再 create（回补不对称是 Pine 原样：bull=全穿越删，bear=触及创建bar高点删）
    for (let k = fvgList.length - 1; k >= 0; k--) {
      const f = fvgList[k];
      if (f.dir === "bull" ? low[i] < f.mitBelow : high[i] > f.mitAbove) fvgList.splice(k, 1);
    }
    if (i >= 2) {
      const lc = close[i - 1], lo = open[i - 1];
      const bdp = (lc - lo) / (lo * 100);          // Pine 原式
      cumAbsBDP += Math.abs(bdp);                  // ta.cum 恒累加
      const threshold = p.fvgAutoThreshold ? (cumAbsBDP / i) * 2 : 0;  // /bar_index
      if (low[i] > high[i - 2] && lc > high[i - 2] && bdp > threshold)
        fvgList.unshift({ dir: "bull", top: low[i], bottom: high[i - 2], startIdx: i - 1, mitBelow: high[i - 2], mitAbove: NaN });
      if (high[i] < low[i - 2] && lc < low[i - 2] && -bdp > threshold)
        fvgList.unshift({ dir: "bear", top: low[i - 2], bottom: high[i], startIdx: i - 1, mitBelow: NaN, mitAbove: high[i] });
    }

    // ⑨ 快照（下一 bar crossover 的 level[1]）
    pSH = swingHigh.level ?? NaN; pSL = swingLow.level ?? NaN;
    pIH = internalHigh.level ?? NaN; pIL = internalLow.level ?? NaN;
  }

  // ---- 末根最终态（Pine 仅在最后 bar 绘制）----
  const trailingOut: SmcTrailing | null =
    Number.isFinite(trailing.top) && Number.isFinite(trailing.bottom)
      ? { topIdx: trailing.topIdx, top: trailing.top, bottomIdx: trailing.bottomIdx, bottom: trailing.bottom,
          topStrong: swingTrend === -1, bottomStrong: swingTrend === 1 } : null;
  const zones: SmcZone[] = [];
  if (trailingOut && trailing.barIdx >= 0) {
    const t = trailing.top, b = trailing.bottom;
    zones.push({ kind: "Premium", top: t, bottom: 0.95 * t + 0.05 * b, startIdx: trailing.barIdx });
    zones.push({ kind: "Equilibrium", top: 0.525 * t + 0.475 * b, bottom: 0.525 * b + 0.475 * t, startIdx: trailing.barIdx });
    zones.push({ kind: "Discount", top: 0.95 * b + 0.05 * t, bottom: b, startIdx: trailing.barIdx });
  }
  return { structures, swingPoints, internalOBs, swingOBs, equalHLs, fvgs: fvgList, trailing: trailingOut, zones, candleBias };
}

// ---- Mode=Present：每个绘制调用点只保留最新对象（Pine var line/label 覆盖语义）----
export function applyPresentMode(r: SmcResult): SmcResult {
  const last = <T>(arr: T[], f: (x: T) => boolean): T | null => {
    for (let i = arr.length - 1; i >= 0; i--) if (f(arr[i])) return arr[i]; return null;
  };
  const pick = <T>(arr: (T | null)[]): T[] => arr.filter((x): x is T => x !== null);
  return {
    ...r,
    structures: pick([
      last(r.structures, s => s.internal && s.dir === "bull"),
      last(r.structures, s => s.internal && s.dir === "bear"),
      last(r.structures, s => !s.internal && s.dir === "bull"),
      last(r.structures, s => !s.internal && s.dir === "bear"),
    ]),
    swingPoints: pick([
      last(r.swingPoints, x => x.text === "HL" || x.text === "LL"),
      last(r.swingPoints, x => x.text === "HH" || x.text === "LH"),
    ]),
    equalHLs: pick([
      last(r.equalHLs, x => x.kind === "EQL"),
      last(r.equalHLs, x => x.kind === "EQH"),
    ]),
  };
}

// ---- Highs & Lows MTF：上一已完成周期的高/低（仅最终态，与 Pine 末根绘制一致）----
export function computeMtfLevels(bars: SmcBar[]): SmcMtfLevels {
  const n = bars.length;
  if (n === 0) return { daily: null, weekly: null, monthly: null };
  const ms = (t: number) => (t > 1e11 ? t : t * 1000);
  const mkey = (t: number) => { const d = new Date(ms(t)); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
  const wkey = (t: number) => { // ISO 周（以周四定年）
    const d = new Date(ms(t));
    const dd = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const off = (dd.getUTCDay() + 6) % 7;
    dd.setUTCDate(dd.getUTCDate() - off + 3);
    const ft = new Date(Date.UTC(dd.getUTCFullYear(), 0, 4));
    const fo = (ft.getUTCDay() + 6) % 7;
    ft.setUTCDate(ft.getUTCDate() - fo + 3);
    return dd.getUTCFullYear() * 53 + Math.round((dd.getTime() - ft.getTime()) / 6048e5);
  };
  const prevPeriod = (key: (t: number) => number): SmcMtfLevel | null => {
    let i = n - 1;
    const cur = key(bars[i].time);
    while (i >= 0 && key(bars[i].time) === cur) i--;   // 跳过当前进行中周期
    if (i < 0) return null;
    const prev = key(bars[i].time);
    let hi = -Infinity, lo = Infinity, hiIdx = -1, loIdx = -1;
    while (i >= 0 && key(bars[i].time) === prev) {
      if (bars[i].high > hi) { hi = bars[i].high; hiIdx = i; }
      if (bars[i].low < lo) { lo = bars[i].low; loIdx = i; }
      i--;
    }
    return hiIdx < 0 ? null : { highIdx: hiIdx, high: hi, lowIdx: loIdx, low: lo };
  };
  // Daily: 前一已完成交易日高/低（日内 = 上一交易日；日线 = 昨日）与 weekly/monthly 同款 prevPeriod
  const dkey = (t: number) => Math.floor(ms(t) / 864e5);  // UTC 日桶（ms() 兼容秒/毫秒）
  return {
    daily: prevPeriod(dkey),
    weekly: prevPeriod(wkey),
    monthly: prevPeriod(mkey),
  };
}
