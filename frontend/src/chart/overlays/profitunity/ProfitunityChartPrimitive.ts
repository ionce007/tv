// ==============================================================================
// Profitunity 主图绘制 Primitive
// —— 重构 Step 1：从 KLineChart.tsx 原样外移，逻辑零改动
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

export type PftDrawSegment = {
  i1: number;
  p1: number;
  i2: number;
  p2: number;
  color: string;
  width: number;
  dash?: "dashed" | "dotted";
};
export type PftDrawBubble = {
  idx: number;
  anchor: number;
  lines: string[];
  fill: string;
  text: string;
  above: boolean;
  size: number;
};
export type PftDrawGlyph = {
  idx: number;
  price: number;
  text: string;
  color: string;
  above: boolean;
  size: number;
};
export type PftDrawData = {
  segments: PftDrawSegment[];
  bubbles: PftDrawBubble[];
  glyphs: PftDrawGlyph[];
};

export class ProfitunityChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: PftDrawData = { segments: [], bubbles: [], glyphs: [] };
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

  updateData(d: PftDrawData) {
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
              if (!chart || !series) return;
              if (!d.segments.length && !d.bubbles.length && !d.glyphs.length)
                return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();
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
              const fontOf = (px: number) =>
                `${Math.round(px * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;

              for (const s of d.segments) {
                const x1 = X(s.i1),
                  y1 = Y(s.p1),
                  x2 = X(s.i2),
                  y2 = Y(s.p2);
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = Math.max(1, s.width) * vpr;
                if (s.dash === "dashed") ctx.setLineDash([4 * hpr, 3 * hpr]);
                else if (s.dash === "dotted")
                  ctx.setLineDash([1.5 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                ctx.restore();
              }
              for (const g of d.glyphs) {
                const x = X(g.idx),
                  y = Y(g.price);
                if (x == null || y == null) continue;
                const fs = Math.max(9, Math.round(g.size * vpr));
                ctx.save();
                ctx.font = fontOf(g.size);
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillStyle = g.color;
                ctx.fillText(g.text, x, g.above ? y - fs * 0.9 : y + fs * 0.9);
                ctx.restore();
              }
              for (const b of d.bubbles) {
                const x = X(b.idx),
                  y = Y(b.anchor);
                if (x == null || y == null) continue;
                ctx.save();
                const fs = Math.max(9, Math.round(b.size * vpr));
                ctx.font = fontOf(b.size);
                const lineH = fs * 1.35;
                let tw = 0;
                for (const l of b.lines)
                  tw = Math.max(tw, ctx.measureText(l).width);
                const padX = 7 * vpr,
                  padY = 4 * vpr;
                const bw = tw + padX * 2;
                const bh = b.lines.length * lineH + padY * 2;
                const gap = 7 * vpr;
                const x0 = x - bw / 2;
                const y0 = b.above ? y - gap - bh : y + gap;
                ctx.fillStyle = b.fill;
                ctx.beginPath();
                const rr = (ctx as any).roundRect;
                rr
                  ? rr.call(ctx, x0, y0, bw, bh, 3 * vpr)
                  : ctx.rect(x0, y0, bw, bh);
                ctx.fill();
                ctx.fillStyle = b.text;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                b.lines.forEach((l, li) => {
                  ctx.fillText(l, x, y0 + padY + (li + 0.5) * lineH);
                });
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}
