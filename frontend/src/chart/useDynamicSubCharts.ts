// src/chart/useDynamicSubCharts.ts
// stage-4: dynamic sub-chart effect, moved byte-verbatim from src/components/KLineChart.tsx L974..L1218.
/* eslint-disable max-lines-per-function, react-hooks/exhaustive-deps, @typescript-eslint/no-explicit-any */

import { useEffect } from "react";
import { HistogramSeries, LineSeries } from "lightweight-charts";
import type { IChartApi, ISeriesApi, SeriesType } from "lightweight-charts";
import { themes } from "../themes";
import { IndicatorTitlePrimitive } from "./legend/IndicatorTitlePrimitive";
import { WyckoffDashboardPrimitive } from "./ui/dashboardPrimitive";
import { hexToRgba } from "./utils/color";
import { VOL_MA_COLORS } from "./theme/palette";
import type { KLineChartProps, SubIndicatorType } from "./types";

export function useDynamicSubCharts(
  chart: IChartApi | null,
  subIndicators: KLineChartProps["subIndicators"],
  themeRef: { current: keyof typeof themes },
  activeSubIndicatorsRef: { current: SubIndicatorType[] },
  chartRef: { current: IChartApi | null },
  subSeriesMap: { current: Map<SubIndicatorType, ISeriesApi<SeriesType>[]> },
  subPrimitivesMap: { current: Map<SubIndicatorType, IndicatorTitlePrimitive> },
  subDashPrimitivesMap: { current: Map<SubIndicatorType, WyckoffDashboardPrimitive> },
  updateSubSeriesById: (id: SubIndicatorType) => void,
): void {
  useEffect(() => {
    if (!chartRef.current) return;
    const chart = chartRef.current;
    const colors = themes[themeRef.current];
    const savedRange = chart.timeScale().getVisibleLogicalRange();
    let changed = false;
    const toRemove = activeSubIndicatorsRef.current.filter(
      (id) => !subIndicators.includes(id),
    );
    for (const id of toRemove) {
      const seriesList = subSeriesMap.current.get(id);
      const panesBefore = chart.panes().length;
      if (seriesList) {
        for (const s of seriesList) {
          try {
            chart.removeSeries(s);
          } catch {
            /* 已移除则忽略 */
          }
        }
      }
      if (chart.panes().length === panesBefore) {
        const paneIndex = activeSubIndicatorsRef.current.indexOf(id) + 1;
        try {
          chart.removePane(paneIndex);
        } catch {
          /* ignore */
        }
      }
      subSeriesMap.current.delete(id);
      subPrimitivesMap.current.delete(id);
      subDashPrimitivesMap.current.delete(id);
      activeSubIndicatorsRef.current = activeSubIndicatorsRef.current.filter(
        (x) => x !== id,
      );
      changed = true;
    }
    const toAdd = subIndicators.filter(
      (id) => !activeSubIndicatorsRef.current.includes(id),
    );
    for (const id of toAdd) {
      const paneIndex = activeSubIndicatorsRef.current.length + 1;
      const prim = new IndicatorTitlePrimitive();
      prim.updateColor(colors.textColor);
      prim.updateBgColor(hexToRgba(colors.headerBg, 0.85));
      if (id === "volume") {
        const s = chart.addSeries(
          HistogramSeries,
          {
            priceFormat: { type: "volume" },
            priceScaleId: "vol_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const ma1 = chart.addSeries(
          LineSeries,
          {
            color: VOL_MA_COLORS[0],
            lineWidth: 1,
            priceScaleId: "vol_scale",
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        const ma2 = chart.addSeries(
          LineSeries,
          {
            color: VOL_MA_COLORS[1],
            lineWidth: 1,
            priceScaleId: "vol_scale",
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        const ma3 = chart.addSeries(
          LineSeries,
          {
            color: VOL_MA_COLORS[2],
            lineWidth: 1,
            priceScaleId: "vol_scale",
            lastValueVisible: false,
            priceLineVisible: false,
            crosshairMarkerVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [s, ma1, ma2, ma3]);
        (s as any).attachPrimitive(prim);
      } else if (id === "macd") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceScaleId: "macd_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const d = chart.addSeries(
          LineSeries,
          {
            color: "orange",
            lineWidth: 1,
            priceScaleId: "macd_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const e = chart.addSeries(
          LineSeries,
          {
            color: "yellow",
            lineWidth: 1,
            priceScaleId: "macd_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h, d, e]);
        (h as any).attachPrimitive(prim);
      } else if (id === "kdj") {
        const k = chart.addSeries(
          LineSeries,
          {
            color: "white",
            lineWidth: 1,
            priceScaleId: "kdj_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const d = chart.addSeries(
          LineSeries,
          {
            color: "yellow",
            lineWidth: 1,
            priceScaleId: "kdj_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const j = chart.addSeries(
          LineSeries,
          {
            color: "magenta",
            lineWidth: 1,
            priceScaleId: "kdj_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [k, d, j]);
        (k as any).attachPrimitive(prim);
      } else if (id === "cvd") {
        const l = chart.addSeries(
          LineSeries,
          {
            color: "#2962ff",
            lineWidth: 2,
            priceScaleId: "cvd_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [l]);
        (l as any).attachPrimitive(prim);
      } else if (id === "delta") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceScaleId: "delta_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h]);
        (h as any).attachPrimitive(prim);
      } else if (id === "squeeze") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceScaleId: "sqz_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        const l = chart.addSeries(
          LineSeries,
          {
            color: "yellow",
            lineWidth: 2,
            lineStyle: 1,
            priceScaleId: "sqz_scale",
            lastValueVisible: false,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h, l]);
        (h as any).attachPrimitive(prim);
      } else if (id === "wyckoff") {
        const h = chart.addSeries(
          HistogramSeries,
          {
            priceFormat: { type: "volume" },
            priceScaleId: "wyck_scale",
            lastValueVisible: true,
            priceLineVisible: false,
          },
          paneIndex,
        );
        subSeriesMap.current.set(id, [h]);
        (h as any).attachPrimitive(prim);
        const dash = new WyckoffDashboardPrimitive();
        (h as any).attachPrimitive(dash);
        subDashPrimitivesMap.current.set(id, dash);
      }
      subPrimitivesMap.current.set(id, prim);
      activeSubIndicatorsRef.current.push(id);
      chart.panes()[paneIndex].setHeight(id === "wyckoff" ? 180 : 110);
      updateSubSeriesById(id);
      changed = true;
    }
    if (changed && savedRange) {
      try {
        chart.timeScale().setVisibleLogicalRange(savedRange);
      } catch {
        /* ignore */
      }
    }
  }, [subIndicators, chart]);
}
