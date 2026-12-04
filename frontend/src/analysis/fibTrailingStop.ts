// src/analysis/fibTrailingStop.ts
// ==============================================================================
// Fibonacci Trailing Stop（斐波那契移动止损）—— 纯前端计算
// 移植自 LuxAlgo "Fibonacci Trailing Stop" (Pine v6, CC BY-NC-SA 4.0，非商业用途)
// 核心机制（与 Pine 逐行对齐）:
// - 摆动点: pivothigh/low(L, R) 确认（中心 = i-R，严格高于/低于窗口两侧）；
//   交替序列 pivs：与栈顶同向且更强 → 原位更新；与栈顶反向 → 入栈
//   （仅最近两个摆动点参与计算）
// - 斐波那契区: 以最近两摆动点 (p0,x0)/(p1,x1) 构建 0→1 插值网格
//   levels = p0 + k·(p1-p0)，k ∈ {0, 0.236, 0.382, 0.5, 0.618, 0.786, 1}
// - 移动止损: 触发价（收盘 / 影线；影线模式按当前方向取 high/low）
//   dir<1 : price > st → 翻多（st = min_ext）；否则 st = min(st, max_ext)
//   dir>-1: price < st → 翻空（st = max_ext）；否则 st = max(st, min_ext)
//   max_ext/min_ext = 摆动区间按 level 收缩/扩张
//   （默认 -0.382 → 翻多止损 = 区间低点 + 38.2%×幅度，即 38.2% 回撤位）
// - st / other_side 在摆动序列恰为 2 个时以区间中值播种，此后棘轮推进
// - other_side（阴影带另一侧）: 辅摆动点 (⌈L/2⌉, ⌈R/2⌉) 参与的单调棘轮
// ==============================================================================

export interface FtsBar {
  high: number;
  low: number;
  close: number;
}

export type FtsTrigger = "close" | "wick";

export interface FtsParams {
  L: number;
  R: number;
  showLabels: boolean;
  /** 有效层级 iF（预设下拉或自定义值） */
  level: number;
  trigger: FtsTrigger;
}

export interface FtsZone {
  /** 本区生效K线（摆动确认K线） */
  formBar: number;
  /** 近端摆动点 */
  x0: number;
  p0: number;
  /** 远端摆动点 */
  x1: number;
  p1: number;
  /** 7 级：p0 → p1 的 0/0.236/0.382/0.5/0.618/0.786/1 插值 */
  levels: number[];
}

export interface FtsPivotMark {
  idx: number;
  dir: 1 | -1;
  price: number;
}

export interface FtsResult {
  /** 逐 bar 移动止损（含方向染色依据 dirArr） */
  stop: number[];
  /** 逐 bar 方向（1 多 / -1 空 / 0 初始） */
  dirArr: Int8Array;
  /** 逐 bar other_side（播种前为 null） */
  otherSide: (number | null)[];
  zones: FtsZone[];
  pivots: FtsPivotMark[];
  last: { dir: number; stop: number; otherSide: number | null };
}

// ---------- 摆动点检测（严格大于/小于，平价不成点） ----------
const makePivotHigh = (bars: FtsBar[], left: number, right: number) => {
  const n = bars.length;
  return (center: number): number | null => {
    if (center - left < 0 || center + right > n - 1) return null;
    const v = bars[center].high;
    for (let k = center - left; k <= center + right; k++) {
      if (k === center) continue;
      if (bars[k].high >= v) return null;
    }
    return v;
  };
};

const makePivotLow = (bars: FtsBar[], left: number, right: number) => {
  const n = bars.length;
  return (center: number): number | null => {
    if (center - left < 0 || center + right > n - 1) return null;
    const v = bars[center].low;
    for (let k = center - left; k <= center + right; k++) {
      if (k === center) continue;
      if (bars[k].low <= v) return null;
    }
    return v;
  };
};

