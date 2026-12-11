/* eslint-disable max-lines-per-function, react-hooks/refs, react-hooks/exhaustive-deps */

// stage-3: fib memo chain, moved verbatim from src/components/KLineChart.tsx.
// The deps arrays and the render-time ref write below are inherited as-is;
// the header above carries the same exemptions as useLiquidity.ts.

import { useMemo } from "react";
import { computeFibTrailingStop } from "../analysis/fibTrailingStop";
import type { FtsBar, FtsParams } from "../analysis/fibTrailingStop";
import type { FtsDiag, FtsDot, FtsDrawData, FtsRect, FtsSeg } from "../chart/overlays/fibstop/FibStopChartPrimitive";
import { hexToRgba, safeColor } from "../chart/utils/color";

type FibHookRow = { high: number | string; low: number | string; close: number | string };
type FibHookParams = Record<string, string | undefined>;
type FibHookOverlays = Record<string, boolean | string | undefined>;

// useFib owns the fib memo chain; the three fib refs stay in the component.
export function useFib<T>(
  fibResultRef: { current: T },
  dataRef: { current: FibHookRow[] },
  dataVersion: number,
  indicatorParams: FibHookParams,
  overlays: FibHookOverlays,
) {
  const fibBars = useMemo<FtsBar[]>(() => {
    return dataRef.current.map((d) => ({
      high: Number(d.high) || 0,
      low: Number(d.low) || 0,
      close: Number(d.close) || 0,
    }));
  }, [dataVersion]);
  const fibParams = useMemo<FtsParams>(() => {
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const custom = P("fibstop_custom", "off") === "on";
    const lvlRaw = custom
      ? Number(P("fibstop_custom_level", "1.618"))
      : Number(P("fibstop_level", "-0.382"));
    return {
      L: Math.max(1, Math.floor(Number(P("fibstop_L", "20")) || 20)),
      R: Math.max(1, Math.floor(Number(P("fibstop_R", "1")) || 1)),
      showLabels: P("fibstop_labels", "off") === "on",
      level: Number.isFinite(lvlRaw) ? lvlRaw : -0.382,
      trigger: P("fibstop_trigger", "收盘价") === "影线" ? "wick" : "close",
    };
  }, [indicatorParams]);
  const fibResult = useMemo(
    () => computeFibTrailingStop(fibBars, fibParams),
    [fibBars, fibParams],
  );
  fibResultRef.current = fibResult;
  const fibDraw = useMemo<FtsDrawData>(() => {
    const empty: FtsDrawData = {
      rects: [],
      lines: [],
      diag: null,
      osSegs: [],
      bandRects: [],
      dots: [],
    };
    if (!overlays.fibstop) return empty;
    const r = fibResult;
    const lastBar = r.stop.length - 1;
    if (lastBar < 0) return empty;
    const P = (k: string, d: string) => String(indicatorParams[k] ?? d);
    const up = safeColor(P("fibstop_up_color", ""), "#089981");
    const dn = safeColor(P("fibstop_down_color", ""), "#f23645");
    const f0 = safeColor(P("fibstop_f0_color", ""), "#089981");
    const fm = safeColor(P("fibstop_fm_color", ""), "#1e42b0");
    const f1 = safeColor(P("fibstop_f1_color", ""), "#f23645");
    const showFib = P("fibstop_show_fib", "on") === "on";
    const shadows = P("fibstop_shadows", "on") === "on";
    const showDots = P("fibstop_labels", "off") === "on";
    const A0 = 0.39;
    const AM = 0.44;
    const rgbaOf = (hex: string, a: number) =>
      hexToRgba("#" + hex.replace("#", "").slice(0, 6), a);
    const rects: FtsRect[] = [];
    const lines: FtsSeg[] = [];
    const bandRects: FtsRect[] = [];
    const osSegs: FtsSeg[] = [];
    let diag: FtsDiag | null = null;
    const dots: FtsDot[] = showDots
      ? r.pivots.map((m) => ({ idx: m.idx, price: m.price, dir: m.dir }))
      : [];
    const coordsOn = showFib || shadows;
    const gradBand = (
      z: { levels: number[] },
      ia: number,
      ib: number,
      iStrong: number,
      hex: string,
      baseA: number,
      x1: number,
      x2: number,
    ) => {
      const ya = z.levels[ia];
      const yb = z.levels[ib];
      const ys = z.levels[iStrong];
      const hi = Math.max(ya, yb);
      const lo = Math.min(ya, yb);
      if (!(hi > lo) || x2 < x1) return;
      const t = Math.min(1, Math.max(0, (ys - lo) / (hi - lo)));
      const bounds = [0, 1 / 3, 2 / 3, 1];
      const centers = [1 / 6, 0.5, 5 / 6];
      const order = centers
        .map((c, ix) => ({ ix, dist: Math.abs(c - t) }))
        .sort((a, b) => a.dist - b.dist);
      const factor = new Array(3).fill(0);
      [1, 0.45, 0.15].forEach((f, rank) => {
        factor[order[rank].ix] = f;
      });
      for (let s = 0; s < 3; s++) {
        rects.push({
          x1,
          x2,
          yTop: lo + (hi - lo) * bounds[s + 1],
          yBottom: lo + (hi - lo) * bounds[s],
          color: rgbaOf(hex, baseA * factor[s]),
        });
      }
    };
    if (coordsOn) {
      r.zones.forEach((z, k) => {
        const next = r.zones[k + 1];
        const isLast = k === r.zones.length - 1;
        if (shadows) {
          const fs = z.formBar + 1;
          const fe = next ? next.formBar - 1 : lastBar;
          if (fe >= fs) {
            gradBand(z, 0, 1, 1, f0, A0, fs, fe);
            gradBand(z, 2, 3, 2, fm, AM, fs, fe);
            gradBand(z, 3, 4, 4, fm, AM, fs, fe);
            gradBand(z, 5, 6, 5, f1, A0, fs, fe);
          }
        } else if (isLast) {
          const x2 = lastBar + 3;
          const L = z.levels;
          const solidRect = (a: number, b: number, hex: string) =>
            rects.push({
              x1: z.x0,
              x2,
              yTop: Math.max(L[a], L[b]),
              yBottom: Math.min(L[a], L[b]),
              color: rgbaOf(hex, 0.15),
            });
          solidRect(0, 1, f0);
          solidRect(2, 4, fm);
          solidRect(5, 6, f1);
        }
      });
    }
    const cur = r.zones.length ? r.zones[r.zones.length - 1] : null;
    if (cur && showFib) {
      const xEnd = lastBar + 3;
      const L = cur.levels;
      lines.push({ x1: cur.x0, x2: xEnd, y: L[0], color: rgbaOf(f0, A0) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[1], color: rgbaOf(f0, A0) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[2], color: rgbaOf(fm, AM) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[3], color: "#2157f3" });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[4], color: rgbaOf(fm, AM) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[5], color: rgbaOf(f1, A0) });
      lines.push({ x1: cur.x0, x2: xEnd, y: L[6], color: rgbaOf(f1, A0) });
      diag = { x1: cur.x0, y1: cur.p0, x2: cur.x1, y2: cur.p1, color: "#b2b5be" };
    }
    if (!shadows) {
      let i = 0;
      while (i <= lastBar) {
        const os = r.otherSide[i];
        if (os == null || !Number.isFinite(os)) {
          i++;
          continue;
        }
        const st0 = r.stop[i];
        const d0 = r.dirArr[i];
        let j = i;
        while (
          j + 1 <= lastBar &&
          r.otherSide[j + 1] != null &&
          r.otherSide[j + 1] === os &&
          r.stop[j + 1] === st0 &&
          r.dirArr[j + 1] === d0
        )
          j++;
        const col = d0 === 1 ? up : dn;
        bandRects.push({
          x1: i,
          x2: j,
          yTop: Math.max(st0, os),
          yBottom: Math.min(st0, os),
          color: rgbaOf(col, 0.1),
        });
        osSegs.push({ x1: i, x2: j, y: os, color: rgbaOf(col, 0.25) });
        i = j + 1;
      }
    }
    return { rects, lines, diag, osSegs, bandRects, dots };
  }, [overlays.fibstop, fibResult, indicatorParams]);
  return { fibResult, fibDraw };
}
