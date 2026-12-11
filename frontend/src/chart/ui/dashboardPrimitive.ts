// ==============================================================================
// 信息面板（Dashboard）Primitive（含 divider 分隔线支持）
// WYCK / PFT / LIQ 三处复用
// —— 重构 Step 1：从 KLineChart.tsx 原样外移，逻辑零改动
// ==============================================================================
import type {
  ISeriesPrimitive,
  SeriesAttachedParameter,
  IPrimitivePaneRenderer,
  Time,
} from "lightweight-charts";
import type {
  WyckoffDashRow,
  WyckoffDashColors,
  WyckoffDashPosition,
} from "../types";

export class WyckoffDashboardPrimitive implements ISeriesPrimitive<Time> {
  private _rows: WyckoffDashRow[] = [];
  private _colors: WyckoffDashColors | null = null;
  private _position: WyckoffDashPosition = "top-right";
  private _fontPx = 10;
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._requestUpdate = param.requestUpdate;
  }

  detached() {
    this._requestUpdate = undefined;
  }

  update(
    rows: WyckoffDashRow[],
    colors: WyckoffDashColors,
    position: WyckoffDashPosition,
    fontPx: number,
  ) {
    this._rows = rows;
    this._colors = colors;
    this._position = position;
    this._fontPx = fontPx;
    if (this._requestUpdate) this._requestUpdate();
  }

  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            target.useBitmapCoordinateSpace((scope: any) => {
              const rows = self._rows;
              const colors = self._colors;
              if (!rows.length || !colors) return;
              const ctx: CanvasRenderingContext2D = scope.context;
              const hpr: number = scope.horizontalPixelRatio || 1;
              const vpr: number = scope.verticalPixelRatio || 1;
              const paneW: number =
                (scope.mediaSize?.width ??
                  (scope.bitmapSize?.width ?? 0) / hpr) * hpr;
              const paneH: number =
                (scope.mediaSize?.height ??
                  (scope.bitmapSize?.height ?? 0) / vpr) * vpr;
              if (paneW <= 0 || paneH <= 0) return;

              const fs = Math.max(8, Math.round(self._fontPx * vpr));
              ctx.save();
              ctx.font = `${fs}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;

              const padX = Math.round(7 * vpr);
              const rowH = Math.round(self._fontPx * 1.75 * vpr);
              const gap = Math.round(10 * vpr);

              let labelW = 0,
                valueW = 0;
              for (const r of rows) {
                if (r.divider) continue;
                labelW = Math.max(labelW, ctx.measureText(r.label).width);
                valueW = Math.max(
                  valueW,
                  ctx.measureText(r.value ?? "").width,
                );
              }

              const m = Math.round(8 * vpr);
              const tw = Math.min(
                labelW + valueW + gap + padX * 2,
                paneW - 2 * m,
              );
              const th = rows.length * rowH;

              let x0 = self._position.includes("right") ? paneW - m - tw : m;
              x0 = Math.max(m, x0);
              let y0 = self._position.startsWith("top")
                ? m
                : paneH - m - th;
              y0 = Math.max(m, y0);

              ctx.fillStyle = colors.bg;
              ctx.beginPath();
              const rr = (ctx as any).roundRect;
              rr
                ? rr.call(ctx, x0, y0, tw, th, 3 * vpr)
                : ctx.rect(x0, y0, tw, th);
              ctx.fill();
              ctx.strokeStyle = colors.border;
              ctx.lineWidth = 1 * vpr;
              ctx.stroke();

              if (rows[0]?.header) {
                ctx.fillStyle = colors.headerBg;
                ctx.fillRect(x0, y0, tw, rowH);
              }

              ctx.textBaseline = "middle";
              rows.forEach((r, i) => {
                const cy = y0 + i * rowH + rowH / 2;
                if (r.divider) {
                  ctx.strokeStyle = colors.border;
                  ctx.lineWidth = 1 * vpr;
                  ctx.beginPath();
                  ctx.moveTo(x0 + padX, cy);
                  ctx.lineTo(x0 + tw - padX, cy);
                  ctx.stroke();
                  return;
                }
                ctx.textAlign = "left";
                ctx.fillStyle = r.header ? colors.headerText : colors.label;
                ctx.fillText(r.label, x0 + padX, cy);
                ctx.textAlign = "right";
                ctx.fillStyle = r.valueColor ?? colors.value;
                ctx.fillText(r.value ?? "", x0 + tw - padX, cy);
              });
              ctx.restore();
            });
          },
        }),
      },
    ];
  }
}
