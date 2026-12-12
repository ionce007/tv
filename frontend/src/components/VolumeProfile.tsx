// src/components/VolumeProfile.tsx
// ==============================================================================
// 修改说明（VPVR 性能优化 v4.1：长窗首访「估算垫场 + 轮询换精算」）:
// - v1 基线：模块级 Promise 缓存 / 请求序号保护 / adjustType 去重 /
//   Canvas 按需重分配 / 单 rAF 绘制 / memo
// - v4.1 新增：
//   · 后端长窗首访立即返回日线估算（json.estimated=true），后台线程补算真实直方图写回
//   · 前端收到 estimated：删同窗 Promise 缓存 → 3s 后重取（最多 5 次）→ 精算结果替换
//   · 顶部状态标注：无数据时「VPVR 精算中…」；估算显示时「VPVR 估算 · 精算中…」
//   · 切股/翻页/卸载清理轮询并作废旧在途响应
// ==============================================================================
import { memo, useEffect, useRef, useState } from 'react';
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

const VPVR_BINS = 100;
const VPVR_CACHE_MAX = 128;
const POLL_MAX = 5;   // 估算态最多重取 5 次（约 15s）；超时保持估算显示，下次视窗变化自然重取
const POLL_MS = 3000;

// 模块级 Promise 缓存：VPVR 开关会导致组件重新挂载，组件内缓存会随之失效。
// 缓存 Promise 同时完成两件事：同视窗重复挂载/切股回来不再发网络请求；
// 并发请求同视窗时只发送一次。
const vpvrCache = new Map<string, Promise<any>>();

function vpvrCacheKey(symbol: string, startDate: string, endDate: string): string {
  // key 不含 adjustType：后端始终按真实价格计算
  return `${symbol}|${startDate}|${endDate}|${VPVR_BINS}`;
}

function loadVpvr(symbol: string, startDate: string, endDate: string): Promise<any> {
  const key = vpvrCacheKey(symbol, startDate, endDate);
  const hit = vpvrCache.get(key);
  if (hit) return hit;

  const apiBase = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8081/api';

  const request = (async () => {
    const res = await fetch(
      `${apiBase}/vpvr?symbol=${symbol}` +
        `&start_date=${startDate}&end_date=${endDate}&bins=${VPVR_BINS}`,
    );
    if (!res.ok) {
      throw new Error(`VPVR HTTP ${res.status}`);
    }
    const json = await res.json();
    return !json.error && Array.isArray(json.profile) && json.profile.length > 0
      ? json
      : null;
  })();

  vpvrCache.set(key, request);

  if (vpvrCache.size > VPVR_CACHE_MAX) {
    const oldest = vpvrCache.keys().next().value;
    if (oldest !== undefined) vpvrCache.delete(oldest);
  }

  // 失败不留在缓存中，下次可以立即重试
  request.catch(() => {
    if (vpvrCache.get(key) === request) {
      vpvrCache.delete(key);
    }
  });

  return request;
}

