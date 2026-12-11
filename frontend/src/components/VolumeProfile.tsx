// src/components/VolumeProfile.tsx
import { useEffect, useRef, useState } from 'react';
import type { IChartApi, ISeriesApi, LogicalRange } from 'lightweight-charts';
//import { themes } from '../themes';
import type { ThemeType } from '../themes';

interface Props {
  chart: IChartApi | null;
  series: ISeriesApi<'Candlestick'> | null;
  symbol: string;
  data: any[];
  theme: ThemeType;
  adjustType: 'qfq' | 'hfq' | 'none';
}

export default function VolumeProfile({ chart, series, symbol, data, theme, adjustType }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const debounceRef = useRef<any>(null);
  
  const vpvrDataRef = useRef<any>(null);
  const [renderTrigger, setRenderTrigger] = useState(0);
  
  const lastRangeRef = useRef({ start: '', end: '', adjust: '' });

  const fetchVpvr = async (startDate: string, endDate: string) => {
    lastRangeRef.current = { start: startDate, end: endDate, adjust: adjustType };
    
    const apiBase = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8081/api';
    try {
      const res = await fetch(`${apiBase}/vpvr?symbol=${symbol}&start_date=${startDate}&end_date=${endDate}&bins=100&adjust_type=${adjustType}`);
      const json = await res.json();
      
      if (!json.error && json.profile && json.profile.length > 0) {
        vpvrDataRef.current = json;
      } else {
        vpvrDataRef.current = null;
      }
      setRenderTrigger(prev => prev + 1);
    } catch (e) {
      console.error("加载VPVR失败:", e);
    }
  };

  // 1. 监听图表拖拽与缩放，触发防抖请求
  useEffect(() => {
    if (!chart || !data || data.length === 0) return;

    const handleRangeChange = (range: LogicalRange | null) => {
      if (!range) return;
      
      const startIdx = Math.max(0, Math.floor(range.from));
      const endIdx = Math.min(data.length - 1, Math.ceil(range.to));
      
      if (startIdx >= data.length || endIdx < 0) return;
      
      const startDate = String(data[startIdx].trade_date).substring(0, 10);
      const endDate = String(data[endIdx].trade_date).substring(0, 10);

      if (startDate === lastRangeRef.current.start && endDate === lastRangeRef.current.end && adjustType === lastRangeRef.current.adjust) return;

      if (debounceRef.current) clearTimeout(debounceRef.current);
      
      debounceRef.current = setTimeout(() => {
        fetchVpvr(startDate, endDate);
      }, 500);
    };

    chart.timeScale().subscribeVisibleLogicalRangeChange(handleRangeChange);

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleRangeChange);
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [chart, data, symbol, adjustType]); 

  // 2. 自动加载当前视窗的 VPVR 数据
  useEffect(() => {
    if (!chart || !data || data.length === 0) return;

    lastRangeRef.current = { start: '', end: '', adjust: '' };
    
    const timer = setTimeout(() => {
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range) return;

      const startIdx = Math.max(0, Math.floor(range.from));
      const endIdx = Math.min(data.length - 1, Math.ceil(range.to));
      
      if (startIdx >= data.length || endIdx < 0) return;
      
      const startDate = String(data[startIdx].trade_date).substring(0, 10);
      const endDate = String(data[endIdx].trade_date).substring(0, 10);
      
      fetchVpvr(startDate, endDate);
    }, 200);

    return () => clearTimeout(timer);
  }, [symbol, data.length, chart, adjustType]);

  // 监听全局鼠标抬起动作，捕捉分割线拖拽结束
  useEffect(() => {
    const handleMouseUp = () => {
      setTimeout(() => {
        setRenderTrigger(prev => prev + 1);
      }, 50);
    };
    
    document.addEventListener('mouseup', handleMouseUp);
    return () => document.removeEventListener('mouseup', handleMouseUp);
  }, []);

  // 3. 绘制高清 Canvas
  useEffect(() => {
    if (!series || !canvasRef.current || !chart) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawProfile = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      
      const panes = chart.panes();
      const mainPaneHeight = panes.length > 0 ? panes[0].getHeight() : rect.height;

      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr; 
      
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, rect.width, rect.height);
      
      const data = vpvrDataRef.current;
      if (!data || !data.profile || data.profile.length === 0) return;

      const { poc, profile } = data;
      const maxVol = Math.max(...profile.map((p: any) => p.vol));
      
      const rightAxisWidth = 200; 
      const profileStartX = rect.width - rightAxisWidth + 10; 
      const maxBarWidth = rightAxisWidth - 20;

      // 获取主图当前的 Y 轴可见区间
      const visiblePriceRange = series.priceScale().getVisibleRange();
      if (!visiblePriceRange) return;
      
      const mainMinPrice = visiblePriceRange.from;
      const mainMaxPrice = visiblePriceRange.to;
      const mainPriceDiff = mainMaxPrice - mainMinPrice;

      // 获取 VPVR 自身的价格区间
      const vpvrMinPrice = data.min_price;
      const vpvrMaxPrice = data.max_price;
      const vpvrPriceDiff = vpvrMaxPrice - vpvrMinPrice;

      // 映射函数：把真实价格映射成屏幕 Y 坐标
      const mapPriceToY = (realPrice: number) => {
        if (vpvrPriceDiff === 0) return series.priceToCoordinate(mainMinPrice);
        const ratio = (realPrice - vpvrMinPrice) / vpvrPriceDiff;
        const mappedPrice = mainMinPrice + ratio * mainPriceDiff;
        return series.priceToCoordinate(mappedPrice);
      };

      ctx.beginPath();
      ctx.rect(0, 0, rect.width, mainPaneHeight);
      ctx.clip();

      // 4. 绘制直方图
      let maxBarWidthActual = 0; // 记录实际最长柱子的宽度

      profile.forEach((item: any) => {
        const y = mapPriceToY(item.price);
        if (y === null) return;

        const barWidth = (item.vol / maxVol) * maxBarWidth;
        if (barWidth > maxBarWidthActual) {
          maxBarWidthActual = barWidth; // 更新最大宽度
        }

        ctx.fillStyle = theme === 'dark' ? 'rgba(41, 98, 255, 0.4)' : 'rgba(41, 98, 255, 0.6)';
        ctx.fillRect(profileStartX, y - 1.5, barWidth, 3);
      });

      // 5. 绘制绝对的 POC 线 (实线，长度与最长量柱一致)
      const yPoc = mapPriceToY(poc);
      if (yPoc !== null && maxBarWidthActual > 0) {
        ctx.strokeStyle = '#ef5350'; // 红色
        ctx.lineWidth = 2; // 线条粗细
        
        ctx.beginPath();
        ctx.moveTo(profileStartX, yPoc); 
        // 使用实际最长柱子的宽度
        ctx.lineTo(profileStartX + maxBarWidthActual, yPoc); 
        ctx.stroke();
      }

      // 6. 绘制真实价格标注（仅在不复权时隐藏）
      if (adjustType !== 'none') {
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'right'; // 靠右对齐
        ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';

        const yMax = mapPriceToY(vpvrMaxPrice);
        const yMin = mapPriceToY(vpvrMinPrice);
        
        if (yMax !== null) {
          ctx.fillText(`真高: ${vpvrMaxPrice.toFixed(2)}`, profileStartX - 5, yMax + 4);
        }
        if (yMin !== null) {
          ctx.fillText(`真低: ${vpvrMinPrice.toFixed(2)}`, profileStartX - 5, yMin - 4);
        }

        // 标注 POC
        if (yPoc !== null && Math.abs(poc - vpvrMaxPrice) > 0.01 && Math.abs(poc - vpvrMinPrice) > 0.01) {
            ctx.fillStyle = '#ef5350';
            ctx.fillText(`POC: ${poc.toFixed(2)}`, profileStartX - 5, yPoc + 4);
        }
      }
    };

    drawProfile();
    
    const handleRange = () => {
      requestAnimationFrame(drawProfile);
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleRange);

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleRange);
    };
  }, [renderTrigger, series, theme, chart, adjustType]); // 增加 adjustType 依赖

  return (
    <canvas 
      ref={canvasRef} 
      style={{ 
        position: 'absolute', 
        top: 0, 
        left: 0, 
        width: '100%', 
        height: '100%', 
        pointerEvents: 'none', 
        zIndex: 10 // 提升层级，确保文字能盖住网格
      }} 
    />
  );
}