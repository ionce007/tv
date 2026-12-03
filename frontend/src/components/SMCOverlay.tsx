// src/components/SMCOverlay.tsx
// SMC 指标覆盖层：使用 SeriesPrimitive 在主图自绘所有元素
// 颜色规范（参考 LuxAlgo SMC 配色）

import { useEffect, useRef } from 'react';
import type {
  IChartApi,
  ISeriesApi,
  Time,
  ISeriesPrimitive,
  SeriesAttachedParameter,
  IPrimitivePaneRenderer,
} from 'lightweight-charts';

export interface SMCData {
  structure: SMCOBStructure[];
  order_blocks: SMCOrderBlock[];
  fvg: SMCFvg[];
  equal_highs_lows: SMCEq[];
  premium_discount: SMCPremiumDiscount | null;
  meta?: {
    swing_length: number;
    total_bars: number;
    first_time: string | null;
    last_time: string | null;
  };
}
interface SMCOBStructure {
  type: 'BOS' | 'CHoCH';
  dir: 'bullish' | 'bearish';
  start_time: string;
  end_time: string;
  price: number;
}
interface SMCOrderBlock {
  dir: 'bullish' | 'bearish';
  top: number;
  bottom: number;
  start_time: string;
  mitigated: boolean;
  mitigated_time: string | null;
  event_type: 'BOS' | 'CHoCH';
}
interface SMCFvg {
  dir: 'bullish' | 'bearish';
  top: number;
  bottom: number;
  start_time: string;
  filled: boolean;
  filled_time: string | null;
}
interface SMCEq {
  type: 'EQH' | 'EQL';
  price: number;
  time: string;
  count: number;
}
interface SMCPremiumDiscount {
  top: number;
  bottom: number;
  mid: number;
  start_time: string;
  end_time: string | null;
}

interface Props {
  chart: IChartApi | null;
  series: ISeriesApi<'Candlestick'> | null;
  data: SMCData | null;
  visible: boolean;
  showStructure?: boolean;
  showOB?: boolean;
  showFVG?: boolean;
  showEQ?: boolean;
  showPD?: boolean;
}

// 主题配色
const COLORS = {
  bull: '#22c55e',
  bullFill: 'rgba(34, 197, 94, 0.12)',
  bear: '#ef4444',
  bearFill: 'rgba(239, 68, 68, 0.12)',
  choch: '#3b82f6',
  eq: '#eab308',
  pdPremium: 'rgba(239, 68, 68, 0.06)',
  pdDiscount: 'rgba(34, 197, 94, 0.06)',
  pdMid: '#6b7280',
};

class SMCPrimitive implements ISeriesPrimitive<Time> {
  data: SMCData | null = null;
  visible = true;
  showStructure = true;
  showOB = true;
  showFVG = true;
  showEQ = true;
  showPD = true;
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<'Candlestick'> | null = null;
  private _requestUpdate?: () => void;

  attach(chart: IChartApi, series: ISeriesApi<'Candlestick'>) {
    this._chart = chart;
    this._series = series;
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this._requestUpdate = param.requestUpdate;
  }

  detached() {
    this._requestUpdate = undefined;
  }

  setData(d: SMCData | null) {
    this.data = d;
    if (this._requestUpdate) this._requestUpdate();
  }

  setOptions(opts: Partial<SMCPrimitive>) {
    Object.assign(this, opts);
    if (this._requestUpdate) this._requestUpdate();
  }

