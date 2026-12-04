// src/paramRegistry.ts
// ==============================================================================
// 参数弹窗注册表（schema 驱动）
// 修改说明（新增 流动性结构与订单流）:
// - ★ 新增 liquidity 描述符：主图图例齿轮 target="liquidity"，五组字段对齐 Pine
//   inputs（量能分布设置 / 可视化 / Delta 背景 / 异常量气泡 / 信息面板）
// - Delta 数据源自动探测：优先逐笔成交（/ticks），无则日K线估算（前端处理）
// - 其余描述符保持不变（AVWAP 默认锚定 = 最近一年）
// ==============================================================================

export type FieldType = "number" | "text" | "switch" | "select" | "color";

export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  def: string;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  onValue?: string;
  offValue?: string;
  group?: string;
  hint?: string;
  requiresAvwap?: boolean;
}

export interface ParamDescriptor {
  id: string;
  title: string;
  fields: FieldDef[];
  hint?: string;
  allowRestore?: boolean;
  fromParams: (params: Record<string, any>) => Record<string, string>;
  toParams: (vals: Record<string, string>) => Record<string, string>;
}

// ============ AVWAP 默认锚定：最近一年（当前日期年份 - 1） ============
export const getDefaultAvwapAnchor = (): string => {
  const now = new Date();
  const y = now.getFullYear() - 1;
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return m === "02" && d === "29" ? `${y}-02-28` : `${y}-${m}-${d}`;
};

// ============ 工具：数值规整 ============
const normInt = (v: string, min = 1, max = 9999): string => {
  const s = String(v ?? "").trim();
  if (!s) return "";
  const n = Math.floor(Number(s));
  if (!Number.isFinite(n)) return "";
  return String(Math.max(min, Math.min(max, n)));
};

const normFloat = (v: string, min = 0, max = 100, step = 0.1): string => {
  const s = String(v ?? "").trim();
  if (!s) return "";
  const n = Number(s);
  if (!Number.isFinite(n)) return "";
  return String(Math.max(min, Math.min(max, Math.round(n / step) * step)));
};

const normColor = (v: string, def: string): string =>
  /^#[0-9a-fA-F]{6}$/.test(String(v ?? "").trim()) ? String(v).trim() : def;

// ============ 打包式字段辅助 ============
const packFrom = (params: Record<string, any>, key: string, def: string, slots: number): Record<string, string> => {
  const raw = String(params[key] ?? def).split(",").map((s) => s.trim());
  const out: Record<string, string> = {};
  for (let i = 0; i < slots; i++) out[`${key}#${i}`] = raw[i] ?? "";
  return out;
};
const packTo = (vals: Record<string, string>, key: string, slots: number): string => {
  const parts: string[] = [];
  for (let i = 0; i < slots; i++) parts.push(String(vals[`${key}#${i}`] ?? "").trim());
  return parts.filter(Boolean).join(",");
};

// ==============================================================================
// SMA / KAMA 通用生成器
// ==============================================================================
interface MultiLineCfg {
  id: string;
  title: string;
  prefix: string;
  defWins: number[];
  minPeriod: number;
  maxPeriod: number;
  hint: string;
}

const makeMultiLineDescriptor = (cfg: MultiLineCfg): ParamDescriptor => {
  const { prefix, defWins, minPeriod, maxPeriod } = cfg;
  const cntKey = `${prefix}_count`;
  const winKeys = [1, 2, 3, 4].map((i) => `${prefix}_w${i}`);
  const defCount = String(defWins.length);

  const winField = (i: number): FieldDef => ({
    key: winKeys[i],
    label: `第 ${i + 1} 条周期`,
    type: "number",
    def: defWins[i] !== undefined ? String(defWins[i]) : "",
    min: minPeriod,
    max: maxPeriod,
    step: 1,
    group: "各条周期",
  });

  return {
    id: cfg.id,
    title: cfg.title,
    hint: cfg.hint,
    allowRestore: true,
    fields: [
      { key: cntKey, label: "绘制条数", type: "select", options: ["1", "2", "3", "4"], def: defCount, group: "基础" },
      winField(0), winField(1), winField(2), winField(3),
    ],
    fromParams: (p) => {
      const out: Record<string, string> = { [cntKey]: String(p[cntKey] ?? defCount) };
      winKeys.forEach((k, i) => {
        out[k] = String(p[k] ?? (defWins[i] !== undefined ? String(defWins[i]) : ""));
      });
      return out;
    },
    toParams: (v) => {
      const out: Record<string, string> = { [cntKey]: normInt(v[cntKey], 1, 4) || defCount };
      winKeys.forEach((k) => { out[k] = normInt(v[k], minPeriod, maxPeriod); });
      return out;
    },
  };
};

