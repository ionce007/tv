// src/analysis/liquidityFlow.ts
// ==============================================================================
// Liquidity Structure & Order Flow（流动性结构与订单流）—— 纯前端计算
// 移植自 LuxAlgo "Liquidity Structure & Order Flow" (Pine v6, CC BY-NC-SA 4.0)
// - 150 bins 量能分布（近期量加权可选）+ 中心加权平滑（1/(1+|s|)）
// - POC / 最宽真空区 Void / 价值区 VAH-VAL / 上下半区占比 / Mass Skew
// - Delta 双数据源：逐笔成交聚合（tickAgg 命中且窗口覆盖率≥50%）优先，
//   否则日K线估算（close>open ? +vol : -vol）；EMA(len) 平滑后按 bin 归集
// - 累积平滑曲线坐标（spine 向未来延伸，宽度按 maxCum 自适应）
// - 异常量气泡：Z-Score + RVOL 双过滤，三车道防重叠布局
// ==============================================================================

export const LQD_BINS = 150;

export interface LqdBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type LqdDataSource = "tick" | "kline";

export interface LqdParams {
  lookback: number;
  weighted: boolean;
  vaPercent: number;
  smoothing: number;
  curveResolution: number;
  curvesOffset: number;
  deltaEmaLen: number;
  volThreshold: number;
}

export interface LqdBubble {
  x: number;
  dir: 1 | -1;
  y: number;
  lineY1: number;
  sizeIdx: number;
  alpha: number;
  glow: boolean;
  text: string;
}

export interface LqdResult {
  hasData: boolean;
  dataSource: LqdDataSource;
  startIdx: number;
  endIdx: number;
  highs: number;
  lows: number;
  mid: number;
  binStep: number;
  smoothBins: number[];
  pocIdx: number;
  pocPrice: number;
  hasVoid: boolean;
  voidTop: number;
  voidBot: number;
  voidMid: number;
  vah: number;
  val: number;
  upperVolTotal: number;
  lowerVolTotal: number;
  totalVol: number;
  deltaAgg: number;
  skewRatio: number;
  distToPoc: number;
  rangeLoc: number;
  dProfile: number[];
  maxD: number;
  curveX: number[];
  bubbles: LqdBubble[];
}

// ---------- 基础序列 ----------
const emaArr = (src: number[], len: number): number[] => {
  const n = src.length;
  const out = new Array(n).fill(0);
  if (n === 0 || len <= 0) return out;
  const k = 2 / (len + 1);
  out[0] = src[0];
  for (let i = 1; i < n; i++) out[i] = src[i] * k + out[i - 1] * (1 - k);
  return out;
};

const smaStd = (
  src: number[],
  len: number,
): { ma: (number | null)[]; sd: (number | null)[] } => {
  const n = src.length;
  const ma: (number | null)[] = new Array(n).fill(null);
  const sd: (number | null)[] = new Array(n).fill(null);
  if (len <= 1 || n < len) return { ma, sd };
  let s = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    s += src[i];
    s2 += src[i] * src[i];
    if (i >= len) {
      s -= src[i - len];
      s2 -= src[i - len] * src[i - len];
    }
    if (i >= len - 1) {
      const m = s / len;
      ma[i] = m;
      const varr = Math.max(0, s2 / len - m * m);
      sd[i] = Math.sqrt(varr);
    }
  }
  return { ma, sd };
};

