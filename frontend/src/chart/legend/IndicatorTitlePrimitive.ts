// ==============================================================================
// 指标标题 Primitive（逐指标 ⚙ + 分段彩色排布）
// —— 重构 Step 1：从 KLineChart.tsx 原样外移，逻辑零改动
// ==============================================================================
import type {
  ISeriesPrimitive,
  SeriesAttachedParameter,
  IPrimitivePaneRenderer,
  Time,
} from "lightweight-charts";
import type { TitlePart, GearZone } from "../types";

export class IndicatorTitlePrimitive implements ISeriesPrimitive<Time> {
  private _parts: TitlePart[] = [];
  private _gearZones: GearZone[] = [];
  private _color: string = "#000";
  private _bgColor: string = "rgba(30, 34, 45, 0.85)";
  private _requestUpdate?: () => void;

  attached(param: SeriesAttachedParameter<Time>) {
    this._requestUpdate = param.requestUpdate;
  }

  detached() {
    this._requestUpdate = undefined;
  }

  updateText(text: string) {
    this.updateParts(text ? [{ text }] : []);
  }

  updateParts(parts: TitlePart[]) {
    this._parts = parts;
    if (this._requestUpdate) this._requestUpdate();
  }

  updateColor(color: string) {
    this._color = color;
    if (this._requestUpdate) this._requestUpdate();
  }

  updateBgColor(bg: string) {
    this._bgColor = bg;
    if (this._requestUpdate) this._requestUpdate();
  }

  getGearZones(): GearZone[] {
    return this._gearZones;
  }

  paneViews() {
    const self = this;
    return [
      {
        renderer: (): IPrimitivePaneRenderer => ({
          draw: (target: any) => {
            try {
              target.useBitmapCoordinateSpace((scope: any) => {
                const ctx: CanvasRenderingContext2D = scope.context;
                const hpr: number = scope.horizontalPixelRatio || 1;
                const vpr: number = scope.verticalPixelRatio || 1;
                const FONT = `${Math.round(12 * vpr)}px -apple-system, 'Segoe UI', 'Microsoft YaHei', sans-serif`;
                const GEAR = "⚙️";
                const CHIP = { x: 3, y: 3, h: 19 };
                const PAD_X = 5,
                  GAP = 6,
                  SEG_GAP = 12;
                const BASELINE = 18;

                ctx.save();
                ctx.font = FONT;
                ctx.textBaseline = "alphabetic";

                const gearW = ctx.measureText(GEAR).width;
                const segW = self._parts.map((p) =>
                  ctx.measureText(p.text).width,
                );

                let endX = (CHIP.x + PAD_X) * hpr;
                self._parts.forEach((p, i) => {
                  if (p.target) endX += gearW + GAP * hpr;
                  endX +=
                    segW[i] +
                    (i < self._parts.length - 1 ? SEG_GAP * hpr : 0);
                });
                const minEnd =
                  (CHIP.x + PAD_X) * hpr + gearW + GAP * hpr + PAD_X * hpr;
                endX = Math.max(endX + PAD_X * hpr, minEnd);

                if (self._parts.length > 0) {
                  ctx.fillStyle = self._bgColor;
                  const w = endX - CHIP.x * hpr;
                  ctx.beginPath();
                  const rr = (ctx as any).roundRect;
                  rr
                    ? rr.call(
                        ctx,
                        CHIP.x * hpr,
                        CHIP.y * vpr,
                        w,
                        CHIP.h * vpr,
                        3 * vpr,
                      )
                    : ctx.rect(CHIP.x * hpr, CHIP.y * vpr, w, CHIP.h * vpr);
                  ctx.fill();
                }

                const zones: GearZone[] = [];
                let cx = (CHIP.x + PAD_X) * hpr;
                self._parts.forEach((p, i) => {
                  if (p.target) {
                    ctx.fillStyle = self._color;
                    ctx.fillText(GEAR, cx, BASELINE * vpr);
                    zones.push({
                      target: p.target,
                      x1: cx / hpr - 3,
                      x2: (cx + gearW) / hpr + 3,
                      y1: CHIP.y - 2,
                      y2: CHIP.y + CHIP.h + 2,
                    });
                    cx += gearW + GAP * hpr;
                  }
                  ctx.fillStyle = p.color || self._color;
                  ctx.fillText(p.text, cx, BASELINE * vpr);
                  cx +=
                    segW[i] +
                    (i < self._parts.length - 1 ? SEG_GAP * hpr : 0);
                });
                self._gearZones = zones;
                ctx.restore();
              });
            } catch (e) {
              console.warn("图例绘制异常（已忽略，不影响图表其它内容）", e);
            }
          },
        }),
      },
    ];
  }
}
