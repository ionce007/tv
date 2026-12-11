// ==============================================================================
// chart/ChartProvider.tsx —— 图表实例生命周期（重构 Step 2：从 KLineChart effect 1 迁入）
// —— 创建时机：React 19 callback-ref（挂载建图 / 清理函数销毁），StrictMode 双挂载幂等
// —— 职责边界：只管 chart + candleSeries + 初始主题 + 主窗格高度 + ResizeObserver；
//    20 来个指标 series 与 7 个 Primitive 的注册留在 KLineChartInner 的注册 effect
// —— 主题 / VPVR 宽度的后续变化仍由消费方 effect 处理（与原实现一致），本组件只取创建期快照
// ==============================================================================
import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { createChart, ColorType, CandlestickSeries } from "lightweight-charts";
import { themes } from "../themes";
import type { ThemeType } from "../themes";
import { ChartInstanceContext } from "./context";
import type { ChartInstance } from "./context";

type Props = {
  theme: ThemeType;
  isVpvrVisible: boolean;
  children: ReactNode;
};

type Created = Omit<ChartInstance, "width">;

export function ChartProvider({ theme, isVpvrVisible, children }: Props) {
  const [instance, setInstance] = useState<Created | null>(null);
  const [width, setWidth] = useState(1000);
  // 创建期快照：只在挂载时读一次（后续变化由消费方 effect 处理，与原实现一致）
  const initialRef = useRef({ theme, isVpvrVisible });

  const attach = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const { theme: t0, isVpvrVisible: vpvr } = initialRef.current;
    const colors = themes[t0];

    const chart = createChart(el, {
      autoSize: true,
      crosshair: { mode: 0 },
      timeScale: { timeVisible: true, secondsVisible: false },
      layout: { fontSize: 12, attributionLogo: false },
      rightPriceScale: { minimumWidth: vpvr ? 200 : 60 },
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      borderVisible: false,
      lastValueVisible: true,
    });
    chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: colors.background },
        textColor: colors.textColor,
      },
      grid: {
        vertLines: { color: colors.gridLines },
        horzLines: { color: colors.gridLines },
      },
    });
    candleSeries.applyOptions({
      upColor: colors.upColor,
      downColor: colors.downColor,
      wickUpColor: colors.upColor,
      wickDownColor: colors.downColor,
    });
    chart.panes()[0].setHeight(400);

    const resizeObserver = new ResizeObserver((entries) => {
      if (entries[0]) setWidth(entries[0].contentRect.width);
    });
    resizeObserver.observe(el);

    setInstance({ chart, candleSeries, containerEl: el });

    // React 19 ref 清理函数：卸载/StrictMode 重挂载时销毁实例
    return () => {
      resizeObserver.disconnect();
      chart.remove();
    };
  }, []);

  const value = useMemo<ChartInstance | null>(
    () => (instance ? { ...instance, width } : null),
    [instance, width],
  );

  return (
    <ChartInstanceContext.Provider value={value}>
      {/* 相对定位容器：chart 画布 + 绝对定位的遮罩/tooltip/VPVR（原 KLineChart 外层包装，containerRef 为死引用已移除） */}
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          overflow: "hidden",
        }}
      >
        <div ref={attach} style={{ width: "100%", height: "100%" }} />
        {children}
      </div>
    </ChartInstanceContext.Provider>
  );
}