// ==============================================================================
// 全部指标描述符
// ==============================================================================
const REGISTRY: Record<string, ParamDescriptor> = {
  // ============ SMA ============
  sma: makeMultiLineDescriptor({
    id: "sma",
    title: "SMA 均线参数",
    prefix: "sma",
    defWins: [20, 60],
    minPeriod: 1,
    maxPeriod: 500,
    hint: "「绘制条数」选择 1~4 条；每条周期独立设置（如 10/20/30/60）。颜色由前端色板自动分配。",
  }),

  // ============ KAMA ============
  kama: makeMultiLineDescriptor({
    id: "kama",
    title: "KAMA 自适应均线参数",
    prefix: "kama",
    defWins: [10],
    minPeriod: 2,
    maxPeriod: 500,
    hint: "「绘制条数」选择 1~4 条；每条周期独立设置。颜色由前端色板自动分配。",
  }),

  // ============ BOLL ============
  boll: {
    id: "boll",
    title: "BOLL 布林带参数",
    fields: [
      { key: "boll#0", label: "窗口", type: "number", def: "20", min: 2, max: 200, step: 1, group: "周期" },
      { key: "boll#1", label: "标准差倍数", type: "number", def: "2.0", min: 0.5, max: 5, step: 0.1, group: "周期" },
    ],
    allowRestore: true,
    fromParams: (p) => packFrom(p, "boll", "20,2.0", 2),
    toParams: (v) => ({ boll: packTo(v, "boll", 2) }),
  },

  // ============ AVWAP ============
  avwap: {
    id: "avwap",
    title: "AVWAP 锚定成交量加权均价",
    fields: [
      {
        key: "avwap_anchor", label: "锚定日期", type: "text",
        def: "", group: "锚定",
        hint: "默认 = 最近一年（年份-1）；清空 = 上市日；格式 YYYY-MM-DD",
      },
      { key: "avwap_source", label: "价格源", type: "select", options: ["hlc3", "hl2", "ohlc4", "close", "open", "high", "low"], def: "hlc3", group: "锚定" },
      { key: "avwap_bands", label: "标准差带", type: "switch", def: "off", group: "标准差带" },
      { key: "avwap_bands_mult", label: "标准差倍数", type: "number", def: "2.0", min: 0, max: 10, step: 0.5, group: "标准差带", requiresAvwap: true },
    ],
    allowRestore: true,
    fromParams: (p) => ({
      avwap_anchor: p.avwap_anchor != null ? String(p.avwap_anchor) : getDefaultAvwapAnchor(),
      avwap_source: String(p.avwap_source ?? "hlc3"),
      avwap_bands: String(p.avwap_bands ?? "off"),
      avwap_bands_mult: String(p.avwap_bands_mult ?? "2.0"),
    }),
    toParams: (v) => {
      const out: Record<string, string> = {
        avwap_anchor: String(v.avwap_anchor ?? "").trim(),
        avwap_source: String(v.avwap_source ?? "hlc3"),
        avwap_bands: String(v.avwap_bands ?? "off"),
      };
      if ("avwap_bands_mult" in v) {
        out.avwap_bands_mult = normFloat(v.avwap_bands_mult, 0, 10, 0.5) || "2.0";
      }
      return out;
    },
  },

  // ============ SMC ============
  smc: {
    id: "smc",
    title: "SMC 智能货币概念参数",
    hint: "纯前端计算，参数变化不触发网络请求。K 线染色开启后按内部趋势染色（Profitunity 区域染色开启时将被覆盖）。",
    allowRestore: true,
    fields: [
      { key: "smc_mode", label: "显示模式", type: "select", options: ["历史", "当前"], def: "历史", group: "通用" },
      { key: "smc_style", label: "配色风格", type: "select", options: ["彩色", "单色"], def: "彩色", group: "通用" },
      { key: "smc_color_candles", label: "K 线染色", type: "switch", def: "off", group: "通用" },
      { key: "smc_swings_length", label: "摆动长度", type: "number", def: "50", min: 10, max: 300, step: 1, group: "结构（破构 / 性质转变）" },
      { key: "smc_confluence", label: "汇聚过滤", type: "switch", def: "off", group: "结构（破构 / 性质转变）" },
      { key: "smc_show_internal", label: "显示内部结构", type: "switch", def: "on", group: "结构（破构 / 性质转变）" },
      { key: "smc_show_swing", label: "显示主级结构", type: "switch", def: "on", group: "结构（破构 / 性质转变）" },
      { key: "smc_internal_bull", label: "内部多头信号", type: "select", options: ["全部", "结构破坏", "性质转变"], def: "全部", group: "结构（破构 / 性质转变）" },
      { key: "smc_internal_bear", label: "内部空头信号", type: "select", options: ["全部", "结构破坏", "性质转变"], def: "全部", group: "结构（破构 / 性质转变）" },
      { key: "smc_swing_bull", label: "主级多头信号", type: "select", options: ["全部", "结构破坏", "性质转变"], def: "全部", group: "结构（破构 / 性质转变）" },
      { key: "smc_swing_bear", label: "主级空头信号", type: "select", options: ["全部", "结构破坏", "性质转变"], def: "全部", group: "结构（破构 / 性质转变）" },
      { key: "smc_internal_label", label: "内部标签字号", type: "select", options: ["极小", "小", "普通"], def: "极小", group: "结构（破构 / 性质转变）" },
      { key: "smc_swing_label", label: "主级标签字号", type: "select", options: ["极小", "小", "普通"], def: "小", group: "结构（破构 / 性质转变）" },
      { key: "smc_show_swing_points", label: "显示摆动点（高高/低低等）", type: "switch", def: "off", group: "摆动点" },
      { key: "smc_ob_filter", label: "订单块过滤", type: "select", options: ["ATR", "累计平均波幅"], def: "ATR", group: "订单块" },
      { key: "smc_ob_mitigation", label: "订单块失效判定", type: "select", options: ["最高/最低价", "收盘价"], def: "最高/最低价", group: "订单块" },
      { key: "smc_show_internal_ob", label: "显示内部订单块", type: "switch", def: "on", group: "订单块" },
      { key: "smc_internal_ob_count", label: "内部订单块数量上限", type: "number", def: "5", min: 1, max: 20, step: 1, group: "订单块" },
      { key: "smc_show_swing_ob", label: "显示主级订单块", type: "switch", def: "off", group: "订单块" },
      { key: "smc_swing_ob_count", label: "主级订单块数量上限", type: "number", def: "5", min: 1, max: 20, step: 1, group: "订单块" },
      { key: "smc_eq_length", label: "等高/等低窗口", type: "number", def: "3", min: 1, max: 30, step: 1, group: "等高 / 等低" },
      { key: "smc_eq_threshold", label: "等高/等低阈值 (%)", type: "number", def: "0.1", min: 0, max: 5, step: 0.05, group: "等高 / 等低" },
      { key: "smc_show_equal", label: "显示等高 / 等低", type: "switch", def: "on", group: "等高 / 等低" },
      { key: "smc_eq_label", label: "等高/等低标签字号", type: "select", options: ["极小", "小", "普通"], def: "极小", group: "等高 / 等低" },
      { key: "smc_fvg_auto_threshold", label: "FVG 自动阈值", type: "switch", def: "off", group: "公允价值缺口（FVG）" },
      { key: "smc_show_fvg", label: "显示 FVG", type: "switch", def: "off", group: "公允价值缺口（FVG）" },
      { key: "smc_fvg_extend", label: "FVG 延伸K线数", type: "number", def: "1", min: 0, max: 50, step: 1, group: "公允价值缺口（FVG）" },
      { key: "smc_show_strong_weak", label: "显示强 / 弱高低点", type: "switch", def: "on", group: "强 / 弱高低点" },
      { key: "smc_show_pd", label: "显示溢价 / 折价区", type: "switch", def: "off", group: "溢价 / 折价区" },
      { key: "smc_show_daily", label: "显示前日高 / 前日低", type: "switch", def: "off", group: "多周期高低点" },
      { key: "smc_show_weekly", label: "显示前周高 / 前周低", type: "switch", def: "off", group: "多周期高低点" },
      { key: "smc_show_monthly", label: "显示前月高 / 前月低", type: "switch", def: "off", group: "多周期高低点" },
    ],
    fromParams: (p) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.smc.fields) {
        if (f.requiresAvwap) continue;
        out[f.key] = String(p[f.key] ?? f.def);
      }
      return out;
    },
    toParams: (v) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.smc.fields) {
        if (f.requiresAvwap) continue;
        const val = String(v[f.key] ?? f.def);
        if (f.type === "number") {
          const min = f.min ?? 0, max = f.max ?? 9999, step = f.step ?? 1;
          out[f.key] = step < 1 ? (normFloat(val, min, max, step) || f.def) : (normInt(val, min, max) || f.def);
        } else {
          out[f.key] = val;
        }
      }
      return out;
    },
  },

  // ============ WYCK(威科夫波动与成交量) ============
  wyckoff: {
    id: "wyckoff",
    title: "WYCK(威科夫波动与成交量) 参数",
    hint: "威科夫波动与成交量研究：副图柱状显示动态波动量（按相对量渐变着色），主图绘制波动折线与量标签，并内嵌信息面板。纯前端计算，参数变化即时生效、不触发网络请求。",
    allowRestore: true,
    fields: [
      { key: "wyckoff_threshold_mode", label: "反转阈值类型", type: "select", options: ["ATR 倍数", "百分比", "点数"], def: "ATR 倍数", group: "波动检测" },
      { key: "wyckoff_atr_mult", label: "ATR 倍数", type: "number", def: "2", min: 0.1, max: 20, step: 0.25, group: "波动检测" },
      { key: "wyckoff_atr_length", label: "ATR 周期", type: "number", def: "14", min: 1, max: 200, step: 1, group: "波动检测" },
      { key: "wyckoff_percent", label: "反转百分比 (%)", type: "number", def: "1", min: 0.01, max: 50, step: 0.25, group: "波动检测" },
      { key: "wyckoff_points", label: "反转点数", type: "number", def: "10", min: 0, max: 10000, step: 0.5, group: "波动检测" },
      { key: "wyckoff_source", label: "波动价格源", type: "select", options: ["影线", "收盘价"], def: "影线", group: "波动检测" },
      { key: "wyckoff_tolerance", label: "对比容差 (%)", type: "number", def: "0", min: 0, max: 50, step: 1, group: "波动对比" },
      { key: "wyckoff_tag_reads", label: "标注波动读数", type: "switch", def: "on", group: "波动对比" },
      { key: "wyckoff_show_dash", label: "显示信息面板", type: "switch", def: "on", group: "信息面板" },
      { key: "wyckoff_dash_pos", label: "面板位置", type: "select", options: ["右上", "左上", "右下", "左下"], def: "右上", group: "信息面板" },
      { key: "wyckoff_dash_size", label: "面板字号", type: "select", options: ["极小", "小", "普通"], def: "小", group: "信息面板" },
      { key: "wyckoff_show_zigzag", label: "主图波动折线", type: "switch", def: "on", group: "样式" },
      { key: "wyckoff_zigzag_width", label: "折线宽度", type: "number", def: "2", min: 1, max: 5, step: 1, group: "样式" },
      { key: "wyckoff_show_provisional", label: "显示动态波动", type: "switch", def: "on", group: "样式" },
      { key: "wyckoff_show_labels", label: "波动量标签", type: "switch", def: "on", group: "样式" },
      { key: "wyckoff_label_detail", label: "标签详情", type: "select", options: ["成交量", "成交量 + 推进幅度 + 时长"], def: "成交量", group: "样式" },
      { key: "wyckoff_label_size", label: "标签字号", type: "select", options: ["极小", "小", "普通"], def: "小", group: "样式" },
      { key: "wyckoff_bull_color", label: "买方波动颜色", type: "color", def: "#089981", group: "样式" },
      { key: "wyckoff_bear_color", label: "卖方波动颜色", type: "color", def: "#f23645", group: "样式" },
      { key: "wyckoff_shade_columns", label: "按相对量渐变柱色", type: "switch", def: "on", group: "样式" },
    ],
    fromParams: (p) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.wyckoff.fields) out[f.key] = String(p[f.key] ?? f.def);
      return out;
    },
    toParams: (v) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.wyckoff.fields) {
        const val = String(v[f.key] ?? f.def);
        if (f.type === "number") {
          const min = f.min ?? 0, max = f.max ?? 9999, step = f.step ?? 1;
          out[f.key] = step < 1 ? (normFloat(val, min, max, step) || f.def) : (normInt(val, min, max) || f.def);
        } else if (f.type === "color") {
          out[f.key] = normColor(val, f.def);
        } else {
          out[f.key] = val;
        }
      }
      return out;
    },
  },

  // ============ Profitunity(利润统一) ============
  profitunity: {
    id: "profitunity",
    title: "Profitunity(利润统一) 参数",
    hint: "比尔·威廉斯利润统一系统：鳄鱼线 + 威廉区域染色 + 三位智者入场与交易管理标注 + 信息面板。纯前端计算，参数变化即时生效、不触发网络请求。区域K线染色优先级高于 SMC 的 K 线染色。",
    allowRestore: true,
    fields: [
      { key: "profitunity_jaw_len", label: "下颌周期", type: "number", def: "13", min: 1, max: 200, step: 1, group: "鳄鱼线（Alligator）" },
      { key: "profitunity_jaw_off", label: "下颌位移", type: "number", def: "8", min: 0, max: 100, step: 1, group: "鳄鱼线（Alligator）" },
      { key: "profitunity_teeth_len", label: "牙齿周期", type: "number", def: "8", min: 1, max: 200, step: 1, group: "鳄鱼线（Alligator）" },
      { key: "profitunity_teeth_off", label: "牙齿位移", type: "number", def: "5", min: 0, max: 100, step: 1, group: "鳄鱼线（Alligator）" },
      { key: "profitunity_lips_len", label: "嘴唇周期", type: "number", def: "5", min: 1, max: 200, step: 1, group: "鳄鱼线（Alligator）" },
      { key: "profitunity_lips_off", label: "嘴唇位移", type: "number", def: "3", min: 0, max: 100, step: 1, group: "鳄鱼线（Alligator）" },
      { key: "profitunity_side", label: "交易方向", type: "select", options: ["多空", "仅多", "关闭"], def: "多空", group: "智者入场" },
      { key: "profitunity_use_wm1", label: "第一智者（背离K线）", type: "switch", def: "on", group: "智者入场" },
      { key: "profitunity_angulation", label: "背离K线张口距离（ATR）", type: "number", def: "1", min: 0, max: 10, step: 0.25, group: "智者入场" },
      { key: "profitunity_use_wm2", label: "第二智者（AO 连续三根）", type: "switch", def: "on", group: "智者入场" },
      { key: "profitunity_use_wm3", label: "第三智者（分形突破）", type: "switch", def: "on", group: "智者入场" },
      { key: "profitunity_zone_filter", label: "区域过滤", type: "switch", def: "on", group: "智者入场" },
      { key: "profitunity_exit_mode", label: "移动退出", type: "select", options: ["收盘穿越牙齿线", "反向分形"], def: "收盘穿越牙齿线", group: "交易管理" },
      { key: "profitunity_show_alligator", label: "鳄鱼线", type: "switch", def: "on", group: "样式" },
      { key: "profitunity_show_fractals", label: "分形标记", type: "switch", def: "on", group: "样式" },
      { key: "profitunity_show_stops", label: "挂单触发位", type: "switch", def: "on", group: "样式" },
      { key: "profitunity_zone_bars", label: "区域K线染色", type: "switch", def: "on", group: "样式" },
      { key: "profitunity_show_trades", label: "交易标注", type: "switch", def: "on", group: "样式" },
      { key: "profitunity_bull_color", label: "绿区", type: "color", def: "#089981", group: "样式" },
      { key: "profitunity_bear_color", label: "红区", type: "color", def: "#f23645", group: "样式" },
      { key: "profitunity_gray_color", label: "灰区", type: "color", def: "#787b86", group: "样式" },
      { key: "profitunity_jaw_color", label: "下颌颜色", type: "color", def: "#ab47bc", group: "样式" },
      { key: "profitunity_teeth_color", label: "牙齿颜色", type: "color", def: "#ff9800", group: "样式" },
      { key: "profitunity_lips_color", label: "嘴唇颜色", type: "color", def: "#ffd700", group: "样式" },
      { key: "profitunity_show_dash", label: "显示信息面板", type: "switch", def: "on", group: "信息面板" },
      { key: "profitunity_dash_pos", label: "面板位置", type: "select", options: ["右上", "左上", "右下", "左下"], def: "右上", group: "信息面板" },
      { key: "profitunity_dash_size", label: "面板字号", type: "select", options: ["极小", "小", "普通"], def: "小", group: "信息面板" },
    ],
    fromParams: (p) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.profitunity.fields) out[f.key] = String(p[f.key] ?? f.def);
      return out;
    },
    toParams: (v) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.profitunity.fields) {
        const val = String(v[f.key] ?? f.def);
        if (f.type === "number") {
          const min = f.min ?? 0, max = f.max ?? 9999, step = f.step ?? 1;
          out[f.key] = step < 1 ? (normFloat(val, min, max, step) || f.def) : (normInt(val, min, max) || f.def);
        } else if (f.type === "color") {
          out[f.key] = normColor(val, f.def);
        } else {
          out[f.key] = val;
        }
      }
      return out;
    },
  },

  // ============ 斐波那契移动止损 ============
  fibstop: {
    id: "fibstop",
    title: "斐波那契移动止损(Fibonacci Trailing Stop) 参数",
    hint: "以最近两个摆动点构建斐波那契插值区，移动止损在区间回撤位棘轮推进，突破触发价后翻转方向。纯前端计算，参数变化即时生效、不触发网络请求。",
    allowRestore: true,
    fields: [
      { key: "fibstop_L", label: "左翼K线数 (L)", type: "number", def: "20", min: 1, max: 500, step: 1, group: "摆动" },
      { key: "fibstop_R", label: "右翼K线数 (R)", type: "number", def: "1", min: 1, max: 100, step: 1, group: "摆动" },
      { key: "fibstop_labels", label: "摆动点标签", type: "switch", def: "off", group: "摆动" },
      {
        key: "fibstop_level", label: "斐波那契层级", type: "select",
        options: ["-0.5", "-0.382", "-0.236", "0", "0.236", "0.382", "0.5", "0.618"],
        def: "-0.382", group: "斐波那契移动止损",
        hint: "止损位 = 摆动区间按该比例收缩后的回撤位",
      },
      { key: "fibstop_custom", label: "使用自定义层级", type: "switch", def: "off", group: "斐波那契移动止损" },
      { key: "fibstop_custom_level", label: "自定义层级值", type: "number", def: "1.618", min: -10, max: 10, step: 0.001, group: "斐波那契移动止损" },
      { key: "fibstop_trigger", label: "触发源", type: "select", options: ["收盘价", "影线"], def: "收盘价", group: "斐波那契移动止损" },
      { key: "fibstop_up_color", label: "上行颜色", type: "color", def: "#089981", group: "斐波那契移动止损" },
      { key: "fibstop_down_color", label: "下行颜色", type: "color", def: "#f23645", group: "斐波那契移动止损" },
      { key: "fibstop_show_fib", label: "最新斐波那契", type: "switch", def: "on", group: "斐波那契区" },
      { key: "fibstop_f0_color", label: "近端外侧区颜色", type: "color", def: "#089981", group: "斐波那契区" },
      { key: "fibstop_fm_color", label: "中区颜色", type: "color", def: "#1e42b0", group: "斐波那契区" },
      { key: "fibstop_f1_color", label: "远端外侧区颜色", type: "color", def: "#f23645", group: "斐波那契区" },
      {
        key: "fibstop_shadows", label: "阴影", type: "switch", def: "on", group: "斐波那契区",
        hint: "开启 = 渐变阴影带（历史区间持久显示）；关闭 = 当前区实色填充 + 止损阴影带",
      },
    ],
    fromParams: (p) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.fibstop.fields) out[f.key] = String(p[f.key] ?? f.def);
      return out;
    },
    toParams: (v) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.fibstop.fields) {
        const val = String(v[f.key] ?? f.def);
        if (f.type === "number") {
          const min = f.min ?? 0, max = f.max ?? 9999, step = f.step ?? 1;
          out[f.key] = step < 1 ? (normFloat(val, min, max, step) || f.def) : (normInt(val, min, max) || f.def);
        } else if (f.type === "color") {
          out[f.key] = normColor(val, f.def);
        } else {
          out[f.key] = val;
        }
      }
      return out;
    },
  },

  // ============ ★ 流动性结构与订单流（主图 overlay，纯前端 + 逐笔探测） ============
  liquidity: {
    id: "liquidity",
    title: "流动性结构与订单流(Liquidity Structure & Order Flow) 参数",
    hint: "量能分布热力图 + POC / 真空区 / 价值区 + 累积深度曲线 + Delta 背景面板 + 异常量气泡 + 信息面板。Delta 自动探测逐笔数据：有逐笔成交按逐笔聚合（更精准），无则按日K线红绿估算（面板表头显示当前数据源）。分布参数变化即时重算，不触发K线网络请求。",
    allowRestore: true,
    fields: [
      // —— 量能分布设置 ——
      { key: "liquidity_lookback", label: "回看周期", type: "number", def: "300", min: 50, max: 2000, step: 1, group: "量能分布设置" },
      { key: "liquidity_weighted", label: "近期成交量加权", type: "switch", def: "off", group: "量能分布设置" },
      { key: "liquidity_va_percent", label: "价值区百分比 (%)", type: "number", def: "70", min: 1, max: 100, step: 5, group: "量能分布设置" },
      { key: "liquidity_smoothing", label: "分布平滑", type: "number", def: "3", min: 0, max: 10, step: 1, group: "量能分布设置" },
      // —— 可视化 ——
      { key: "liquidity_show_heatmap", label: "显示热力图", type: "switch", def: "on", group: "可视化" },
      { key: "liquidity_heatmap_transp", label: "热力图透明度", type: "number", def: "40", min: 0, max: 100, step: 1, group: "可视化" },
      { key: "liquidity_show_poc", label: "显示 POC", type: "switch", def: "on", group: "可视化" },
      { key: "liquidity_show_void", label: "高亮最宽真空区", type: "switch", def: "on", group: "可视化" },
      { key: "liquidity_show_va", label: "显示价值区 (VAH/VAL)", type: "switch", def: "on", group: "可视化" },
      { key: "liquidity_curve_res", label: "曲线采样步长", type: "number", def: "2", min: 1, max: 10, step: 1, group: "可视化" },
      { key: "liquidity_curve_offset", label: "曲线未来延伸", type: "number", def: "100", min: 20, max: 500, step: 1, group: "可视化" },
      { key: "liquidity_bull_color", label: "下方深度颜色", type: "color", def: "#089981", group: "可视化" },
      { key: "liquidity_bear_color", label: "上方深度颜色", type: "color", def: "#f23645", group: "可视化" },
      // —— Delta 背景 ——
      { key: "liquidity_show_delta", label: "显示 Delta 背景面板", type: "switch", def: "on", group: "Delta 背景" },
      { key: "liquidity_delta_intensity", label: "Delta 强度", type: "number", def: "50", min: 0, max: 100, step: 1, group: "Delta 背景" },
      { key: "liquidity_delta_width", label: "Delta 面板宽度", type: "number", def: "100", min: 10, max: 300, step: 1, group: "Delta 背景", hint: "保留参数；面板实际止于累积曲线边缘" },
      { key: "liquidity_delta_ema", label: "Delta 平滑周期", type: "number", def: "5", min: 1, max: 100, step: 1, group: "Delta 背景" },
      // —— 异常量气泡 ——
      { key: "liquidity_show_bubbles", label: "显示气泡", type: "switch", def: "on", group: "异常量气泡" },
      { key: "liquidity_vol_threshold", label: "灵敏度 (Z-Score)", type: "number", def: "2", min: 0.5, max: 10, step: 0.5, group: "异常量气泡", hint: "成交量高于均值若干标准差时触发气泡" },
      { key: "liquidity_bubble_min", label: "最小气泡尺寸", type: "select", options: ["极小", "小", "普通"], def: "极小", group: "异常量气泡" },
      { key: "liquidity_bubble_max", label: "最大气泡尺寸", type: "select", options: ["小", "普通", "大", "特大"], def: "特大", group: "异常量气泡" },
      // —— 信息面板 ——
      { key: "liquidity_show_dash", label: "显示信息面板", type: "switch", def: "on", group: "信息面板" },
      { key: "liquidity_dash_pos", label: "面板位置", type: "select", options: ["右上", "右下", "左下"], def: "右上", group: "信息面板" },
      { key: "liquidity_dash_size", label: "面板字号", type: "select", options: ["极小", "小", "普通"], def: "小", group: "信息面板" },
    ],
    fromParams: (p) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.liquidity.fields) out[f.key] = String(p[f.key] ?? f.def);
      return out;
    },
    toParams: (v) => {
      const out: Record<string, string> = {};
      for (const f of REGISTRY.liquidity.fields) {
        const val = String(v[f.key] ?? f.def);
        if (f.type === "number") {
          const min = f.min ?? 0, max = f.max ?? 9999, step = f.step ?? 1;
          out[f.key] = step < 1 ? (normFloat(val, min, max, step) || f.def) : (normInt(val, min, max) || f.def);
        } else if (f.type === "color") {
          out[f.key] = normColor(val, f.def);
        } else {
          out[f.key] = val;
        }
      }
      return out;
    },
  },

  // ============ MACD ============
  macd: {
    id: "macd",
    title: "MACD 参数",
    fields: [
      { key: "macd#0", label: "快线 EMA", type: "number", def: "12", min: 1, max: 200, step: 1, group: "周期" },
      { key: "macd#1", label: "慢线 EMA", type: "number", def: "26", min: 1, max: 500, step: 1, group: "周期" },
      { key: "macd#2", label: "信号线 DEA", type: "number", def: "9", min: 1, max: 100, step: 1, group: "周期" },
    ],
    allowRestore: true,
    fromParams: (p) => packFrom(p, "macd", "12,26,9", 3),
    toParams: (v) => ({ macd: packTo(v, "macd", 3) }),
  },

  // ============ KDJ ============
  kdj: {
    id: "kdj",
    title: "KDJ 参数",
    fields: [
      { key: "kdj#0", label: "N", type: "number", def: "9", min: 1, max: 100, step: 1, group: "周期" },
      { key: "kdj#1", label: "M1", type: "number", def: "3", min: 1, max: 20, step: 1, group: "周期" },
      { key: "kdj#2", label: "M2", type: "number", def: "3", min: 1, max: 20, step: 1, group: "周期" },
    ],
    allowRestore: true,
    fromParams: (p) => packFrom(p, "kdj", "9,3,3", 3),
    toParams: (v) => ({ kdj: packTo(v, "kdj", 3) }),
  },

  // ============ RSI ============
  rsi: {
    id: "rsi",
    title: "RSI 参数",
    fields: [{ key: "rsi", label: "窗口", type: "number", def: "14", min: 2, max: 100, step: 1 }],
    allowRestore: true,
    fromParams: (p) => ({ rsi: String(p.rsi ?? "14") }),
    toParams: (v) => ({ rsi: normInt(v.rsi, 2, 100) || "14" }),
  },

  // ============ 均量线 vol_ma ============
  vol_ma: {
    id: "vol_ma",
    title: "均量线参数",
    fields: [
      { key: "vol_ma#0", label: "MA1 周期", type: "number", def: "5", min: 1, max: 200, step: 1, group: "周期" },
      { key: "vol_ma#1", label: "MA2 周期", type: "number", def: "10", min: 1, max: 200, step: 1, group: "周期" },
      { key: "vol_ma#2", label: "MA3 周期", type: "number", def: "20", min: 1, max: 200, step: 1, group: "周期" },
    ],
    hint: "最多 3 条均量线；后端输出 vol_ma1 / vol_ma2 / vol_ma3。",
    allowRestore: true,
    fromParams: (p) => packFrom(p, "vol_ma", "5,10,20", 3),
    toParams: (v) => ({ vol_ma: packTo(v, "vol_ma", 3) }),
  },
};

// volume 副图窗格齿轮 → 复用 vol_ma 描述符
REGISTRY.volume = { ...REGISTRY.vol_ma, id: "volume" };

// ==============================================================================
// 解析入口
// ==============================================================================
export const resolveParamDescriptor = (
  target: string,
  overlaysAvwap = false,
): ParamDescriptor | null => {
  const desc = REGISTRY[target];
  if (!desc) return null;
  const fields = desc.fields.filter((f) => !f.requiresAvwap || overlaysAvwap);
  return { ...desc, fields };
};

export default REGISTRY;
