// src/App.tsx
// ==============================================================================
// 修改说明（新增 流动性结构与订单流）:
// - OverlaysState 新增 liquidity（主图下拉勾选项「流动性结构与订单流」，默认关闭）
// - indicatorParams 新增 liquidity_* 全量默认值（分布参数纯前端即时重算；
//   Delta 数据源由前端自动探测逐笔接口，无则日K线估算）
// ==============================================================================
// —— lint 修复（重构期间）:
// - indicatorParams: Record<string, any> → Record<string, string>（默认值全为字符串）
// - adjustType onChange: as any → as 字面量联合
// - ParamDialog fields: as any → as ComponentProps<typeof ParamDialog>["fields"]
//   （治本需 paramRegistry/ParamDialog 的 field 类型对齐，属后续步骤；此处先消 any 保行为）
// - SubIndicatorType / OverlaysState 改从 chart/types 导入（单一事实源，消除双份定义）
// ==============================================================================
import { useState, useEffect, useRef, type ComponentProps } from "react";
import KLineChart from "./components/KLineChart";
import ParamDialog from "./components/ParamDialog";
import { resolveParamDescriptor, getDefaultAvwapAnchor } from "./paramRegistry";
import { themes } from "./themes";
import type { ThemeType } from "./themes";
import type { OverlaysState, SubIndicatorType } from "./chart/types";

const API_BASE_URL = import.meta.env.VITE_API_URL || "http://127.0.0.1:8081/api";

const formatSymbol = (input: string): string => {
  const code = input.trim().toLowerCase();
  if (code.startsWith("sh") || code.startsWith("sz") || code.startsWith("bj"))
    return code;
  if (/^\d{6}$/.test(code)) {
    if (code.startsWith("6")) return `sh${code}`;
    if (code.startsWith("0") || code.startsWith("3")) return `sz${code}`;
    if (code.startsWith("4") || code.startsWith("8") || code.startsWith("9"))
      return `bj${code}`;
  }
  return code;
};

const ALL_SUB_INDICATORS: { id: SubIndicatorType; name: string; short: string }[] =
  [
    { id: "volume", name: "成交量", short: "成交量" },
    { id: "macd", name: "MACD", short: "MACD" },
    { id: "kdj", name: "KDJ", short: "KDJ" },
    { id: "cvd", name: "CVD (累积)", short: "CVD" },
    { id: "delta", name: "Delta (单日)", short: "Delta" },
    { id: "squeeze", name: "SQZ (挤压)", short: "SQZ" },
    { id: "wyckoff", name: "WYCK(威科夫波动与成交量)", short: "WYCK" },
  ];

const OVERLAY_LABELS: Record<keyof OverlaysState, string> = {
  sma: "SMA",
  kama: "KAMA",
  boll: "BOLL",
  avwap: "AVWAP",
  smc: "SMC",
  profitunity: "Profitunity",
  fibstop: "斐波那契移动止损",
  liquidity: "流动性结构与订单流",
};

const parseWatchlist = (s: string) =>
  s.split(",").map((x) => x.trim()).filter(Boolean);

const DEFAULT_WATCHLIST = import.meta.env.VITE_DEFAULT_WATCHLIST
  ? parseWatchlist(import.meta.env.VITE_DEFAULT_WATCHLIST)
  : parseWatchlist(
      "sz300005,sh600110,sz002079,sz002418,sz300123,sz000969,sh600332,sh600366,sz002267,sz300053,sh600000,sh688535,sh603271",
    );

