// ==============================================================================
// 斐波那契移动止损 绘制 Primitive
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

export type FtsRect = {
  x1: number;
  x2: number;
  yTop: number;
  yBottom: number;
  color: string;
};
export type FtsSeg = { x1: number; x2: number; y: number; color: string };
export type FtsDiag = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
};
export type FtsDot = { idx: number; price: number; dir: 1 | -1 };
export type FtsDrawData = {
  rects: FtsRect[];
  lines: FtsSeg[];
  diag: FtsDiag | null;
  osSegs: FtsSeg[];
  bandRects: FtsRect[];
  dots: FtsDot[];
};

export class FibStopChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: FtsDrawData = {
    rects: [],
    lines: [],
    diag: null,
    osSegs: [],
    bandRects: [],
    dots: [],
  };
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

  updateData(d: FtsDrawData) {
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
              if (
                !d.rects.length &&
                !d.lines.length &&
                !d.osSegs.length &&
                !d.bandRects.length &&
                !d.dots.length &&
                !d.diag
              )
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
              const drawRect = (r: FtsRect) => {
                const x1 = X(r.x1),
                  x2 = X(r.x2),
                  yT = Y(r.yTop),
                  yB = Y(r.yBottom);
                if (x1 == null || x2 == null || yT == null || yB == null)
                  return;
                ctx.fillStyle = r.color;
                ctx.fillRect(
                  Math.min(x1, x2),
                  Math.min(yT, yB),
                  Math.abs(x2 - x1),
                  Math.abs(yB - yT),
                );
              };
              const drawSeg = (s: FtsSeg) => {
                const x1 = X(s.x1),
                  x2 = X(s.x2),
                  y = Y(s.y);
                if (x1 == null || x2 == null || y == null) return;
                ctx.strokeStyle = s.color;
                ctx.lineWidth = 1 * vpr;
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x2, y);
                ctx.stroke();
              };
              ctx.save();
              d.rects.forEach(drawRect);
              d.bandRects.forEach(drawRect);
              d.lines.forEach(drawSeg);
              d.osSegs.forEach(drawSeg);
              ctx.restore();
              if (d.diag) {
                const x1 = X(d.diag.x1),
                  y1 = Y(d.diag.y1);
                const x2 = X(d.diag.x2),
                  y2 = Y(d.diag.y2);
                if (x1 != null && x2 != null && y1 != null && y2 != null) {
                  ctx.save();
                  ctx.strokeStyle = d.diag.color;
                  ctx.lineWidth = 1 * vpr;
                  ctx.setLineDash([4 * hpr, 3 * hpr]);
                  ctx.beginPath();
                  ctx.moveTo(x1, y1);
                  ctx.lineTo(x2, y2);
                  ctx.stroke();
                  ctx.restore();
                }
              }
              for (const dot of d.dots) {
                const x = X(dot.idx),
                  y = Y(dot.price);
                if (x == null || y == null) continue;
                ctx.save();
                ctx.fillStyle = "#787b86";
                ctx.beginPath();
                ctx.arc(
                  x,
                  dot.dir === 1 ? y - 7 * vpr : y + 7 * vpr,
                  2.5 * vpr,
                  0,
                  Math.PI * 2,
                );
                ctx.fill();
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}
