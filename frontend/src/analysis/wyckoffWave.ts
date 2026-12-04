// src/analysis/wyckoffWave.ts
// ==============================================================================
// Wyckoff Wave & Volume Studies —— 纯前端计算
// 移植自 LuxAlgo "Wyckoff Wave & Volume Studies" (Pine v6, CC BY-NC-SA 4.0)
// 修改说明（中文化）: readTextOf / readTagOf 输出中文读数文案
// ==============================================================================

export const READ_NONE = 0;
export const READ_OPPOSITION = 1; // 量增而进展少 —— effort meeting opposition / absorption
export const READ_DRYING = 2;     // 量减而进展少 —— that side drying up
export const READ_HARMONY = 3;    // 量增进展增 —— effort and result in gear
export const READ_EASE = 4;       // 量减进展增 —— ground gained cheaply
export const READ_INLINE = 5;     // 容差内与 prior wave 相当

export const WAVE_MEMORY = 10;

export type WyckoffThresholdMode = "atr" | "percent" | "points";
export type WyckoffSource = "wicks" | "close";

export interface WyckoffBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface WyckoffComputeParams {
  thresholdMode: WyckoffThresholdMode;
  atrMult: number;
  atrLength: number;
  percentThreshold: number;
  pointsThreshold: number;
  source: WyckoffSource;
  tolerance: number;
}

export interface WyckoffCompletedWave {
  dir: 1 | -1;
  startIdx: number;
  startPrice: number;
  endIdx: number;
  endPrice: number;
  volume: number;
  progress: number;
  duration: number;
  readCode: number;
  volumeChangePct: number | null;
  progressChangePct: number | null;
}

export interface WyckoffLiveWave {
  dir: 1 | -1;
  startIdx: number;
  startPrice: number;
  extremeIdx: number;
  extremePrice: number;
  volume: number;
  volumeSoFar: number;
  progress: number;
  progressPct: number;
  duration: number;
}

export interface WyckoffColumnPoint {
  idx: number;
  volume: number;
  dir: 1 | -1;
  intensity: number;
}

export interface WyckoffResult {
  completed: WyckoffCompletedWave[];
  live: WyckoffLiveWave | null;
  columns: WyckoffColumnPoint[];
  liveReadCode: number;
  liveVolumeChangePct: number | null;
  liveProgressChangePct: number | null;
  liveDurationChangePct: number | null;
  priorSame: { volume: number; progress: number; duration: number } | null;
  priorOppositeVolume: number | null;
  oppositeRatio: number | null;
  lastWave: WyckoffCompletedWave | null;
  thresholdValue: number | null;
}

// ---------- 格式化 ----------
export const formatAmount = (value: number | null | undefined): string => {
  if (value == null || !Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  const fix = (v: number) => {
    let s = v.toFixed(2);
    if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s === "" || s === "-" ? "0" : s;
  };
  if (abs >= 1e12) return `${fix(value / 1e12)}T`;
  if (abs >= 1e9) return `${fix(value / 1e9)}B`;
  if (abs >= 1e6) return `${fix(value / 1e6)}M`;
  if (abs >= 1e3) return `${fix(value / 1e3)}K`;
  return fix(value);
};

export const formatChange = (pct: number | null | undefined): string => {
  if (pct == null || !Number.isFinite(pct)) return "-";
  let s = pct.toFixed(1);
  if (s.endsWith(".0")) s = s.slice(0, -2);
  return `${pct >= 0 ? "+" : ""}${s}%`;
};

// ---------- 读数判定 ----------
export const readCodeOf = (
  volumeChangePct: number | null,
  progressChangePct: number | null,
  tolerance: number,
): number => {
  if (volumeChangePct == null || progressChangePct == null) return READ_NONE;
  const vH = volumeChangePct > tolerance;
  const vL = volumeChangePct < -tolerance;
  const pH = progressChangePct > tolerance;
  const pL = progressChangePct < -tolerance;
  if (vH && pL) return READ_OPPOSITION;
  if (vL && pL) return READ_DRYING;
  if (vH && pH) return READ_HARMONY;
  if (vL && pH) return READ_EASE;
  return READ_INLINE;
};

// ★ 图表标签短读数（中文）
export const readTagOf = (code: number): string =>
  code === READ_OPPOSITION ? "DK对抗" : code === READ_DRYING ? "枯竭" : "";

// ★ 面板读数完整文案（中文）
export const readTextOf = (code: number): string => {
  switch (code) {
    case READ_OPPOSITION: return "DK对抗 —— 量增而进展少";
    case READ_DRYING: return "枯竭 —— 量减而进展少";
    case READ_HARMONY: return "协同 —— 量增进展亦增";
    case READ_EASE: return "顺畅 —— 量减而进展多";
    case READ_INLINE: return "与前一浪相当";
    default: return "-";
  }
};

// ---------- ATR（RMA，SMA 种子） ----------
const computeAtr = (bars: WyckoffBar[], length: number): (number | null)[] => {
  const n = bars.length;
  const out: (number | null)[] = new Array(n).fill(null);
  if (n === 0 || length < 1) return out;
  const tr: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const b = bars[i];
    if (i === 0) {
      tr[i] = b.high - b.low;
    } else {
      const pc = bars[i - 1].close;
      tr[i] = Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
    }
  }
  if (n < length) return out;
  let sum = 0;
  for (let i = 0; i < length; i++) sum += tr[i];
  let atr = sum / length;
  out[length - 1] = atr;
  for (let i = length; i < n; i++) {
    atr = (atr * (length - 1) + tr[i]) / length;
    out[i] = atr;
  }
  return out;
};