function App() {
  const [symbol, setSymbol] = useState("sh600000");
  const [inputSymbol, setInputSymbol] = useState("600000");
  const [stockName, setStockName] = useState("");
  const [theme, setTheme] = useState<ThemeType>("dark");
  const [subIndicators, setSubIndicators] = useState<SubIndicatorType[]>([
    "volume",
  ]);
  const [isVpvrVisible, setIsVpvrVisible] = useState(false);
  const [adjustType, setAdjustType] = useState<"qfq" | "hfq" | "none">("qfq");
  const [overlays, setOverlays] = useState<OverlaysState>({
    sma: true,
    kama: false,
    boll: false,
    avwap: false,
    smc: false,
    profitunity: false,
    fibstop: false,
    liquidity: false,
  });
  const [indicatorParams, setIndicatorParams] = useState<
    Record<string, string>
  >({
    macd: "12,26,9",
    kdj: "9,3,3",
    boll: "20,2.0",
    rsi: "14",
    vol_ma: "5,10,20",
    // ---- SMA ----
    sma_count: "2",
    sma_w1: "20",
    sma_w2: "60",
    sma_w3: "30",
    sma_w4: "",
    // ---- KAMA ----
    kama_count: "1",
    kama_w1: "10",
    kama_w2: "20",
    kama_w3: "",
    kama_w4: "",
    // ---- AVWAP（锚定日期默认 = 最近一年） ----
    avwap_anchor: getDefaultAvwapAnchor(),
    avwap_source: "hlc3",
    avwap_bands: "off",
    avwap_bands_mult: "2.0",
    // ---- WYCK(威科夫波动与成交量) ----
    wyckoff_threshold_mode: "ATR 倍数",
    wyckoff_atr_mult: "2",
    wyckoff_atr_length: "14",
    wyckoff_percent: "1",
    wyckoff_points: "10",
    wyckoff_source: "影线",
    wyckoff_tolerance: "0",
    wyckoff_tag_reads: "on",
    wyckoff_show_dash: "on",
    wyckoff_dash_pos: "右上",
    wyckoff_dash_size: "小",
    wyckoff_show_zigzag: "on",
    wyckoff_zigzag_width: "2",
    wyckoff_show_provisional: "on",
    wyckoff_show_labels: "on",
    wyckoff_label_detail: "成交量",
    wyckoff_label_size: "小",
    wyckoff_bull_color: "#089981",
    wyckoff_bear_color: "#f23645",
    wyckoff_shade_columns: "on",
    // ---- Profitunity(利润统一) ----
    profitunity_jaw_len: "13",
    profitunity_jaw_off: "8",
    profitunity_teeth_len: "8",
    profitunity_teeth_off: "5",
    profitunity_lips_len: "5",
    profitunity_lips_off: "3",
    profitunity_side: "多空",
    profitunity_use_wm1: "on",
    profitunity_angulation: "1",
    profitunity_use_wm2: "on",
    profitunity_use_wm3: "on",
    profitunity_zone_filter: "on",
    profitunity_exit_mode: "收盘穿越牙齿线",
    profitunity_show_alligator: "on",
    profitunity_show_fractals: "on",
    profitunity_show_stops: "on",
    profitunity_zone_bars: "on",
    profitunity_show_trades: "on",
    profitunity_bull_color: "#089981",
    profitunity_bear_color: "#f23645",
    profitunity_gray_color: "#787b86",
    profitunity_jaw_color: "#ab47bc",
    profitunity_teeth_color: "#ff9800",
    profitunity_lips_color: "#ffd700",
    profitunity_show_dash: "on",
    profitunity_dash_pos: "右上",
    profitunity_dash_size: "小",
    // ---- 斐波那契移动止损 ----
    fibstop_L: "20",
    fibstop_R: "1",
    fibstop_labels: "off",
    fibstop_level: "-0.382",
    fibstop_custom: "off",
    fibstop_custom_level: "1.618",
    fibstop_trigger: "收盘价",
    fibstop_up_color: "#089981",
    fibstop_down_color: "#f23645",
    fibstop_show_fib: "on",
    fibstop_f0_color: "#089981",
    fibstop_fm_color: "#1e42b0",
    fibstop_f1_color: "#f23645",
    fibstop_shadows: "on",
    // ---- 流动性结构与订单流（Delta 数据源自动探测） ----
    liquidity_lookback: "300",
    liquidity_weighted: "off",
    liquidity_va_percent: "70",
    liquidity_smoothing: "3",
    liquidity_show_heatmap: "on",
    liquidity_heatmap_transp: "40",
    liquidity_show_poc: "on",
    liquidity_show_void: "on",
    liquidity_show_va: "on",
    liquidity_curve_res: "2",
    liquidity_curve_offset: "100",
    liquidity_bull_color: "#089981",
    liquidity_bear_color: "#f23645",
    liquidity_show_delta: "on",
    liquidity_delta_intensity: "50",
    liquidity_delta_width: "100",
    liquidity_delta_ema: "5",
    liquidity_show_bubbles: "on",
    liquidity_vol_threshold: "2",
    liquidity_bubble_min: "极小",
    liquidity_bubble_max: "特大",
    liquidity_show_dash: "on",
    liquidity_dash_pos: "右上",
    liquidity_dash_size: "小",
  });
  const [activeParamTarget, setActiveParamTarget] = useState<string | null>(
    null,
  );
  const [isOverlaysOpen, setIsOverlaysOpen] = useState(false);
  const [isSubOpen, setIsSubOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const subDropdownRef = useRef<HTMLDivElement>(null);

  const handleSwitchSymbol = (direction: "up" | "down") => {
    const currentIndex = DEFAULT_WATCHLIST.indexOf(symbol);
    if (currentIndex === -1) {
      setSymbol(DEFAULT_WATCHLIST[0]);
      setInputSymbol(DEFAULT_WATCHLIST[0].replace(/^(sh|sz|bj)/, ""));
      return;
    }
    let nextIndex = direction === "up" ? currentIndex - 1 : currentIndex + 1;
    if (nextIndex < 0) nextIndex = DEFAULT_WATCHLIST.length - 1;
    if (nextIndex >= DEFAULT_WATCHLIST.length) nextIndex = 0;
    const nextSymbol = DEFAULT_WATCHLIST[nextIndex];
    setSymbol(nextSymbol);
    setInputSymbol(nextSymbol.replace(/^(sh|sz|bj)/, ""));
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node)
      )
        setIsOverlaysOpen(false);
      if (
        subDropdownRef.current &&
        !subDropdownRef.current.contains(event.target as Node)
      )
        setIsSubOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    fetch(`${API_BASE_URL}/basic_info?symbol=${symbol}`)
      .then((res) => res.json())
      .then((res) => {
        if (res.code === 200 && res.data) setStockName(res.data.name);
        else setStockName("");
      })
      .catch(() => setStockName(""));
  }, [symbol]);

  const handleLoad = () => {
    setSymbol(formatSymbol(inputSymbol));
    setInputSymbol(formatSymbol(inputSymbol));
  };

  const toggleTheme = () => setTheme(theme === "dark" ? "light" : "dark");

  const toggleOverlay = (key: keyof OverlaysState) =>
    setOverlays((prev) => ({ ...prev, [key]: !prev[key] }));

  const handleSubIndicatorToggle = (id: SubIndicatorType) => {
    setSubIndicators((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 4) {
        alert("最多只能同时展示 4 个副图指标！");
        return prev;
      }
      return [...prev, id];
    });
  };

  const openParamDialog = (target: string) => setActiveParamTarget(target);

  const colors = themes[theme];

  const selectStyle = {
    padding: "4px 8px",
    background: colors.inputBg,
    border: `1px solid ${colors.inputBorder}`,
    color: colors.textColor,
    borderRadius: "4px",
    fontSize: "13px",
    cursor: "pointer",
    outline: "none",
  };

  const dialogDesc = activeParamTarget
    ? resolveParamDescriptor(activeParamTarget, overlays.avwap)
    : null;

  return (
    <div
      style={{
        display: "flex",
        height: "100vh",
        width: "100vw",
        backgroundColor: colors.background,
        color: colors.textColor,
        fontFamily: "sans-serif",
      }}
    >
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* 顶部工具栏 */}
        <div
          style={{
            padding: "10px 15px",
            borderBottom: `1px solid ${colors.headerBorder}`,
            display: "flex",
            alignItems: "center",
            gap: "15px",
            backgroundColor: colors.headerBg,
            flexWrap: "wrap",
          }}
        >
          <h2 style={{ margin: 0, fontSize: "16px", whiteSpace: "nowrap" }}>
            {" "}
            📈 量化终端{" "}
          </h2>

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <div style={{ display: "flex", gap: "5px" }}>
              <input
                type="text"
                value={inputSymbol}
                onChange={(e) => setInputSymbol(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleLoad()}
                style={{
                  padding: "4px 8px",
                  background: colors.inputBg,
                  border: `1px solid ${colors.inputBorder}`,
                  color: colors.textColor,
                  borderRadius: "4px",
                  width: "90px",
                  fontSize: "13px",
                }}
              />
              <button
                onClick={handleLoad}
                style={{
                  padding: "4px 12px",
                  background: "#2962ff",
                  border: "none",
                  color: "#fff",
                  borderRadius: "4px",
                  cursor: "pointer",
                  fontSize: "13px",
                }}
              >
                {" "}
                加载{" "}
              </button>
            </div>
          </div>

          <div
            style={{
              width: "1px",
              height: "20px",
              background: colors.headerBorder,
            }}
          />

          {/* 复权下拉框 */}
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "13px", opacity: 0.8 }}>复权:</span>
            <select
              value={adjustType}
              onChange={(e) =>
                setAdjustType(e.target.value as "qfq" | "hfq" | "none")
              }
              style={selectStyle}
            >
              <option value="qfq">前复权</option>
              <option value="hfq">后复权</option>
              <option value="none">不复权</option>
            </select>
          </div>

          <div
            style={{
              width: "1px",
              height: "20px",
              background: colors.headerBorder,
            }}
          />

          {/* 主图指标下拉多选 */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              position: "relative",
            }}
            ref={dropdownRef}
          >
            <span style={{ fontSize: "13px", opacity: 0.8 }}>主图:</span>
            <div
              onClick={() => setIsOverlaysOpen(!isOverlaysOpen)}
              style={{
                ...selectStyle,
                minWidth: "170px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span>
                {" "}
                {(Object.keys(overlays) as (keyof OverlaysState)[])
                  .filter((k) => overlays[k])
                  .map((k) => OVERLAY_LABELS[k])
                  .join(", ") || "未选择"}
                {" "}
              </span>
              <span style={{ fontSize: "10px" }}>▼</span>
            </div>
            {isOverlaysOpen && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  left: "40px",
                  marginTop: "5px",
                  background: colors.headerBg,
                  border: `1px solid ${colors.headerBorder}`,
                  borderRadius: "4px",
                  boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
                  padding: "8px",
                  zIndex: 100,
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                  minWidth: "180px",
                }}
              >
                {(Object.keys(overlays) as (keyof OverlaysState)[]).map(
                  (key) => (
                    <label
                      key={key}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        cursor: "pointer",
                        fontSize: "13px",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={overlays[key]}
                        onChange={() => toggleOverlay(key)}
                      />
                      {OVERLAY_LABELS[key]}
                    </label>
                  ),
                )}
              </div>
            )}
            {/* SMC 参数齿轮（快捷入口） */}
            <button
              onClick={() => openParamDialog("smc")}
              title="SMC 参数"
              style={{
                background: "transparent",
                border: "none",
                color: colors.textColor,
                cursor: "pointer",
                fontSize: "13px",
                padding: "0 2px",
              }}
            >
              {" "}
              ⚙{" "}
            </button>
          </div>

          <div
            style={{
              width: "1px",
              height: "20px",
              background: colors.headerBorder,
            }}
          />

          {/* VPVR 控制 */}
          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: "4px",
              cursor: "pointer",
              fontSize: "13px",
            }}
          >
            <input
              type="checkbox"
              checked={isVpvrVisible}
              onChange={(e) => setIsVpvrVisible(e.target.checked)}
            />
            {" "}
            VPVR
          </label>

          <div
            style={{
              width: "1px",
              height: "20px",
              background: colors.headerBorder,
            }}
          />

          {/* 副图指标下拉多选 */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              position: "relative",
            }}
            ref={subDropdownRef}
          >
            <span style={{ fontSize: "13px", opacity: 0.8 }}>副图:</span>
            <div
              onClick={() => setIsSubOpen(!isSubOpen)}
              style={{
                ...selectStyle,
                minWidth: "120px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span>
                {" "}
                {subIndicators
                  .map(
                    (id) => ALL_SUB_INDICATORS.find((i) => i.id === id)?.short,
                  )
                  .join(", ") || "未选择"}
                {" "}
              </span>
              <span style={{ fontSize: "10px" }}>▼</span>
            </div>
            {isSubOpen && (
              <div
                style={{
                  position: "absolute",
                  top: "100%",
                  left: "40px",
                  marginTop: "5px",
                  background: colors.headerBg,
                  border: `1px solid ${colors.headerBorder}`,
                  borderRadius: "4px",
                  boxShadow: "0 4px 12px rgba(0,0,0,0.3)",
                  padding: "8px",
                  zIndex: 100,
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                  minWidth: "200px",
                }}
              >
                {ALL_SUB_INDICATORS.map((ind) => (
                  <label
                    key={ind.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      cursor: "pointer",
                      fontSize: "13px",
                      color: subIndicators.includes(ind.id)
                        ? "#2962ff"
                        : colors.textColor,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={subIndicators.includes(ind.id)}
                      onChange={() => handleSubIndicatorToggle(ind.id)}
                    />
                    {ind.name}
                  </label>
                ))}
              </div>
            )}
          </div>

          <button
            onClick={toggleTheme}
            style={{
              marginLeft: "auto",
              padding: "4px 12px",
              background: theme === "dark" ? "#363a45" : "#e0e0e0",
              border: "none",
              color: colors.textColor,
              borderRadius: "4px",
              cursor: "pointer",
              fontSize: "13px",
            }}
          >
            {theme === "dark" ? "☀️ 浅色" : "🌙 深色"}
          </button>
        </div>

        {/* 图表区域 */}
        <div style={{ flex: 1, position: "relative" }}>
          <KLineChart
            symbol={symbol}
            theme={theme}
            subIndicators={subIndicators}
            overlays={overlays}
            isVpvrVisible={isVpvrVisible}
            stockName={stockName}
            indicatorParams={indicatorParams}
            adjustType={adjustType}
            onSwitchSymbol={handleSwitchSymbol}
            onOpenParams={openParamDialog}
          />
        </div>
      </div>

      {/* 通用参数弹窗（模态 + 可拖动） */}
      {dialogDesc && (
        <ParamDialog
          key={dialogDesc.id}
          title={dialogDesc.title}
          fields={
            dialogDesc.fields as unknown as ComponentProps<
              typeof ParamDialog
            >["fields"]
          }
          hint={dialogDesc.hint}
          allowRestore={dialogDesc.allowRestore}
          colors={colors}
          theme={theme}
          initialValues={dialogDesc.fromParams(indicatorParams)}
          onOk={(vals) => {
            const patch = dialogDesc.toParams(vals);
            if (Object.keys(patch).length > 0) {
              setIndicatorParams((prev) => {
                const changed = Object.keys(patch).some(
                  (k) => String(prev[k] ?? "") !== patch[k],
                );
                return changed ? { ...prev, ...patch } : prev;
              });
            }
            setActiveParamTarget(null);
          }}
          onCancel={() => setActiveParamTarget(null)}
        />
      )}
    </div>
  );
}

export default App;
