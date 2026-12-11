// chart/utils/paneTop.ts —— ⚙ 命中检测用：量测各 pane 顶部 y（从 KLineChart.tsx 原样外移）
import type { IChartApi } from "lightweight-charts";

export const measurePaneTops = (
  container: HTMLElement,
  chart: IChartApi,
): number[] => {
  const containerRect = container.getBoundingClientRect();
  const canvases = Array.from(
    container.querySelectorAll("canvas"),
  ) as HTMLCanvasElement[];
  const tops: number[] = [];
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    if (r.width < containerRect.width * 0.5 || r.height < 40) continue;
    const top = r.top - containerRect.top;
    if (!tops.some((t) => Math.abs(t - top) < 3)) tops.push(top);
  }
  tops.sort((a, b) => a - b);
  if (tops.length === chart.panes().length) return tops;
  const fallback: number[] = [];
  try {
    let acc = 0;
    for (const p of chart.panes()) {
      fallback.push(acc);
      acc += p.getHeight();
    }
    return fallback;
  } catch {
    return tops.length > 0 ? tops : [0];
  }
};