// ---------- 反转阈值 ----------
const thresholdFor = (
  refPrice: number,
  atr: number | null,
  p: WyckoffComputeParams,
): number | null => {
  if (p.thresholdMode === "atr") return atr != null ? atr * p.atrMult : null;
  if (p.thresholdMode === "percent") return (refPrice * p.percentThreshold) / 100;
  return p.pointsThreshold;
};

// ---------- 主计算：波浪状态机 ----------
export const computeWyckoffWave = (
  bars: WyckoffBar[],
  p: WyckoffComputeParams,
): WyckoffResult => {
  const empty: WyckoffResult = {
    completed: [], live: null, columns: [],
    liveReadCode: READ_NONE,
    liveVolumeChangePct: null, liveProgressChangePct: null, liveDurationChangePct: null,
    priorSame: null, priorOppositeVolume: null, oppositeRatio: null,
    lastWave: null, thresholdValue: null,
  };
  const n = bars.length;
  if (n === 0) return empty;
  const atrArr = computeAtr(bars, Math.max(1, Math.floor(p.atrLength)));
  const highSrc = (b: WyckoffBar) => (p.source === "wicks" ? b.high : b.close);
  const lowSrc = (b: WyckoffBar) => (p.source === "wicks" ? b.low : b.close);

  let waveDirection: 0 | 1 | -1 = 0;
  let waveStartPrice = 0, waveStartBar = -1;
  let extremePrice = 0, extremeBar = -1;
  let counterPrice = 0, counterBar = -1;
  let waveVolume = 0, volumeSinceExtreme = 0, volumeSinceCounter = 0;
  const memVol: number[] = [], memProg: number[] = [], memDur: number[] = [];
  const completed: WyckoffCompletedWave[] = [];
  const columns: WyckoffColumnPoint[] = [];
  let lastWave: WyckoffCompletedWave | null = null;

  for (let i = 0; i < n; i++) {
    const b = bars[i];
    const barVolume = Number.isFinite(b.volume) ? b.volume : 0;
    const atrValue = atrArr[i];

    if (waveDirection === 0) {
      const seedThreshold = thresholdFor(b.close, atrValue, p);
      if (seedThreshold != null && seedThreshold > 0) {
        waveDirection = b.close >= b.open ? 1 : -1;
        waveStartPrice = waveDirection === 1 ? lowSrc(b) : highSrc(b);
        waveStartBar = i;
        extremePrice = waveDirection === 1 ? highSrc(b) : lowSrc(b);
        extremeBar = i;
        counterPrice = waveDirection === 1 ? lowSrc(b) : highSrc(b);
        counterBar = i;
        waveVolume = barVolume;
        volumeSinceExtreme = 0;
        volumeSinceCounter = 0;
      }
    } else {
      const extendSource = waveDirection === 1 ? highSrc(b) : lowSrc(b);
      const counterSource = waveDirection === 1 ? lowSrc(b) : highSrc(b);
      if ((extendSource - extremePrice) * waveDirection > 0) {
        extremePrice = extendSource;
        extremeBar = i;
        waveVolume += volumeSinceExtreme + barVolume;
        volumeSinceExtreme = 0;
        volumeSinceCounter = 0;
        counterPrice = counterSource;
        counterBar = i;
      } else {
        volumeSinceExtreme += barVolume;
        if ((counterPrice - counterSource) * waveDirection > 0) {
          counterPrice = counterSource;
          counterBar = i;
          volumeSinceCounter = 0;
        } else {
          volumeSinceCounter += barVolume;
        }
        const thresholdNow = thresholdFor(extremePrice, atrValue, p);
        if (
          thresholdNow != null && thresholdNow > 0 &&
          (extremePrice - counterPrice) * waveDirection >= thresholdNow
        ) {
          const completedVolume = waveVolume;
          const completedProgress = Math.abs(extremePrice - waveStartPrice);
          const completedDuration = extremeBar - waveStartBar;
          const completedDir = waveDirection as 1 | -1;
          const storedCount = memVol.length;
          const priorSameVolume = storedCount >= 2 ? memVol[storedCount - 2] : null;
          const priorSameProgress = storedCount >= 2 ? memProg[storedCount - 2] : null;
          const volumeChangePct =
            priorSameVolume != null && priorSameVolume > 0
              ? (completedVolume / priorSameVolume - 1) * 100
              : null;
          const progressChangePct =
            priorSameProgress != null && priorSameProgress > 0
              ? (completedProgress / priorSameProgress - 1) * 100
              : null;
          const readCode = readCodeOf(volumeChangePct, progressChangePct, p.tolerance);
          const wave: WyckoffCompletedWave = {
            dir: completedDir,
            startIdx: waveStartBar, startPrice: waveStartPrice,
            endIdx: extremeBar, endPrice: extremePrice,
            volume: completedVolume, progress: completedProgress, duration: completedDuration,
            readCode, volumeChangePct, progressChangePct,
          };
          completed.push(wave);
          memVol.push(completedVolume);
          memProg.push(completedProgress);
          memDur.push(completedDuration);
          if (memVol.length > WAVE_MEMORY) {
            memVol.shift(); memProg.shift(); memDur.shift();
          }
          lastWave = wave;
          waveDirection = (-completedDir) as 1 | -1;
          waveStartPrice = extremePrice;
          waveStartBar = extremeBar;
          extremePrice = counterPrice;
          extremeBar = counterBar;
          waveVolume = volumeSinceExtreme - volumeSinceCounter;
          volumeSinceExtreme = volumeSinceCounter;
          volumeSinceCounter = 0;
          counterPrice = waveDirection === 1 ? lowSrc(b) : highSrc(b);
          counterBar = i;
        }
      }
    }

    if (waveDirection !== 0) {
      const liveWaveVolume = waveVolume + volumeSinceExtreme;
      let referenceVolume = liveWaveVolume;
      for (const v of memVol) if (v > referenceVolume) referenceVolume = v;
      const intensity = referenceVolume > 0 ? liveWaveVolume / referenceVolume : 1;
      columns.push({
        idx: i,
        volume: liveWaveVolume,
        dir: waveDirection as 1 | -1,
        intensity: Math.max(0, Math.min(1, intensity)),
      });
    }
  }

  let live: WyckoffLiveWave | null = null;
  let liveReadCode = READ_NONE;
  let liveVolumeChangePct: number | null = null;
  let liveProgressChangePct: number | null = null;
  let liveDurationChangePct: number | null = null;
  let priorSame: WyckoffResult["priorSame"] = null;
  let priorOppositeVolume: number | null = null;
  let oppositeRatio: number | null = null;
  const last = bars[n - 1];
  const thresholdValue = thresholdFor(
    waveDirection !== 0 ? extremePrice : last.close,
    atrArr[n - 1],
    p,
  );

  if (waveDirection !== 0) {
    const volumeSoFar = waveVolume + volumeSinceExtreme;
    live = {
      dir: waveDirection as 1 | -1,
      startIdx: waveStartBar, startPrice: waveStartPrice,
      extremeIdx: extremeBar, extremePrice,
      volume: waveVolume, volumeSoFar,
      progress: Math.abs(extremePrice - waveStartPrice),
      progressPct: waveStartPrice > 0 ? ((extremePrice - waveStartPrice) / waveStartPrice) * 100 : 0,
      duration: extremeBar - waveStartBar,
    };
    const cnt = memVol.length;
    priorSame = cnt >= 2
      ? { volume: memVol[cnt - 2], progress: memProg[cnt - 2], duration: memDur[cnt - 2] }
      : null;
    priorOppositeVolume = cnt >= 1 ? memVol[cnt - 1] : null;
    liveVolumeChangePct =
      priorSame && priorSame.volume > 0 ? (volumeSoFar / priorSame.volume - 1) * 100 : null;
    liveProgressChangePct =
      priorSame && priorSame.progress > 0 ? (live.progress / priorSame.progress - 1) * 100 : null;
    liveDurationChangePct =
      priorSame && priorSame.duration > 0 ? (100 * live.duration) / priorSame.duration - 100 : null;
    liveReadCode = readCodeOf(liveVolumeChangePct, liveProgressChangePct, p.tolerance);
    oppositeRatio =
      priorOppositeVolume != null && priorOppositeVolume > 0 ? volumeSoFar / priorOppositeVolume : null;
  }

  return {
    completed, live, columns,
    liveReadCode, liveVolumeChangePct, liveProgressChangePct, liveDurationChangePct,
    priorSame, priorOppositeVolume, oppositeRatio,
    lastWave, thresholdValue,
  };
};
