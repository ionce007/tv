// src/components/VolumeProfile.tsx
import { useEffect, useRef, useState } from 'react';
import type { IChartApi, ISeriesApi, LogicalRange } from 'lightweight-charts';
import { themes } from '../themes';
import type { ThemeType } from '../themes';

interface Props {
  chart: IChartApi | null;
  series: ISeriesApi<'Candlestick'> | null;
  symbol: string;
  data: any[];
  theme: ThemeType;
}

export default function VolumeProfile({ chart, series, symbol, data, theme }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const debounceRef = useRef<any>(null);
  
  const vpvrDataRef = useRef<any>(null);
  // 用于强制触发重绘
  const [renderTrigger, setRenderTrigger] = useState(0);
  
  const lastRangeRef = useRef({ start: '', end: '' });

  // 提取的请求逻辑
  const fetchVpvr = async (startDate: string, endDate: string) => {
    lastRangeRef.current = { start: startDate, end: endDate };
    try {
      const res = await fetch(`http://127.0.0.1:8081/api/vpvr?symbol=${symbol}&start_date=${startDate}&end_date=${endDate}&bins=100`);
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

      if (startDate === lastRangeRef.current.start && endDate === lastRangeRef.current.end) return;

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
  }, [chart, data, symbol]); 

  // 2. 自动加载当前视窗的 VPVR 数据
  useEffect(() => {
    if (!chart || !data || data.length === 0) return;

    lastRangeRef.current = { start: '', end: '' };
    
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
  }, [symbol, data.length, chart]); 

  // 【新增】：监听全局鼠标抬起动作，捕捉分割线拖拽结束
  useEffect(() => {
    const handleMouseUp = () => {
      // 鼠标松开后，稍微延迟一点点，等底层 Canvas 布局完毕，再强制 VPVR 重绘
      setTimeout(() => {
        setRenderTrigger(prev => prev + 1);
      }, 50);
    };
    
    // 绑定到 document 上，确保无论鼠标在哪里松开都能捕获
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
      
      // 【修复】：动态获取当前主图 Pane 的实际高度，确保直方图只画在主图区域
      const panes = chart.panes();
      const mainPaneHeight = panes.length > 0 ? panes[0].getHeight() : rect.height;

      canvas.width = rect.width * dpr;
      // canvas 高度可以撑满，但我们在绘制时会裁切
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

      // 裁剪绘制区域：仅限主图区域
      ctx.beginPath();
      ctx.rect(0, 0, rect.width, mainPaneHeight);
      ctx.clip();

      profile.forEach((item: any, index: number) => {
        const y1 = series.priceToCoordinate(item.price);
        if (y1 === null) return;

        let nextPrice;
        if (index < profile.length - 1) {
          nextPrice = profile[index + 1].price;
        } else {
          nextPrice = item.price + (item.price - profile[index - 1].price);
        }
        
        const y2 = series.priceToCoordinate(nextPrice);
        const barHeight = y2 !== null ? Math.abs(y1 - y2) + 1 : 3;

        const barWidth = (item.vol / maxVol) * maxBarWidth;
        
        if (Math.abs(item.price - poc) < 0.01) {
          ctx.fillStyle = '#ef5350'; 
        } else {
          ctx.fillStyle = theme === 'dark' ? 'rgba(41, 98, 255, 0.4)' : 'rgba(41, 98, 255, 0.6)';
        }
        
        ctx.fillRect(profileStartX, y1 - barHeight / 2, barWidth, barHeight);
      });
    };

    drawProfile();
    
    const handleRange = () => {
      requestAnimationFrame(drawProfile);
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleRange);

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleRange);
    };
  }, [renderTrigger, series, theme, chart]);

  return (
    <canvas 
      ref={canvasRef} 
      style={{ 
        position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', 
        pointerEvents: 'none', zIndex: 5 
      }} 
    />
  );
}