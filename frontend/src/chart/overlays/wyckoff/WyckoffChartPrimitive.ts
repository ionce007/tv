// ==============================================================================
// Wyckoff 主图绘制 Primitive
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

export type WyckoffDrawSegment = {
  startIdx: number;
  startPrice: number;
  endIdx: number;
  endPrice: number;
  color: string;
  width: number;
  dotted: boolean;
};
export type WyckoffDrawLabel = {
  idx: number;
  price: number;
  lines: string[];
  color: string;
  size: number;
  above: boolean;
  alpha: number;
};
export type WyckoffDrawData = {
  segments: WyckoffDrawSegment[];
  labels: WyckoffDrawLabel[];
};

export class WyckoffChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: WyckoffDrawData = { segments: [], labels: [] };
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

  updateData(d: WyckoffDrawData) {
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
              if (!d.segments.length && !d.labels.length) return;
              const chart = self._chart;
              const series = self._series;
              if (!chart || !series) return;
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
              for (const s of d.segments) {
                const x1 = X(s.startIdx),
                  y1 = Y(s.startPrice);
                const x2 = X(s.endIdx),
                  y2 = Y(s.endPrice);
                if (x1 == null || y1 == null || x2 == null || y2 == null)
                  continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = Math.max(1, s.width) * vpr;
                if (s.dotted) ctx.setLineDash([2 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
                ctx.stroke();
                ctx.restore();
              }
              for (const lb of d.labels) {
                const x = X(lb.idx),
                  y = Y(lb.price);
                if (x == null || y == null) continue;
                ctx.save();
                ctx.globalAlpha = lb.alpha;
                ctx.font = `${Math.round(lb.size * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillStyle = lb.color;
                const lh = lb.size * 1.3 * vpr;
                const nL = lb.lines.length;
                const off = 8 * vpr;
                lb.lines.forEach((line, i) => {
                  const yy = lb.above
                    ? y - off - (nL - i - 0.5) * lh
                    : y + off + (i + 0.5) * lh;
                  ctx.fillText(line, x, yy);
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
