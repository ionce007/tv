// ==============================================================================
// 文件名: src/paramRegistry.ts
// 功能说明: 指标参数弹窗注册表（schema 驱动）
//   - ParamDialog 按 fields 通用渲染，不含任何指标特定逻辑
//   - 新增指标参数弹窗：只需在此添加一个描述符，App.tsx / ParamDialog 零改动
//   - 两种参数存储约定：
//     a) 打包式（历史约定）：多字段逗号连接存一个键，如 macd: "12,26,9"（后端契约如此）
//     b) 独立键式（新约定）：每字段独立键，如 avwap_anchor / smc_mode / ...
//   - group 字段：弹窗内按连续同组字段归并出节标题（SMC 面板使用；无 group 不显示节标题）
// ==============================================================================

export type ParamFieldType = "number" | "text" | "date" | "select" | "switch";

export interface ParamField {
  key: string;        // 字段名（独立键式 = indicatorParams 键名；打包式仅作文档）
  label: string;      // 控件旁文字（空串不显示）
  type: ParamFieldType;
  default: string;    // 默认值（"恢复默认"用）
  min?: number;
  step?: number;
  options?: string[]; // select 专用
  muted?: boolean;    // true = 灰色弱化提示文案（如 AVWAP 右侧说明）
  inline?: boolean;   // true = 与上一字段同行（如 Bands 开关 + 倍数输入）
  group?: string;     // ★ 分组节标题（连续同组字段共用一节）
}

export interface ParamDescriptor {
  id: string;
  title: string;      // 主图齿轮(AVWAP)直接用；其余由 resolve 包装为 "[X]指标参数调整 (日线)"
  fields: ParamField[];
  hint?: string;      // fields 为空时的提示文案
  allowRestore?: boolean;  // 显示"恢复默认"（重置为 default，点确定才生效）
  fromParams: (params: Record<string, string>) => string[];  // indicatorParams → 弹窗初值
  toParams: (values: string[]) => Record<string, string>;    // 弹窗确定值 → 写回增量
}