// ---------- 主计算 ----------
export const computeFibTrailingStop = (
  bars: FtsBar[],
  p: FtsParams,
): FtsResult => {
  const n = bars.length;
  const empty: FtsResult = {
    stop: [],
    dirArr: new Int8Array(0),
    otherSide: [],
    zones: [],
    pivots: [],
    last: { dir: 0, stop: NaN, otherSide: null },
  };
  if (n === 0) return empty;

  const L = Math.max(1, Math.floor(p.L));
  const R = Math.max(1, Math.floor(p.R));
  const Ls = Math.max(1, Math.ceil(L / 2));
  const Rs = Math.max(1, Math.ceil(R / 2));

  const pivotHigh = makePivotHigh(bars, L, R);
  const pivotLow = makePivotLow(bars, L, R);
  const pivotHigh2 = makePivotHigh(bars, Ls, Rs);
  const pivotLow2 = makePivotLow(bars, Ls, Rs);

  interface Piv {
    b: number;
    p: number;
    d: 1 | -1;
    mark: FtsPivotMark | null;
  }
  const pivs: Piv[] = [];

  // var 状态（bar 0 初值，对齐 Pine var 声明）
  let dir: number = 0;
  let st = bars[0].close;
  let maxV = bars[0].high;
  let minV = bars[0].low;
  let otherSide: number | null = null;

  const stop: number[] = new Array(n);
  const dirArr = new Int8Array(n);
  const otherSideArr: (number | null)[] = new Array(n).fill(null);
  const zones: FtsZone[] = [];
  const pivots: FtsPivotMark[] = [];

  const pushPiv = (b: number, price: number, d: 1 | -1) => {
    const mark: FtsPivotMark | null = p.showLabels
      ? { idx: b, dir: d, price }
      : null;
    if (mark) pivots.push(mark);
    pivs.unshift({ b, p: price, d, mark });
  };

  for (let i = 0; i < n; i++) {
    // ① 摆动点确认（中心 = i - R / i - Rs）
    const ph = pivotHigh(i - R);
    const pl = pivotLow(i - R);
    const ph2 = pivotHigh2(i - Rs);
    const pl2 = pivotLow2(i - Rs);

    // ② pivs 更新：ph 块先于 pl 块（对齐源码顺序）
    if (ph != null) {
      if (pivs.length > 0) {
        const g = pivs[0];
        if (g.d === 1 && ph > g.p) {
          g.b = i - R;
          g.p = ph;
          if (g.mark) {
            g.mark.idx = g.b;
            g.mark.price = g.p;
          }
        }
        if (g.d === -1 && ph > g.p) pushPiv(i - R, ph, 1);
      } else {
        pushPiv(i - R, ph, 1);
      }
    }
    if (pl != null) {
      if (pivs.length > 0) {
        const g = pivs[0];
        if (g.d === -1 && pl < g.p) {
          g.b = i - R;
          g.p = pl;
          if (g.mark) {
            g.mark.idx = g.b;
            g.mark.price = g.p;
          }
        }
        if (g.d === 1 && pl < g.p) pushPiv(i - R, pl, -1);
      } else {
        pushPiv(i - R, pl, -1);
      }
    }

    // ③ 区间 + 播种 + 斐波那契收缩
    if (pivs.length >= 2) {
      maxV = Math.max(pivs[0].p, pivs[1].p);
      minV = Math.min(pivs[0].p, pivs[1].p);
      if (pivs.length === 2) {
        // 播种：区间中值（仅序列恰为 2 个摆动点期间）
        st = (maxV + minV) / 2;
        otherSide = st;
      }
      const dif = maxV - minV;
      maxV += dif * p.level;
      minV -= dif * p.level;
    }

    // ④ 斐波那契区快照（摆动确认K线且最近两点发生变化时）
    if ((ph != null || pl != null) && pivs.length >= 2) {
      const p0 = pivs[0].p;
      const x0 = pivs[0].b;
      const p1 = pivs[1].p;
      const x1 = pivs[1].b;
      const lastZ = zones.length ? zones[zones.length - 1] : null;
      if (
        !lastZ ||
        lastZ.p0 !== p0 ||
        lastZ.p1 !== p1 ||
        lastZ.x0 !== x0 ||
        lastZ.x1 !== x1
      ) {
        const d = p0 - p1;
        zones.push({
          formBar: i,
          x0,
          p0,
          x1,
          p1,
          levels: [
            p0,
            p0 - d * 0.236,
            p0 - d * 0.382,
            p0 - d * 0.5,
            p0 - d * 0.618,
            p0 - d * 0.786,
            p1,
          ],
        });
      }
    }

    // ⑤ 移动止损状态机（两块顺序执行，对齐源码）
    const price =
      p.trigger === "close"
        ? bars[i].close
        : dir < 1
          ? bars[i].high
          : bars[i].low;
    if (dir < 1) {
      if (price > st) {
        st = minV;
        dir = 1;
      } else {
        st = Math.min(st, maxV);
      }
    }
    if (dir > -1) {
      if (price < st) {
        st = maxV;
        dir = -1;
      } else {
        st = Math.max(st, minV);
      }
    }

    // ⑥ other_side 单调棘轮（辅摆动点参与）
    if (otherSide != null) {
      if (dir < 1 && ph2 != null) otherSide = Math.min(otherSide, ph2, st);
      else if (dir < 1) otherSide = Math.min(otherSide, st);
      else if (dir > -1 && pl2 != null) otherSide = Math.max(otherSide, pl2, st);
      else otherSide = Math.max(otherSide, st);
    }

    stop[i] = st;
    dirArr[i] = dir as 0 | 1 | -1;
    otherSideArr[i] = otherSide;
  }

  return {
    stop,
    dirArr,
    otherSide: otherSideArr,
    zones,
    pivots,
    last: { dir, stop: st, otherSide },
  };
};
