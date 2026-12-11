// ==============================================================================
// 修改说明（修复 流动性结构与订单流 右侧未渲染）:
// - ★ LqdDrawData 新增 baseIdx；LiquidityChartPrimitive 的 X() 改为
//   「基准索引坐标 + barSpacing 线性外推」——logicalToCoordinate 对超出数据范围
//   的未来逻辑索引返回 null，导致右侧曲线/Upper·Lower Vol 标签/VAH/VAL 延伸线/
//   Void 框/Delta 面板全部不渲染；线性外推对过去/未来索引统一成立
// - ★ 多边形绘制修复：填充与描边各自重建路径（旧实现 fill 后 beginPath 清空
//   路径再 stroke → 描边丢失）
// - 曲线在 spine 处显式加入汇合点（对齐参考图两曲线汇聚于竖直边）
// - VAH/VAL 虚线横贯回看区并向右延伸 1.3×offset；mid 线同步延伸
// ==============================================================================
// 流动性结构与订单流 绘制 Primitive
// ★ X() 采用「基准索引坐标 + barSpacing 线性外推」：logicalToCoordinate 对
//   超出数据范围的未来逻辑索引返回 null，线性外推对任意索引统一成立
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

export type LqdRectEl = {
  x1: number;
  x2: number;
  yTop: number;
  yBottom: number;
  fillColor?: string;
  borderColor?: string;
  dotted?: boolean;
};
export type LqdLineEl = {
  x1: number;
  x2: number;
  y: number;
  color: string;
  width: number;
  dotted?: boolean;
};
export type LqdVSegEl = {
  x: number;
  y1: number;
  y2: number;
  color: string;
  dashed?: boolean;
};
export type LqdPolyEl = {
  pts: Array<{ x: number; y: number }>;
  fill?: string;
  stroke?: string;
  width?: number;
};
export type LqdCircleEl = {
  x: number;
  y: number;
  r: number;
  color: string;
  text?: string;
};
export type LqdTagEl = {
  x: number;
  y: number;
  text: string;
  bg: string;
  fg: string;
  size: number;
  anchor: "left" | "right" | "top" | "bottom";
};
export type LqdDrawData = {
  baseIdx: number;
  rects: LqdRectEl[];
  hlines: LqdLineEl[];
  vsegs: LqdVSegEl[];
  polys: LqdPolyEl[];
  circles: LqdCircleEl[];
  tags: LqdTagEl[];
};

