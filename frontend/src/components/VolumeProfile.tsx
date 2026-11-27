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
  
  // 使用 Ref 存储 VPVR 数据，避免触发不必要的 React 重渲染
  const vpvrDataRef = useRef<any>(null);
  const [renderTrigger, setRenderTrigger] = useState(0);
  
  // 记录上一次请求的日期区间，防止重复请求同一区间
  const lastRangeRef = useRef({ start: '', end: '' });

  // 提取的请求逻辑，方便复用
  const fetchVpvr = async (startDate: string, endDate: string) => {
    lastRangeRef.current = { start: startDate, end: endDate };
    try {
      const res = await fetch(`http://127.0.0.1:8081/api/vpvr?symbol=${symbol}&start_date=${startDate}&end_date=${endDate}&bins=100`);
      const json = await res.json();
      
      if (!json.error && json.profile && json.profile.length > 0) {
        vpvrDataRef.current = json;
      } else {
        vpvrDataRef.current = null; // 没有数据则清空
      }
      // 状态自增，触发 Canvas 重绘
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

      // 区间没变则跳过
      if (startDate === lastRangeRef.current.start && endDate === lastRangeRef.current.end) return;

      if (debounceRef.current) clearTimeout(debounceRef.current);
      
      // 用户停止拖拽 500ms 后发起请求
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

  // 2. 核心修复：当切换股票或初始数据加载完成时，自动请求一次 VPVR
  useEffect(() => {
    if (!chart || !data || data.length === 0) return;

    // 清空区间记录，防止被前面的逻辑拦截
    lastRangeRef.current = { start: '', end: '' };
    
    // 延迟 200ms：确保父组件的 fitContent() 已经执行完毕，图表视野已重置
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
  }, [symbol, data.length, chart]); // 监听 symbol 和数据长度

  // 3. 绘制高清 Canvas
  useEffect(() => {
    if (!series || !canvasRef.current || !chart) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawProfile = () => {
      // 适配高分辨率屏幕 (Retina)
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, rect.width, rect.height);
      
      const data = vpvrDataRef.current;
      if (!data || !data.profile || data.profile.length === 0) return;

      const { poc, profile } = data;
      const maxVol = Math.max(...profile.map((p: any) => p.vol));
      
      // 右侧留白区的起点与最大宽度
      const rightAxisWidth = 200; 
      const profileStartX = rect.width - rightAxisWidth + 10; 
      const maxBarWidth = rightAxisWidth - 20;

      profile.forEach((item: any, index: number) => {
        const y1 = series.priceToCoordinate(item.price);
        if (y1 === null) return;

        // 获取下一个档位的价格，通过两点坐标计算真实像素高度
        let nextPrice;
        if (index < profile.length - 1) {
          nextPrice = profile[index + 1].price;
        } else {
          nextPrice = item.price + (item.price - profile[index - 1].price);
        }
        
        const y2 = series.priceToCoordinate(nextPrice);
        
        // 高度 + 1 像素，强行让相邻柱子边缘重叠，消除白缝
        const barHeight = y2 !== null ? Math.abs(y1 - y2) + 1 : 3;

        const barWidth = (item.vol / maxVol) * maxBarWidth;
        
        // POC 为亮红色，普通柱子为半透明蓝色
        if (Math.abs(item.price - poc) < 0.01) {
          ctx.fillStyle = '#ef5350'; 
        } else {
          ctx.fillStyle = theme === 'dark' ? 'rgba(41, 98, 255, 0.4)' : 'rgba(41, 98, 255, 0.6)';
        }
        
        // y1 是中心坐标，向上偏移一半高度以中心对齐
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