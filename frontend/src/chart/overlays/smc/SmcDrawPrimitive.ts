// ==============================================================================
// SMC 绘制 Primitive
// —— 重构 Step 1：从 KLineChart.tsx 原样外移，逻辑零改动
//  注意：实际渲染链 = KLineChart 内 SmcDrawPrimitive（useSmcChain  buildSmcDraw  updateData）；SMCOverlay.tsx 为休眠平行件，已删除（死文件清理）
//    本类是否为死代码将在 Step 5 结合 SMC effect 裁决
//    （smcBiasRef 仍喂 applyCandleData 的 K 线染色，故本步不删）
// ==============================================================================
import type {
  IChartApi,
  ISeriesApi,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  IPrimitivePaneRenderer,
  Logical,
  SeriesType,
  Time,
} from "lightweight-charts";
import { SMC_MTF_BLUE } from "../../theme/palette";

export type SmcDrawStructure = {
  startIdx: number;
  endIdx: number;
  level: number;
  dir: "bull" | "bear";
  internal: boolean;
  text: string;
  color: string;
  size: number;
};
export type SmcDrawSwingPoint = {
  idx: number;
  price: number;
  text: string;
  color: string;
  size: number;
};
export type SmcDrawOB = {
  startIdx: number;
  top: number;
  bottom: number;
  color: string;
  border: boolean;
};
export type SmcDrawEqual = {
  idx1: number;
  price1: number;
  idx2: number;
  price2: number;
  kind: "EQH" | "EQL";
  color: string;
  size: number;
};
export type SmcDrawFVG = {
  startIdx: number;
  extend: number;
  top: number;
  bottom: number;
  color: string;
};
export type SmcDrawTrailing = {
  topIdx: number;
  top: number;
  bottomIdx: number;
  bottom: number;
  topStrong: boolean;
  bottomStrong: boolean;
  bull: string;
  bear: string;
};
export type SmcDrawZone = {
  startIdx: number;
  top: number;
  bottom: number;
  kind: string;
  fill: string;
  text: string;
};
export type SmcDrawMtf = { idx: number; price: number; label: string };
export type SmcDrawData = {
  structures: SmcDrawStructure[];
  swingPoints: SmcDrawSwingPoint[];
  obs: SmcDrawOB[];
  equals: SmcDrawEqual[];
  fvgs: SmcDrawFVG[];
  trailing: SmcDrawTrailing | null;
  zones: SmcDrawZone[];
  mtf: SmcDrawMtf[];
};

