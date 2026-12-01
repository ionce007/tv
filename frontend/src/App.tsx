// src/App.tsx
import { useState, useEffect, useRef } from "react";
import KLineChart from "./components/KLineChart";
import { themes } from "./themes";
import type { ThemeType } from "./themes";

// 统一使用 VITE_API_URL（与 KLineChart.tsx / VolumeProfile.tsx / .env 一致）
const API_BASE_URL = import.meta.env.VITE_API_URL || "http://127.0.0.1:8081/api";

const formatSymbol = (input: string): string => {
  const code = input.trim().toLowerCase();
  if (code.startsWith("sh") || code.startsWith("sz") || code.startsWith("bj")) return code;
  if (/^\d{6}$/.test(code)) {
    if (code.startsWith("6")) return `sh${code}`;
    if (code.startsWith("0") || code.startsWith("3")) return `sz${code}`;
    if (code.startsWith("4") || code.startsWith("8") || code.startsWith("9")) return `bj${code}`;
  }
  return code;
};

type SubIndicatorType = "volume" | "macd" | "kdj" | "cvd" | "delta" | "squeeze";

const ALL_SUB_INDICATORS: { id: SubIndicatorType; name: string }[] = [
  { id: "volume", name: "成交量" },
  { id: "macd", name: "MACD" },
  { id: "kdj", name: "KDJ" },
  { id: "cvd", name: "CVD (累积)" },
  { id: "delta", name: "Delta (单日)" },
  { id: "squeeze", name: "SQZ (挤压)" },
];

const DEFAULT_WATCHLIST = [
  "sh600000", "sz300053", "sh600036", "sz000001", "sh601318",
];