// ---------- 主计算 ----------
export const computeLiquidityFlow = (
  bars: LqdBar[],
  p: LqdParams,
  tickAgg: Map<string, { buy: number; sell: number }> | null,
): LqdResult => {
  const empty: LqdResult = {
    hasData: false,
    dataSource: "kline",
    startIdx: 0, endIdx: 0,
    highs: 0, lows: 0, mid: 0, binStep: 0,
    smoothBins: [], pocIdx: 0, pocPrice: 0,
    hasVoid: false, voidTop: 0, voidBot: 0, voidMid: 0,
    vah: 0, val: 0,
    upperVolTotal: 0, lowerVolTotal: 0, totalVol: 0,
    deltaAgg: 0, skewRatio: 0, distToPoc: 0, rangeLoc: 0,
    dProfile: [], maxD: 0, curveX: [], bubbles: [],
  };
  const n = bars.length;
  if (n < 5) return empty;
  const endIdx = n - 1;
  const startIdx = Math.max(0, endIdx - (Math.max(50, Math.floor(p.lookback)) - 1));
  const windowLen = endIdx - startIdx + 1;

  // ① 窗口高低
  let highs = -Infinity;
  let lows = Infinity;
  for (let i = startIdx; i <= endIdx; i++) {
    if (bars[i].high > highs) highs = bars[i].high;
    if (bars[i].low < lows) lows = bars[i].low;
  }
  const priceRange = highs - lows;
  if (!(priceRange > 0)) return empty;
  const mid = (highs + lows) / 2;
  const binStep = priceRange / LQD_BINS;

  // ② Delta 数据源判定：逐笔覆盖窗口 ≥50% 才启用
  let tickHits = 0;
  if (tickAgg) {
    for (let i = startIdx; i <= endIdx; i++) {
      if (tickAgg.has(bars[i].date)) tickHits++;
    }
  }
  const useTick = tickAgg != null && windowLen > 0 && tickHits / windowLen >= 0.5;
  const dataSource: LqdDataSource = useTick ? "tick" : "kline";

  // ③ 全量逐 bar Delta（有逐笔用逐笔，缺失日期回落K线）→ EMA 平滑
  const rawDelta: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const t = useTick && tickAgg ? tickAgg.get(b.date) : undefined;
    rawDelta[i] = t
      ? t.buy - t.sell
      : b.close > b.open ? b.volume : b.close < b.open ? -b.volume : 0;
  }
  const smoothDelta = emaArr(rawDelta, Math.max(1, Math.floor(p.deltaEmaLen)));

  // ④ 分布归集
  const rawBins = new Array<number>(LQD_BINS).fill(0);
  const dProfile = new Array<number>(LQD_BINS).fill(0);
  let buyAgg = 0;
  let sellAgg = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const b = bars[i];
    const d = endIdx - i;
    const w = p.weighted ? Math.max(0, 1 - d / Math.max(50, Math.floor(p.lookback))) : 1;
    const v = (Number.isFinite(b.volume) ? b.volume : 0) * w;
    const t = useTick && tickAgg ? tickAgg.get(b.date) : undefined;
    if (t) {
      buyAgg += t.buy;
      sellAgg += t.sell;
    } else {
      if (b.close > b.open) buyAgg += b.volume;
      else if (b.close < b.open) sellAgg += b.volume;
    }
    const bi = Math.min(
      LQD_BINS - 1,
      Math.max(0, Math.floor((b.close - lows) / binStep)),
    );
    rawBins[bi] += v;
    dProfile[bi] += smoothDelta[i];
  }
  const totalVol = rawBins.reduce((a, b) => a + b, 0);
  if (!(totalVol > 0)) return empty;

  // ⑤ 平滑（中心加权）
  const sm = Math.max(0, Math.floor(p.smoothing));
  const smoothBins = new Array<number>(LQD_BINS).fill(0);
  for (let k = 0; k < LQD_BINS; k++) {
    let sum = 0;
    let wSum = 0;
    for (let s = -sm; s <= sm; s++) {
      const idx = k + s;
      if (idx >= 0 && idx < LQD_BINS) {
        const sw = 1 / (1 + Math.abs(s));
        sum += rawBins[idx] * sw;
        wSum += sw;
      }
    }
    smoothBins[k] = wSum > 0 ? sum / wSum : 0;
  }
  const maxVol = Math.max(...smoothBins);
  if (!(maxVol > 0)) return empty;
  const pocIdx = smoothBins.indexOf(maxVol);
  const pocPrice = lows + binStep * pocIdx + binStep / 2;

  // ⑥ 最宽真空区
  const vThres = maxVol * 0.15;
  let lVoidStart = 0;
  let lVoidEnd = 0;
  let cVoidStart = -1;
  let mVoidLen = 0;
  for (let k = 0; k < LQD_BINS; k++) {
    if (smoothBins[k] < vThres) {
      if (cVoidStart === -1) cVoidStart = k;
      const len = k - cVoidStart + 1;
      if (len > mVoidLen) {
        mVoidLen = len;
        lVoidStart = cVoidStart;
        lVoidEnd = k;
      }
    } else {
      cVoidStart = -1;
    }
  }
  const hasVoid = mVoidLen > 0;
  const voidTop = lows + (lVoidEnd + 1) * binStep;
  const voidBot = lows + lVoidStart * binStep;
  const voidMid = (voidTop + voidBot) / 2;

  // ⑦ 价值区（从 POC 向两侧贪心扩展）
  const vaTarget = totalVol * (p.vaPercent / 100);
  let curVaVol = smoothBins[pocIdx];
  let upIdx = pocIdx;
  let dnIdx = pocIdx;
  let guard = 0;
  while (curVaVol < vaTarget && (upIdx < LQD_BINS - 1 || dnIdx > 0) && guard++ < LQD_BINS * 2) {
    const uV = upIdx < LQD_BINS - 1 ? smoothBins[upIdx + 1] : 0;
    const dV = dnIdx > 0 ? smoothBins[dnIdx - 1] : 0;
    if (uV >= dV && upIdx < LQD_BINS - 1) {
      upIdx++;
      curVaVol += uV;
    } else if (dnIdx > 0) {
      dnIdx--;
      curVaVol += dV;
    } else {
      break;
    }
  }
  const vah = lows + (upIdx + 1) * binStep;
  const val = lows + dnIdx * binStep;

  // ⑧ 上下半区占比（bin 下沿 ≥ mid 归上方）
  let upperVolTotal = 0;
  let lowerVolTotal = 0;
  for (let k = 0; k < LQD_BINS; k++) {
    if (lows + k * binStep >= mid) upperVolTotal += smoothBins[k];
    else lowerVolTotal += smoothBins[k];
  }
  const lastClose = bars[endIdx].close;
  const deltaAgg = buyAgg - sellAgg;
  const skewRatio = upperVolTotal / Math.max(0.1, lowerVolTotal);
  const distToPoc = lastClose > 0 ? ((lastClose - pocPrice) / lastClose) * 100 : 0;
  const rangeLoc = ((lastClose - lows) / Math.max(0.0001, priceRange)) * 100;

  // ⑨ 曲线坐标（spine = endIdx + offset；宽度按 maxCum 自适应）
  const offset = Math.max(20, Math.floor(p.curvesOffset));
  const maxVolSafe = Math.max(0.1, maxVol);
  let maxCum = 0;
  let tempCum = 0;
  const midBin = Math.floor(LQD_BINS / 2);
  for (let k = 0; k < LQD_BINS; k++) {
    tempCum += smoothBins[k] / maxVolSafe;
    if (k === midBin || k === LQD_BINS - 1) {
      maxCum = Math.max(maxCum, tempCum);
      tempCum = 0;
    }
  }
  const scaleFactor = (offset * 0.9) / Math.max(0.1, maxCum);
  const curveX = new Array<number>(LQD_BINS).fill(endIdx + offset);
  for (let k = midBin; k < LQD_BINS; k++) {
    let localCum = 0;
    for (let s = midBin; s <= k; s++) localCum += smoothBins[s] / maxVolSafe;
    curveX[k] = endIdx + offset - localCum * scaleFactor;
  }
  for (let k = midBin - 1; k >= 0; k--) {
    let localCum = 0;
    for (let s = k; s <= midBin - 1; s++) localCum += smoothBins[s] / maxVolSafe;
    curveX[k] = endIdx + offset - localCum * scaleFactor;
  }

  // ⑩ 异常量气泡（Z-Score + RVOL 双过滤，三车道防重叠）
  const bubbles: LqdBubble[] = [];
  const vols = bars.map((b) => (Number.isFinite(b.volume) ? b.volume : 0));
  const { ma: volMa, sd: volStd } = smaStd(vols, 200);
  const thr = Math.max(0.5, p.volThreshold);
  const bearBaseY = highs + priceRange * 0.08;
  const bullBaseY = lows - priceRange * 0.08;
  const laneGap = priceRange * 0.06;
  const bearLanesX = [1e10, 1e10, 1e10];
  const bullLanesX = [1e10, 1e10, 1e10];
  for (let i = startIdx; i <= endIdx; i++) {
    const b = bars[i];
    const v = vols[i];
    const ma = volMa[i];
    const sd = volStd[i];
    if (ma == null || sd == null) continue;
    const z = sd > 0 ? (v - ma) / sd : 0;
    const rvol = ma > 0 ? v / ma : 0;
    if (z >= thr && rvol > 1.5) {
      const isBull = b.close > b.open;
      const x = i;
      const clearance = z >= thr + 5 ? 14 : z >= thr + 3 ? 10 : 6;
      const activeLanesX = isBull ? bullLanesX : bearLanesX;
      let lane = -1;
      for (let l = 0; l < 3; l++) {
        if (activeLanesX[l] - x >= clearance) {
          lane = l;
          activeLanesX[l] = x;
          break;
        }
      }
      if (lane === -1) {
        lane = activeLanesX.indexOf(Math.max(...activeLanesX));
        activeLanesX[lane] = x;
      }
      const y = isBull ? bullBaseY - lane * laneGap : bearBaseY + lane * laneGap;
      const sizeIdxRaw =
        z < thr + 1 ? 0 : z < thr + 3 ? 1 : z < thr + 5 ? 2 : z < thr + 7 ? 3 : 4;
      const normZ = Math.min(1, (z - thr) / 6);
      bubbles.push({
        x,
        dir: isBull ? 1 : -1,
        y,
        lineY1: isBull ? b.low : b.high,
        sizeIdx: sizeIdxRaw,
        alpha: 0.2 + normZ * 0.6,
        glow: z >= thr + 4,
        text: z >= thr + 3 ? formatLqdVolume(v) : "",
      });
    }
  }

  let maxD = 0;
  for (const d of dProfile) maxD = Math.max(maxD, Math.abs(d));

  return {
    hasData: true,
    dataSource,
    startIdx, endIdx,
    highs, lows, mid, binStep,
    smoothBins,
    pocIdx, pocPrice,
    hasVoid, voidTop, voidBot, voidMid,
    vah, val,
    upperVolTotal, lowerVolTotal, totalVol,
    deltaAgg, skewRatio, distToPoc, rangeLoc,
    dProfile, maxD,
    curveX,
    bubbles,
  };
};

// ---------- 格式化 ----------
export const formatLqdVolume = (v: number): string => {
  if (!Number.isFinite(v)) return "-";
  const abs = Math.abs(v);
  const fix = (x: number, f: number) => {
    let s = x.toFixed(f);
    if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s === "" || s === "-" ? "0" : s;
  };
  if (abs >= 1e12) return `${fix(v / 1e12, 3)}T`;
  if (abs >= 1e9) return `${fix(v / 1e9, 3)}B`;
  if (abs >= 1e6) return `${fix(v / 1e6, 3)}M`;
  if (abs >= 1e3) return `${fix(v / 1e3, 3)}K`;
  return fix(v, 2);
};