export class LiquidityChartPrimitive implements ISeriesPrimitive<Time> {
  private _data: LqdDrawData = {
    baseIdx: 0,
    rects: [],
    hlines: [],
    vsegs: [],
    polys: [],
    circles: [],
    tags: [],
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

  updateData(d: LqdDrawData) {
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
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const ts = chart.timeScale();

              // ★ 线性外推 X：以最后数据K线为基准，按当前 barSpacing 外推任意索引
              let spacing = 6;
              try {
                spacing = ts.options().barSpacing || 6;
              } catch {
                /* ignore */
              }
              let xBase: number | null = null;
              try {
                const c = ts.logicalToCoordinate(d.baseIdx as Logical);
                if (c != null && Number.isFinite(c)) xBase = c;
              } catch {
                /* ignore */
              }
              const X = (l: number): number | null => {
                if (xBase == null) return null;
                const c = xBase + (l - d.baseIdx) * spacing;
                return Number.isFinite(c) ? c * hpr : null;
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

              // ① rects（Delta 面板 → 热力图 → 外框 → Void 框）
              for (const r of d.rects) {
                const x1 = X(r.x1),
                  x2 = X(r.x2),
                  yT = Y(r.yTop),
                  yB = Y(r.yBottom);
                if (x1 == null || x2 == null || yT == null || yB == null)
                  continue;
                const l = Math.min(x1, x2),
                  rr2 = Math.max(x1, x2);
                const t = Math.min(yT, yB),
                  b = Math.max(yT, yB);
                if (r.fillColor) {
                  ctx.fillStyle = r.fillColor;
                  ctx.fillRect(l, t, rr2 - l, b - t);
                }
                if (r.borderColor) {
                  ctx.save();
                  ctx.strokeStyle = r.borderColor;
                  ctx.lineWidth = 1 * vpr;
                  if (r.dotted) ctx.setLineDash([2 * hpr, 3 * hpr]);
                  ctx.strokeRect(l, t, rr2 - l, b - t);
                  ctx.restore();
                }
              }
              // ② 水平线（POC 三层 → VAH/VAL/mid）
              for (const s of d.hlines) {
                const x1 = X(s.x1),
                  x2 = X(s.x2),
                  y = Y(s.y);
                if (x1 == null || x2 == null || y == null) continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = Math.max(1, s.width) * vpr;
                if (s.dotted) ctx.setLineDash([2 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x2, y);
                ctx.stroke();
                ctx.restore();
              }
              // ③ 垂直虚线（气泡连接线）
              for (const s of d.vsegs) {
                const x = X(s.x),
                  y1 = Y(s.y1),
                  y2 = Y(s.y2);
                if (x == null || y1 == null || y2 == null) continue;
                ctx.save();
                ctx.strokeStyle = s.color;
                ctx.lineWidth = 1 * vpr;
                if (s.dashed) ctx.setLineDash([3 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(x, y1);
                ctx.lineTo(x, y2);
                ctx.stroke();
                ctx.restore();
              }
              // ④ 气泡圆
              for (const c of d.circles) {
                const x = X(c.x),
                  y = Y(c.y);
                if (x == null || y == null) continue;
                ctx.fillStyle = c.color;
                ctx.beginPath();
                ctx.arc(x, y, Math.max(1, c.r) * vpr, 0, Math.PI * 2);
                ctx.fill();
              }
              // ⑤ 累积曲线（填充 → 描边；各自独立重建路径）
              const tracePath = (coords: Array<{ x: number; y: number }>) => {
                ctx.beginPath();
                ctx.moveTo(coords[0].x, coords[0].y);
                for (let i = 1; i < coords.length; i++) {
                  ctx.lineTo(coords[i].x, coords[i].y);
                }
              };
              for (const p of d.polys) {
                if (!p.pts.length) continue;
                const coords = p.pts
                  .map((pt) => ({ x: X(pt.x), y: Y(pt.y) }))
                  .filter(
                    (c): c is { x: number; y: number } =>
                      c.x != null && c.y != null,
                  );
                if (coords.length < 2) continue;
                ctx.save();
                if (p.fill) {
                  tracePath(coords);
                  ctx.closePath();
                  ctx.fillStyle = p.fill;
                  ctx.fill();
                }
                if (p.stroke) {
                  tracePath(coords);
                  ctx.strokeStyle = p.stroke;
                  ctx.lineWidth = Math.max(1, p.width ?? 2) * vpr;
                  ctx.stroke();
                }
                ctx.restore();
              }
              // ⑥ 气泡量文本
              for (const c of d.circles) {
                if (!c.text) continue;
                const x = X(c.x),
                  y = Y(c.y);
                if (x == null || y == null) continue;
                ctx.save();
                ctx.font = `${Math.round(9 * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                ctx.fillStyle = "#ffffff";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(c.text, x, y);
                ctx.restore();
              }
              // ⑦ 标签（POC / Void / 上方量能 / 下方量能）
              for (const tg of d.tags) {
                const x = X(tg.x),
                  y = Y(tg.y);
                if (x == null || y == null) continue;
                ctx.save();
                const fs = Math.max(9, Math.round(tg.size * vpr));
                ctx.font = `${fs}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                const tw = ctx.measureText(tg.text).width;
                const padX = 6 * vpr;
                const bh = fs * 1.5;
                const bw = tw + padX * 2;
                //let rx = 0,
                //  ry = 0;
                let rx: number,
                    ry: number
                if (tg.anchor === "left") {
                  rx = x + 3 * vpr;
                  ry = y - bh / 2;
                } else if (tg.anchor === "right") {
                  rx = x - 3 * vpr - bw;
                  ry = y - bh / 2;
                } else if (tg.anchor === "top") {
                  rx = x - bw / 2;
                  ry = y - bh - 8 * vpr;
                } else {
                  rx = x - bw / 2;
                  ry = y + 8 * vpr;
                }
                ctx.fillStyle = tg.bg;
                ctx.beginPath();
                const rr3 = (ctx as any).roundRect;
                rr3
                  ? rr3.call(ctx, rx, ry, bw, bh, 3 * vpr)
                  : ctx.rect(rx, ry, bw, bh);
                ctx.fill();
                ctx.fillStyle = tg.fg;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(tg.text, rx + bw / 2, ry + bh / 2);
                ctx.restore();
              }
            });
          },
        }),
      },
    ];
  }
}