// ==================================================================
// ★ 新增：参数对话框表单定义（TradingView 风格）
//  - title:    标题栏中显示的指标名，如 "[VOL]指标参数调整 (日线)"
//  - fields:   每个参数一行，label 为行标签（截图中的 "日移动平均;"），step 为步进器步长
//  - defaults: 打开对话框时的兜底默认值（当前值不足时补位）
//  - 键名 = 齿轮 target（'volume' 特殊映射到 indicatorParams['vol_ma']）
// ==================================================================
type ParamFormField = { label: string; step?: number };
const PARAM_FORMS: Record<string, { title: string; fields: ParamFormField[]; defaults: string[] }> = {
  volume: {
    title: "VOL",
    fields: [
      { label: "日移动平均", step: 1 },
      { label: "日移动平均", step: 1 },
      { label: "日移动平均", step: 1 },
    ],
    defaults: ["5", "10", "20"],
  },
  macd: {
    title: "MACD",
    fields: [
      { label: "快线 EMA 周期", step: 1 },
      { label: "慢线 EMA 周期", step: 1 },
      { label: "信号线周期", step: 1 },
    ],
    defaults: ["12", "26", "9"],
  },
  kdj: {
    title: "KDJ",
    fields: [
      { label: "N 周期", step: 1 },
      { label: "M1", step: 1 },
      { label: "M2", step: 1 },
    ],
    defaults: ["9", "3", "3"],
  },
  boll: {
    title: "BOLL",
    fields: [
      { label: "周期", step: 1 },
      { label: "标准差倍数", step: 0.1 },
    ],
    defaults: ["20", "2.0"],
  },
  rsi: {
    title: "RSI",
    fields: [{ label: "周期", step: 1 }],
    defaults: ["14"],
  },
};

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
  const [overlays, setOverlays] = useState({
    sma20: true,
    sma60: false,
    kama10: false,
    boll: false,
    avwap: false,
  });

  // vol_ma：三条均量线周期，随请求体 indicators 传给后端
  const [indicatorParams, setIndicatorParams] = useState<Record<string, any>>({
    macd: "12,26,9",
    kdj: "9,3,3",
    boll: "20,2.0",
    rsi: "14",
    vol_ma: "5,10,20", // 三条均量线周期（MA1, MA2, MA3）
  });

  // 当前弹窗目标指标（齿轮 target）
  const [activeParamTarget, setActiveParamTarget] = useState<string | null>(null);
  // ★ 新增：对话框内可编辑的草稿值（点"确定"才写回 indicatorParams，模仿 TradingView）
  const [paramDraft, setParamDraft] = useState<string[]>([]);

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

  const toggleOverlay = (key: keyof typeof overlays) =>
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

  const handleParamChange = (indicator: string, value: string) => {
    setIndicatorParams((prev) => ({ ...prev, [indicator]: value }));
  };

  // ★ 新增：打开参数对话框（初始化草稿值）
  // 齿轮 target -> 参数键映射：volume -> vol_ma，其余同名
  const openParamDialog = (target: string) => {
    setActiveParamTarget(target);
    const form = PARAM_FORMS[target];
    if (!form || form.fields.length === 0) {
      setParamDraft([]); // main / cvd / delta / squeeze 等无可编辑字段
      return;
    }
    const key = target === "volume" ? "vol_ma" : target;
    const current = String(indicatorParams[key] ?? "");
    const values = current.split(",").map((s) => s.trim()).filter(Boolean);
    // 以当前值优先、不足处用默认值补位，保证每行都有初值
    setParamDraft(form.fields.map((_, i) => values[i] ?? form.defaults[i] ?? ""));
  };

  // ★ 新增：确定 —— 校验并写回参数（仅在值变化时触发重算）
  const handleParamOk = () => {
    if (!activeParamTarget) return;
    const key = activeParamTarget === "volume" ? "vol_ma" : activeParamTarget;
    const cleaned = paramDraft.map((s) => s.trim()).filter(Boolean);
    if (cleaned.length > 0) {
      const joined = cleaned.join(",");
      if (joined !== String(indicatorParams[key] ?? "")) {
        handleParamChange(key, joined);
      }
    }
    setActiveParamTarget(null);
  };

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

  // ★ 新增：数字步进输入框样式（配合 index.css 的常显步进箭头规则）
  const numberInputStyle: React.CSSProperties = {
    width: 72,
    padding: "4px 6px",
    background: colors.inputBg,
    border: `1px solid ${colors.inputBorder}`,
    color: colors.textColor,
    borderRadius: "4px",
    fontSize: "13px",
    outline: "none",
  };

  // 当前弹窗的表单定义（无定义时给安全兜底）
  const activeForm = activeParamTarget
    ? PARAM_FORMS[activeParamTarget] ?? {
        title: activeParamTarget.toUpperCase(),
        fields: [],
        defaults: [],
      }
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
            📈 量化终端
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
                加载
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
              onChange={(e) => setAdjustType(e.target.value as any)}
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
                minWidth: "120px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span>
                {" "}
                {Object.entries(overlays)
                  .filter(([_, v]) => v)
                  .map(([k]) => k.toUpperCase())
                  .join(", ") || "未选择"}{" "}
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
                  minWidth: "120px",
                }}
              >
                {Object.keys(overlays).map((key) => (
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
                      checked={overlays[key as keyof typeof overlays]}
                      onChange={() =>
                        toggleOverlay(key as keyof typeof overlays)
                      }
                    />
                    {key.toUpperCase()}
                  </label>
                ))}
              </div>
            )}
          </div>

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
                    (id) =>
                      ALL_SUB_INDICATORS.find((i) => i.id === id)?.name.split(
                        " ",
                      )[0],
                  )
                  .join(", ") || "未选择"}{" "}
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
                  minWidth: "150px",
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

      {/* ★ 重写：TradingView 风格参数对话框
          - 红色标题栏：[VOL]指标参数调整 (日线)
          - 每个参数一行：数字步进输入框 + 标签（如 "日移动平均;"）
          - 底部 确定 / 取消：点确定才写回参数并触发重算 */}
      {activeParamTarget && activeForm && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            width: "100vw",
            height: "100vh",
            backgroundColor: "rgba(0,0,0,0.6)",
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
          onClick={() => setActiveParamTarget(null)}
        >
          <div
            style={{
              background: colors.headerBg,
              borderRadius: "8px",
              width: "360px",
              border: `1px solid ${colors.headerBorder}`,
              overflow: "hidden",
              boxShadow: "0 8px 30px rgba(0,0,0,0.45)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* 标题栏（红色，同 TradingView） */}
            <div
              style={{
                background: "#d32f2f",
                color: "#ffffff",
                padding: "9px 14px",
                fontSize: "14px",
                fontWeight: 700,
                letterSpacing: "0.2px",
              }}
            >
              {activeParamTarget === "main"
                ? "主图参数设置"
                : `[${activeForm.title}]指标参数调整 (日线)`}
            </div>

            {/* 表单体 */}
            <div style={{ padding: "18px 16px 14px" }}>
              {activeParamTarget === "main" ? (
                <div style={{ fontSize: "13px", opacity: 0.8 }}>
                  提示：主图当前绑定的是均线 (SMA/BOLL 等)，暂无独立可调参数。
                </div>
              ) : activeForm.fields.length === 0 ? (
                <div style={{ fontSize: "13px", opacity: 0.8 }}>
                  该指标暂无可调参数。
                </div>
              ) : (
                activeForm.fields.map((f, i) => (
                  <div
                    key={i}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "10px",
                      marginBottom: "12px",
                    }}
                  >
                    <input
                      type="number"
                      min={0}
                      step={f.step ?? 1}
                      value={paramDraft[i] ?? ""}
                      onChange={(e) =>
                        setParamDraft((prev) =>
                          prev.map((x, j) => (j === i ? e.target.value : x)),
                        )
                      }
                      style={numberInputStyle}
                    />
                    <span style={{ fontSize: "13px", color: colors.textColor }}>
                      {f.label};
                    </span>
                  </div>
                ))
              )}
            </div>

            {/* 底部按钮 */}
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: "10px",
                padding: "0 16px 16px",
              }}
            >
              {activeForm.fields.length > 0 && (
                <button
                  onClick={handleParamOk}
                  style={{
                    padding: "6px 18px",
                    background: "#2962ff",
                    border: "none",
                    color: "#fff",
                    borderRadius: "4px",
                    cursor: "pointer",
                    fontSize: "13px",
                  }}
                >
                  确定
                </button>
              )}
              <button
                onClick={() => setActiveParamTarget(null)}
                style={{
                  padding: "6px 15px",
                  background: "transparent",
                  border: `1px solid ${colors.headerBorder}`,
                  color: colors.textColor,
                  borderRadius: "4px",
                  cursor: "pointer",
                  fontSize: "13px",
                }}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