  paneViews() {
    const self = this;
    return [{
      renderer: (): IPrimitivePaneRenderer => ({
        draw: (target: any) => {
          if (!self.visible || !self.data || !self._chart || !self._series) return;
          target.useBitmapCoordinateSpace((scope: any) => {
            const ctx: CanvasRenderingContext2D = scope.context;
            const hpr: number = scope.horizontalPixelRatio || 1;
            const vpr: number = scope.verticalPixelRatio || 1;
            const ts = self._chart!.timeScale();
            const series = self._series!;
            const chartW = ts.width();
            const barSpacing = ts.options().barSpacing || 6;
            
            const price = (p: number) => series.priceToCoordinate(p);
            const timeX = (t: string) => {
              const c = ts.timeToCoordinate(t as Time);
              return c === null ? null : c;
            };

            // ============ 1. Premium / Discount Zones ============
            if (self.showPD && self.data.premium_discount) {
              const pd = self.data.premium_discount;
              const topY = price(pd.top);
              const botY = price(pd.bottom);
              const midY = price(pd.mid);
              if (topY !== null && botY !== null && midY !== null) {
                const startX = timeX(pd.start_time) ?? 0;
                const w = Math.max(chartW - startX, 0);
                if (w > 0) {
                  ctx.fillStyle = COLORS.pdPremium;
                  ctx.fillRect(startX * hpr, topY * vpr, w * hpr, (midY - topY) * vpr);
                  ctx.fillStyle = COLORS.pdDiscount;
                  ctx.fillRect(startX * hpr, midY * vpr, w * hpr, (botY - midY) * vpr);
                  ctx.setLineDash([4 * hpr, 4 * hpr]);
                  ctx.strokeStyle = COLORS.pdMid;
                  ctx.lineWidth = 1 * vpr;
                  ctx.beginPath();
                  ctx.moveTo(startX * hpr, midY * vpr);
                  ctx.lineTo(chartW * hpr, midY * vpr);
                  ctx.stroke();
                  ctx.setLineDash([]);
                }
              }
            }

            // ============ 2. Order Blocks（修复“通天柱”） ============
            if (self.showOB) {
              for (const ob of self.data.order_blocks) {
                const topY = price(ob.top);
                const botY = price(ob.bottom);
                if (topY === null || botY === null) continue;
                const startX = timeX(ob.start_time);
                if (startX === null) continue;
                
                // ★ 修复：限制未失效的延伸宽度
                const maxExtendWidth = 30 * barSpacing; 
                const naturalEndX = ob.mitigated && ob.mitigated_time
                  ? (timeX(ob.mitigated_time) ?? chartW)
                  : (startX + maxExtendWidth); 
                const w = Math.max(naturalEndX - startX, 2);
                
                const isBull = ob.dir === 'bullish';
                ctx.fillStyle = isBull ? COLORS.bullFill : COLORS.bearFill;
                ctx.fillRect(startX * hpr, topY * vpr, w * hpr, (botY - topY) * vpr);
                
                ctx.strokeStyle = isBull ? COLORS.bull : COLORS.bear;
                ctx.lineWidth = 1 * vpr;
                if (ob.mitigated) ctx.setLineDash([3 * hpr, 3 * hpr]);
                ctx.strokeRect(startX * hpr, topY * vpr, w * hpr, (botY - topY) * vpr);
                ctx.setLineDash([]);
                // ★ 如果为了防止重叠，可以删除文字标签（OB）
                // 右上角标签 "OB"
                ctx.font = `bold ${9 * vpr}px -apple-system, sans-serif`;
                ctx.fillStyle = isBull ? COLORS.bull : COLORS.bear;
                const label = ob.mitigated ? 'OB✕' : 'OB';
                ctx.fillText(label, (startX + 3) * hpr, (topY + 10) * vpr);
              }
            }

            // ============ 3. FVG（更浅的矩形 + 虚线边）（修复“通天柱”） ============
            if (self.showFVG) {
              for (const g of self.data.fvg) {
                const topY = price(g.top);
                const botY = price(g.bottom);
                if (topY === null || botY === null) continue;
                const startX = timeX(g.start_time);
                if (startX === null) continue;
                
                // ★ 修复：限制未回补的延伸宽度
                const maxExtendWidth = 20 * barSpacing; 
                const naturalEndX = g.filled && g.filled_time
                  ? (timeX(g.filled_time) ?? chartW)
                  : (startX + maxExtendWidth); 
                const w = Math.max(naturalEndX - startX, 2);
                
                const isBull = g.dir === 'bullish';
                ctx.fillStyle = isBull ? 'rgba(34, 197, 94, 0.05)' : 'rgba(239, 68, 68, 0.05)';
                ctx.fillRect(startX * hpr, topY * vpr, w * hpr, (botY - topY) * vpr);
                ctx.strokeStyle = isBull ? 'rgba(34, 197, 94, 0.3)' : 'rgba(239, 68, 68, 0.3)';
                ctx.lineWidth = 1 * vpr;
                ctx.setLineDash([2 * hpr, 2 * hpr]);
                ctx.strokeRect(startX * hpr, topY * vpr, w * hpr, (botY - topY) * vpr);
                ctx.setLineDash([]);
                // ★ 如果为了防止重叠，可以删除文字标签（FVG）
                ctx.font = `bold ${9 * vpr}px -apple-system, sans-serif`;
                ctx.fillStyle = isBull ? COLORS.bull : COLORS.bear;
                ctx.fillText(g.filled ? 'FVG✕' : 'FVG', (startX + 3) * hpr, (botY - 3) * vpr);
              }
            }

            // ============ 4. Equal Highs / Lows ============
            if (self.showEQ) {
              for (const e of self.data.equal_highs_lows) {
                const y = price(e.price);
                if (y === null) continue;
                const startX = timeX(e.time);
                if (startX === null) continue;
                
                // EQH/EQL 只画 15 根 K 线的宽度即可
                const endX = Math.min(startX + 15 * barSpacing, chartW);
                
                ctx.strokeStyle = COLORS.eq;
                ctx.lineWidth = 1.5 * vpr;
                ctx.setLineDash([6 * hpr, 4 * hpr]);
                ctx.beginPath();
                ctx.moveTo(startX * hpr, y * vpr);
                ctx.lineTo(endX * hpr, y * vpr);
                ctx.stroke();
                ctx.setLineDash([]);
                
                ctx.font = `bold ${10 * vpr}px -apple-system, sans-serif`;
                ctx.fillStyle = COLORS.eq;
                ctx.fillText(e.type, (startX + 4) * hpr, (y - 4) * vpr);
              }
            }

            // ============ 5. Market Structure: BOS / CHoCH ============
            if (self.showStructure) {
              for (const s of self.data.structure) {
                const y = price(s.price);
                if (y === null) continue;
                const startX = timeX(s.start_time);
                const endX = timeX(s.end_time);
                if (startX === null || endX === null) continue;
                
                const isBull = s.dir === 'bullish';
                const isCHoCH = s.type === 'CHoCH';
                const lineColor = isCHoCH ? COLORS.choch : (isBull ? COLORS.bull : COLORS.bear);
                
                ctx.strokeStyle = lineColor;
                ctx.lineWidth = 1.5 * vpr;
                ctx.setLineDash([5 * hpr, 3 * hpr]);
                ctx.beginPath();
                ctx.moveTo(startX * hpr, y * vpr);
                ctx.lineTo(endX * hpr, y * vpr);
                ctx.stroke();
                ctx.setLineDash([]);
                
                ctx.font = `bold ${10 * vpr}px -apple-system, sans-serif`;
                ctx.fillStyle = lineColor;
                const label = isCHoCH ? 'CHoCH' : 'BOS';
                const labelX = endX * hpr + 4 * hpr;
                const labelW = ctx.measureText(label).width;
                const lx = labelX + labelW > chartW * hpr ? labelX - labelW - 8 * hpr : labelX;
                ctx.fillText(label, lx, (y - 4) * vpr);
              }
            }
          });
        }
      })
    }];
  }
}

export default function SMCOverlay({
  chart, series, data, visible,
  showStructure = true, showOB = true, showFVG = true, showEQ = true, showPD = true,
}: Props) {
  const primRef = useRef<SMCPrimitive | null>(null);

  useEffect(() => {
    if (!chart || !series) return;
    const prim = new SMCPrimitive();
    prim.attach(chart, series);
    (series as any).attachPrimitive(prim);
    primRef.current = prim;
    return () => {
      try { (series as any).detachPrimitive(prim); } catch { /* ignore */ }
      primRef.current = null;
    };
  }, [chart, series]);

  useEffect(() => {
    primRef.current?.setData(data);
  }, [data]);

  useEffect(() => {
    primRef.current?.setOptions({
      visible, showStructure, showOB, showFVG, showEQ, showPD,
    });
  }, [visible, showStructure, showOB, showFVG, showEQ, showPD]);

  return null;
}