function VolumeProfile({ chart, series, symbol, data, theme, adjustType }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const debounceRef = useRef<any>(null);
  const vpvrDataRef = useRef<any>(null);
  const [renderTrigger, setRenderTrigger] = useState(0);
  const lastRangeRef = useRef({ start: '', end: '', adjust: '' });
  const requestSeqRef = useRef(0);
  const lastSymbolRef = useRef<string | null>(null);
  const pendingRef = useRef(false);       // 在途标记：无数据时画「精算中…」
  const pollTimerRef = useRef<any>(null);
  const pollCountRef = useRef(0);

  const clearVpvrPoll = () => {
    if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    pollTimerRef.current = null;
  };

  const scheduleVpvrPoll = (startDate: string, endDate: string) => {
    clearVpvrPoll();
    if (pollCountRef.current >= POLL_MAX) return;
    pollCountRef.current += 1;
    pollTimerRef.current = setTimeout(() => {
      pollTimerRef.current = null;
      fetchVpvr(startDate, endDate);
    }, POLL_MS);
  };

  const fetchVpvr = async (startDate: string, endDate: string) => {
    lastRangeRef.current = { start: startDate, end: endDate, adjust: adjustType };
    const requestId = ++requestSeqRef.current;
    pendingRef.current = true;
    setRenderTrigger(prev => prev + 1); // 画「精算中…」

    try {
      const json = await loadVpvr(symbol, startDate, endDate);

      // 已切股、翻页或请求了新视窗：旧响应不得覆盖新数据
      if (requestId !== requestSeqRef.current) return;

      vpvrDataRef.current = json;

      if (json?.estimated) {
        // 估算值：后端后台精算中 → 绕过 Promise 缓存，短后重取精算结果
        vpvrCache.delete(vpvrCacheKey(symbol, startDate, endDate));
        scheduleVpvrPoll(startDate, endDate);
      }
    } catch (e) {
      if (requestId !== requestSeqRef.current) return;
      vpvrDataRef.current = null;
      console.error('加载VPVR失败:', e);

      // 失败后允许同视窗重试，而不是被 lastRangeRef 永久挡住
      lastRangeRef.current = { start: '', end: '', adjust: '' };
    } finally {
      if (requestId === requestSeqRef.current) {
        pendingRef.current = false;
        setRenderTrigger(prev => prev + 1);
      }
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

      // 复权切换不触发重算：VPVR 恒按真实价格计算，与 adjustType 无关
      if (
        startDate === lastRangeRef.current.start
        && endDate === lastRangeRef.current.end
      ) {
        return;
      }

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

  // 2. 切股 / 翻页时重新解析当前视窗
  //    - 仅切股清空旧分布（避免串股）；翻页保留旧图，新窗口响应到达后替换（消除空白闪烁）
  //    - 0ms：首屏尽早发起；请求去重已由模块级 Promise 缓存保证
  useEffect(() => {
    if (!chart || !data || data.length === 0) return;

    // 旧视窗的轮询作废（新视窗由本次解析重新决定是否进入估算轮询）
    clearVpvrPoll();
    pollCountRef.current = 0;

    if (lastSymbolRef.current !== symbol) {
      lastSymbolRef.current = symbol;
      vpvrDataRef.current = null;
      pendingRef.current = false; // 旧股在途请求作废
      setRenderTrigger(prev => prev + 1);
    }
    requestSeqRef.current += 1; // 作废旧在途响应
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
    }, 0);
    return () => clearTimeout(timer);
  }, [symbol, data.length, chart]);

  // 卸载清理：定时器不得泄漏到卸载后
  useEffect(() => () => clearVpvrPoll(), []);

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

      // 只有像素尺寸真正变化时才重设，避免每帧重新分配高清画布
      const pixelWidth = Math.max(1, Math.round(rect.width * dpr));
      const pixelHeight = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

      // setTransform 不受前面是否重设 width/height 影响，
      // 也不会像重复 ctx.scale 那样累积缩放
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);

      const data = vpvrDataRef.current;
      if (!data || !data.profile || data.profile.length === 0) {
        if (pendingRef.current) {
          ctx.font = '11px sans-serif';
          ctx.textAlign = 'right';
          ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
          ctx.fillText('VPVR 精算中…', rect.width - 8, 14);
        }
        return;
      }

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

      // 裁剪到主窗格区域；save/restore 防止 clip 跨帧累积
      //（画布尺寸不变时不再重设 width/height，上下文状态不会被自动重置）
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, rect.width, mainPaneHeight);
      ctx.clip();

      // 估算态状态标注：分布照画，顶部黄字提示精算进行中（轮询替换后自动消失）
      if (data.estimated) {
        ctx.font = '11px sans-serif';
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(255, 193, 7, 0.9)';
        ctx.fillText('VPVR 估算 · 精算中…', rect.width - 8, 14);
      }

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
        ctx.moveTo(profileStartX, yPoc); // 使用实际最长柱子的宽度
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

      ctx.restore();
    };

    drawProfile();

    // 可见区间变化合并为单 rAF，避免排队多个绘制回调
    let frame = 0;
    const requestDraw = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        drawProfile();
      });
    };

    const handleRange = () => requestDraw();
    chart.timeScale().subscribeVisibleLogicalRangeChange(handleRange);

    return () => {
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(handleRange);
      if (frame) cancelAnimationFrame(frame);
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

export default memo(VolumeProfile);
