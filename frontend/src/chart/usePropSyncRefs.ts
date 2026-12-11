import { useEffect, useRef } from "react";
import type { KLineChartProps } from "./types";

// moved verbatim from KLineChart: props-to-refs sync (10 useRef + 10 useEffect)
export function usePropSyncRefs(
  props: Pick<KLineChartProps, "symbol" | "theme" | "overlays" | "subIndicators" | "anchorDate" | "stockName" | "indicatorParams" | "onSwitchSymbol" | "onOpenParams" | "adjustType">,
) {
  const {
    symbol,
    theme,
    overlays,
    subIndicators,
    anchorDate,
    stockName,
    indicatorParams,
    onSwitchSymbol,
    onOpenParams,
    adjustType,
  } = props;

  const symbolRef = useRef(symbol);
  const themeRef = useRef(theme);
  const overlaysRef = useRef(overlays);
  const subIndicatorsRef = useRef(subIndicators);
  const anchorDateRef = useRef(anchorDate);
  const stockNameRef = useRef(stockName);
  const paramsRef = useRef(indicatorParams);
  const onSwitchSymbolRef = useRef(onSwitchSymbol);
  const onOpenParamsRef = useRef(onOpenParams);
  const adjustTypeRef = useRef(adjustType);

  useEffect(() => {
    symbolRef.current = symbol;
  }, [symbol]);
  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);
  useEffect(() => {
    overlaysRef.current = overlays;
  }, [overlays]);
  useEffect(() => {
    subIndicatorsRef.current = subIndicators;
  }, [subIndicators]);
  useEffect(() => {
    anchorDateRef.current = anchorDate;
  }, [anchorDate]);
  useEffect(() => {
    stockNameRef.current = stockName;
  }, [stockName]);
  useEffect(() => {
    paramsRef.current = indicatorParams;
  }, [indicatorParams]);
  useEffect(() => {
    onSwitchSymbolRef.current = onSwitchSymbol;
  }, [onSwitchSymbol]);
  useEffect(() => {
    onOpenParamsRef.current = onOpenParams;
  }, [onOpenParams]);
  useEffect(() => {
    adjustTypeRef.current = adjustType;
  }, [adjustType]);

  return {
    symbolRef,
    themeRef,
    overlaysRef,
    subIndicatorsRef,
    anchorDateRef,
    stockNameRef,
    paramsRef,
    onSwitchSymbolRef,
    onOpenParamsRef,
    adjustTypeRef,
  };
}