// ---------- 打包式约定辅助 ----------
const splitPacked = (raw: string | undefined, defaults: string[]): string[] => {
  const vals = String(raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return defaults.map((d, i) => vals[i] ?? d);
};
// 全空时不写回（保持旧行为：清空所有字段 = 不改动，避免误触发重算）
const packPacked = (key: string, vals: string[]): Record<string, string> => {
  const cleaned = vals.map((s) => s.trim()).filter(Boolean);
  return cleaned.length > 0 ? { [key]: cleaned.join(",") } : {};
};

const num = (key: string, label: string, def: string, step = 1): ParamField => ({
  key, label, type: "number", default: def, min: 0, step,
});

// ---------- SMC 字段（与 LuxAlgo 参数面板逐项对应，默认值 = 面板默认） ----------
const SMC_FIELDS: ParamField[] = [
  // SMART MONEY CONCEPTS
  { key: "smc_mode", label: "模式", type: "select", default: "Historical", options: ["Historical", "Present"], group: "SMART MONEY CONCEPTS" },
  { key: "smc_style", label: "风格", type: "select", default: "Colored", options: ["Colored", "Monochrome"], group: "SMART MONEY CONCEPTS" },
  { key: "smc_color_candles", label: "Color Candles", type: "switch", default: "off", group: "SMART MONEY CONCEPTS" },
  // REAL TIME INTERNAL STRUCTURE
  { key: "smc_show_internal", label: "Show Internal Structure", type: "switch", default: "on", group: "REAL TIME INTERNAL STRUCTURE" },
  { key: "smc_internal_bull", label: "Bullish Structure", type: "select", default: "All", options: ["All", "BOS", "CHoCH"], group: "REAL TIME INTERNAL STRUCTURE" },
  { key: "smc_internal_bear", label: "Bearish Structure", type: "select", default: "All", options: ["All", "BOS", "CHoCH"], group: "REAL TIME INTERNAL STRUCTURE" },
  { key: "smc_confluence", label: "Confluence Filter", type: "switch", default: "off", group: "REAL TIME INTERNAL STRUCTURE" },
  { key: "smc_internal_label", label: "Internal Label Size", type: "select", default: "tiny", options: ["tiny", "small", "normal"], group: "REAL TIME INTERNAL STRUCTURE" },
  // REAL TIME SWING STRUCTURE
  { key: "smc_show_swing", label: "Show Swing Structure", type: "switch", default: "on", group: "REAL TIME SWING STRUCTURE" },
  { key: "smc_swing_bull", label: "Bullish Structure", type: "select", default: "All", options: ["All", "BOS", "CHoCH"], group: "REAL TIME SWING STRUCTURE" },
  { key: "smc_swing_bear", label: "Bearish Structure", type: "select", default: "All", options: ["All", "BOS", "CHoCH"], group: "REAL TIME SWING STRUCTURE" },
  { key: "smc_swing_label", label: "Swing Label Size", type: "select", default: "small", options: ["tiny", "small", "normal"], group: "REAL TIME SWING STRUCTURE" },
  { key: "smc_show_swing_points", label: "Show Swings Points", type: "switch", default: "off", group: "REAL TIME SWING STRUCTURE" },
  { key: "smc_swings_length", label: "长度(≥10)", type: "number", default: "50", min: 10, inline: true, group: "REAL TIME SWING STRUCTURE" },
  { key: "smc_show_strong_weak", label: "Show Strong/Weak High/Low", type: "switch", default: "on", group: "REAL TIME SWING STRUCTURE" },
  // ORDER BLOCKS
  { key: "smc_show_internal_ob", label: "Internal Order Blocks", type: "switch", default: "on", group: "ORDER BLOCKS" },
  { key: "smc_internal_ob_count", label: "数量(1-20)", type: "number", default: "5", min: 1, inline: true, group: "ORDER BLOCKS" },
  { key: "smc_show_swing_ob", label: "Swing Order Blocks", type: "switch", default: "off", group: "ORDER BLOCKS" },
  { key: "smc_swing_ob_count", label: "数量(1-20)", type: "number", default: "5", min: 1, inline: true, group: "ORDER BLOCKS" },
  { key: "smc_ob_filter", label: "Order Block Filter", type: "select", default: "Atr", options: ["Atr", "Cumulative Mean Range"], group: "ORDER BLOCKS" },
  { key: "smc_ob_mitigation", label: "Order Block Mitigation", type: "select", default: "High/Low", options: ["Close", "High/Low"], group: "ORDER BLOCKS" },
  // EQH/EQL
  { key: "smc_show_equal", label: "Equal High/Low", type: "switch", default: "on", group: "EQH/EQL" },
  { key: "smc_eq_length", label: "Bars Confirmation(≥1)", type: "number", default: "3", min: 1, group: "EQH/EQL" },
  { key: "smc_eq_threshold", label: "Threshold(0~0.5)", type: "number", default: "0.1", min: 0, step: 0.1, group: "EQH/EQL" },
  { key: "smc_eq_label", label: "Label Size", type: "select", default: "tiny", options: ["tiny", "small", "normal"], group: "EQH/EQL" },
  // FAIR VALUE GAPS
  { key: "smc_show_fvg", label: "Fair Value Gaps", type: "switch", default: "off", group: "FAIR VALUE GAPS" },
  { key: "smc_fvg_auto_threshold", label: "Auto Threshold", type: "switch", default: "on", group: "FAIR VALUE GAPS" },
  { key: "smc_fvg_extend", label: "Extend FVG(≥0)", type: "number", default: "1", min: 0, group: "FAIR VALUE GAPS" },
  // HIGHS & LOWS MTF
  { key: "smc_show_daily", label: "Daily", type: "switch", default: "off", group: "HIGHS & LOWS MTF" },
  { key: "smc_show_weekly", label: "Weekly", type: "switch", default: "off", group: "HIGHS & LOWS MTF" },
  { key: "smc_show_monthly", label: "Monthly", type: "switch", default: "off", group: "HIGHS & LOWS MTF" },
  // PREMIUM & DISCOUNT ZONES
  { key: "smc_show_pd", label: "Premium/Discount Zones", type: "switch", default: "off", group: "PREMIUM & DISCOUNT ZONES" },
];

// ---------- 指标描述符 ----------
export const PARAM_DESCRIPTORS: Record<string, ParamDescriptor> = {
  volume: {
    id: "volume", title: "VOL",
    fields: [num("ma1", "日移动平均", "5"), num("ma2", "日移动平均", "10"), num("ma3", "日移动平均", "20")],
    fromParams: (p) => splitPacked(p["vol_ma"], ["5", "10", "20"]),
    toParams: (v) => packPacked("vol_ma", v),
  },
  macd: {
    id: "macd", title: "MACD",
    fields: [num("fast", "快线 EMA 周期", "12"), num("slow", "慢线 EMA 周期", "26"), num("signal", "信号线周期", "9")],
    fromParams: (p) => splitPacked(p["macd"], ["12", "26", "9"]),
    toParams: (v) => packPacked("macd", v),
  },
  kdj: {
    id: "kdj", title: "KDJ",
    fields: [num("n", "N 周期", "9"), num("m1", "M1", "3"), num("m2", "M2", "3")],
    fromParams: (p) => splitPacked(p["kdj"], ["9", "3", "3"]),
    toParams: (v) => packPacked("kdj", v),
  },
  boll: {
    id: "boll", title: "BOLL",
    fields: [num("window", "周期", "20"), num("mult", "标准差倍数", "2.0", 0.1)],
    fromParams: (p) => splitPacked(p["boll"], ["20", "2.0"]),
    toParams: (v) => packPacked("boll", v),
  },
  rsi: {
    id: "rsi", title: "RSI",
    fields: [num("window", "周期", "14")],
    fromParams: (p) => splitPacked(p["rsi"], ["14"]),
    toParams: (v) => packPacked("rsi", v),
  },
  avwap: {
    id: "avwap", title: "AVWAP", allowRestore: true,
    fields: [
      { key: "avwap_anchor", label: "锚定日期（留空 = 上市日）", type: "date", default: "", muted: true },
      { key: "avwap_source", label: "权重价格源", type: "select", default: "hlc3", muted: true,
        options: ["hlc3", "hl2", "ohlc4", "close", "open", "high", "low"] },
      { key: "avwap_bands", label: "Bands", type: "switch", default: "off" },
      { key: "avwap_bands_mult", label: "标准差倍数", type: "number", default: "2.0", min: 0, step: 0.5, muted: true, inline: true },
    ],
    fromParams: (p) => [
      String(p["avwap_anchor"] ?? ""),
      String(p["avwap_source"] ?? "hlc3"),
      String(p["avwap_bands"] ?? "off"),
      String(p["avwap_bands_mult"] ?? "2.0"),
    ],
    // 恒写回 4 键（与旧行为一致）；锚定空串 = 明确的"上市日锚定"，不是"不写回"
    toParams: (v) => ({
      avwap_anchor: (v[0] ?? "").trim(),
      avwap_source: (v[1] ?? "hlc3").trim() || "hlc3",
      avwap_bands: (v[2] ?? "off") === "on" ? "on" : "off",
      avwap_bands_mult: (v[3] ?? "2.0").trim() || "2.0",
    }),
  },
  smc: {
    id: "smc", title: "SMC", allowRestore: true,
    fields: SMC_FIELDS,
    // 全部键恒写回（首次打开即物化默认值；effect 6 的签名已排除 smc_*，不触发网络重取）
    fromParams: (p) => SMC_FIELDS.map((f) => String(p[f.key] ?? f.default)),
    toParams: (v) => Object.fromEntries(SMC_FIELDS.map((f, i) => [f.key, v[i] ?? f.default])),
  },
};

// ---------- 齿轮 target → 描述符解析 ----------
export const resolveParamDescriptor = (
  target: string,
  avwapOn: boolean,
): ParamDescriptor | null => {
  if (target === "main") {
    if (avwapOn) return PARAM_DESCRIPTORS["avwap"];
    return {
      id: "main", title: "主图参数设置", fields: [],
      hint: "提示：勾选主图 AVWAP 后，可在此设置锚定日期、价格源与标准差带。",
      fromParams: () => [], toParams: () => ({}),
    };
  }
  const d = PARAM_DESCRIPTORS[target];
  if (!d) {
    // cvd / delta 等无参指标自动落到通用提示
    return {
      id: target, title: target.toUpperCase(), fields: [],
      hint: "该指标暂无可调参数。",
      fromParams: () => [], toParams: () => ({}),
    };
  }
  return { ...d, title: `[${d.title}]指标参数调整 (日线)` };
};
