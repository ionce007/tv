// chart/utils/color.ts —— 颜色小工具（从 KLineChart.tsx 原样外移）
export const hexToRgba = (hex: string, alpha: number): string => {
  const h = hex.replace("#", "");
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

export const safeColor = (v: string, dflt: string): string =>
  /^#[0-9a-fA-F]{6}$/.test(String(v ?? "")) ? String(v) : dflt;
