// src/components/SmcPrimitive.ts
import type { ISeriesPrimitive, SeriesAttachedParameter, Time, IPrimitivePaneRenderer, IChartApi } from 'lightweight-charts';

export interface SmcMarker {
  type: string;
  time: string;
  top?: number;
  bottom?: number;
  price?: number;
  color?: string;
}

export class SmcPrimitive implements ISeriesPrimitive<Time> {
  private _data: SmcMarker[] = [];
  private _requestUpdate?: () => void;
  private _series: any;
  private _chart: IChartApi | null = null; // ★ 新增：保存 chart 实例

  // ★ 修改：attach 时接收 chart 实例
  constructor(chart: IChartApi) {
    this._chart = chart;
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this._requestUpdate = param.requestUpdate;
    this._series = param.series;
  }

  detached() {
    this._requestUpdate = undefined;
    this._series = null;
  }

  updateData(data: SmcMarker[]) {
    this._data = data;
    if (this._requestUpdate) this._requestUpdate();
  }

  paneViews() {
    const self = this;
    return [{
      renderer: (): IPrimitivePaneRenderer => ({
        draw: (target: any) => {
          if (!self._series || !self._chart || !self._data || self._data.length === 0) return;
          
          target.useBitmapCoordinateSpace((scope: any) => {
            const ctx: CanvasRenderingContext2D = scope.context;
            const hpr: number = scope.horizontalPixelRatio || 1;
            const vpr: number = scope.verticalPixelRatio || 1;
            
            const timeScale = self._chart!.timeScale(); // ★ 修复：使用 chart 实例的 timeScale
            const barSpacing = timeScale.options().barSpacing;

            self._data.forEach(marker => {
              if (!marker.top || !marker.bottom) return;

              const timeX = timeScale.timeToCoordinate(marker.time as Time);
              if (timeX === null || timeX === undefined) return;

              const yTop = self._series.priceToCoordinate(marker.top);
              const yBottom = self._series.priceToCoordinate(marker.bottom);
              if (yTop === null || yBottom === null) return;

              ctx.fillStyle = marker.color || 'rgba(255, 255, 255, 0.15)';
              // 宽度画 5 根 K 线的宽度
              const rectWidth = barSpacing * 5 * hpr; 
              const rectHeight = Math.abs(yTop - yBottom) * vpr;

              ctx.fillRect(timeX * hpr, Math.min(yTop, yBottom) * vpr, rectWidth, rectHeight);
              
              ctx.strokeStyle = marker.type.includes('BULL') ? 'rgba(0, 255, 0, 0.6)' : 'rgba(255, 0, 0, 0.6)';
              ctx.lineWidth = 1 * vpr;
              ctx.strokeRect(timeX * hpr, Math.min(yTop, yBottom) * vpr, rectWidth, rectHeight);
            });
          });
        }
      })
    }];
  }
}