export class SmcDrawPrimitive implements ISeriesPrimitive<Time> {
  private _data: SmcDrawData | null = null;
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<SeriesType> | null = null;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._chart = param.chart;
    this._series = param.series;
    this._requestUpdate = param.requestUpdate;
  }

  detached() {
    this._requestUpdate = undefined;
  }

  updateData(d: SmcDrawData) {
    this._data = d;
    if (this._requestUpdate) this._requestUpdate();
  }

  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const d = self._data;
              const chart = self._chart;
              const series = self._series;
              if (!d || !chart || !series) return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();
              const right: number =
                scope.bitmapSize && Number.isFinite(scope.bitmapSize.width)
                  ? scope.bitmapSize.width
                  : scope.mediaSize
                    ? scope.mediaSize.width * hpr
                    : 0;

              const X = (l: number): number | null => {
                try {
                  const c = ts.logicalToCoordinate(l as Logical);
                  return c == null || !Number.isFinite(c) ? null : c * hpr;
                } catch {
                  return null;
                }
              };
              const Y = (p: number): number | null => {
                if (!Number.isFinite(p)) return null;
                try {
                  const c = series.priceToCoordinate(p);
                  return c == null || !Number.isFinite(c) ? null : c * vpr;
                } catch {
                  return null;
                }
              };
              const font = (px: number) =>
                `${Math.round(px * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
              const label = (
                text: string,
                x: number | null,
                y: number | null,
                color: string,
                px: number,
                align: CanvasTextAlign = "center",
              ) => {
                if (x == null || y == null) return;
                ctx.font = font(px);
                ctx.textAlign = align;
                ctx.textBaseline = "middle";
                ctx.fillStyle = color;
                ctx.fillText(text, x, y);
              };
              const line = (
                x1: number | null,
                y1: number | null,
                x2: number | null,
                y2: number | null,
                color: string,
                dash?: number[],
              ) => {
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  return;
                ctx.save();
                ctx.strokeStyle = color;
                ctx.lineWidth = 1 * vpr;
                if (dash) ctx.setLineDash(dash.map((v) => v * hpr));
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                ctx.restore();
              };
              const rect = (
                x1: number | null,
                y1: number | null,
                x2: number | null,
                y2: number | null,
                fill: string,
                border?: string,
              ) => {
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  return;
                const l = Math.min(x1, x2),
                  r = Math.max(x1, x2);
                const t = Math.min(y1, y2),
                  b = Math.max(y1, y2);
                ctx.fillStyle = fill;
                ctx.fillRect(l, t, r - l, b - t);
                if (border) {
                  ctx.strokeStyle = border;
                  ctx.lineWidth = 1 * vpr;
                  ctx.strokeRect(l, t, r - l, b - t);
                }
              };

              for (const z of d.zones) {
                const x1 = X(z.startIdx),
                  yT = Y(z.top),
                  yB = Y(z.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                ctx.fillStyle = z.fill;
                ctx.fillRect(
                  x1,
                  Math.min(yT, yB),
                  right - x1,
                  Math.abs(yB - yT),
                );
                label(
                  z.kind,
                  right - 6 * hpr,
                  (yT + yB) / 2,
                  z.text,
                  10,
                  "right",
                );
              }
              for (const ob of d.obs) {
                const x1 = X(ob.startIdx),
                  yT = Y(ob.top),
                  yB = Y(ob.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                rect(
                  x1,
                  yT,
                  right,
                  yB,
                  ob.color,
                  ob.border ? ob.color : undefined,
                );
              }
              for (const f of d.fvgs) {
                const x1 = X(f.startIdx),
                  x2 = X(f.startIdx + f.extend);
                const yT = Y(f.top),
                  yB = Y(f.bottom);
                if (x1 == null || yT == null || yB == null) continue;
                rect(x1, yT, x2 == null ? right : x2, yB, f.color);
              }
              for (const s of d.structures) {
                const x1 = X(s.startIdx),
                  x2 = X(s.endIdx),
                  y = Y(s.level);
                if (x1 == null || x2 == null || y == null) continue;
                line(x1, y, x2, y, s.color, s.internal ? [3, 3] : undefined);
                const off = (s.size / 2 + 3) * vpr;
                label(
                  s.text,
                  (x1 + x2) / 2,
                  s.dir === "bull" ? y - off : y + off,
                  s.color,
                  s.size,
                );
              }
              for (const e of d.equals) {
                const x1 = X(e.idx1),
                  y1 = Y(e.price1),
                  x2 = X(e.idx2),
                  y2 = Y(e.price2);
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  continue;
                line(x1, y1, x2, y2, e.color, [1, 3]);
                const eqText = e.kind === "EQH" ? "等高" : "等低";
                label(
                  eqText,
                  (x1 + x2) / 2,
                  e.kind === "EQH"
                    ? Math.min(y1, y2) - (e.size / 2 + 3) * vpr
                    : Math.max(y1, y2) + (e.size / 2 + 3) * vpr,
                  e.color,
                  e.size,
                );
              }
              if (d.trailing) {
                const t = d.trailing;
                const yT = Y(t.top),
                  yB = Y(t.bottom);
                const xT = X(t.topIdx),
                  xB = X(t.bottomIdx);
                if (yT != null) {
                  line(xT, yT, right, yT, t.bear);
                  label(
                    t.topStrong ? "强高点" : "弱高点",
                    right - 6 * hpr,
                    yT - 8 * vpr,
                    t.bear,
                    10,
                    "right",
                  );
                }
                if (yB != null) {
                  line(xB, yB, right, yB, t.bull);
                  label(
                    t.bottomStrong ? "强低点" : "弱低点",
                    right - 6 * hpr,
                    yB + 8 * vpr,
                    t.bull,
                    10,
                    "right",
                  );
                }
              }
              for (const p of d.swingPoints) {
                const x = X(p.idx),
                  y = Y(p.price);
                if (x == null || y == null) continue;
                const isTop = p.text === "HH" || p.text === "LH";
                label(
                  p.text,
                  x,
                  isTop ? y - (p.size / 2 + 3) * vpr : y + (p.size / 2 + 3) * vpr,
                  p.color,
                  p.size,
                );
              }
              for (const m of d.mtf) {
                const x1 = X(m.idx),
                  y = Y(m.price);
                if (x1 == null || y == null) continue;
                line(x1, y, right, y, SMC_MTF_BLUE);
                label(
                  m.label,
                  right - 6 * hpr,
                  y - 7 * vpr,
                  SMC_MTF_BLUE,
                  9,
                  "right",
                );
              }
            });
          },
        }),
      },
    ];
  }
}
