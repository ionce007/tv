// src/App.tsx
// ==============================================================================
// 修改说明（参数弹窗组件化重构 + SMC 参数齿轮）:
//   - 各指标参数弹窗的字段定义/初值解析/写回规则全部迁至 src/paramRegistry.ts
//   - 弹窗 UI 渲染迁至 src/components/ParamDialog.tsx（模态 + 可拖动 + 分组节标题）
//   - 本文件不再包含任何指标特定的弹窗逻辑：
//     新增指标参数弹窗 = 只改 paramRegistry.ts（SMC 已注册，齿轮见下方 ⚙ 按钮）
// ==============================================================================
import { useState, useEffect, useRef } from "react";
import KLineChart from "./components/KLineChart";
import ParamDialog from "./components/ParamDialog";
import { resolveParamDescriptor } from "./paramRegistry";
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

// ★ 默认自选清单支持 VITE_DEFAULT_WATCHLIST 环境变量覆盖
//   env 格式：逗号分隔、带 sh/sz/bj 前缀的小写代码；修改 .env 后需重启 vite（不走热更新）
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
  // SMC 显示开关（控制主图 BOS/CHoCH、订单块、FVG、EQH/EQL、溢价/折价区）
  const [isSmcVisible, setIsSmcVisible] = useState(false);
  const [adjustType, setAdjustType] = useState<"qfq" | "hfq" | "none">("qfq");
  const [overlays, setOverlays] = useState({
    sma20: true,
    sma60: false,
    kama10: false,
    boll: false,
    avwap: false,
  });
  // ★ AVWAP：avwap_anchor / avwap_source / avwap_bands / avwap_bands_mult 四键
  //   （各指标弹窗的字段结构/初值/写回规则见 src/paramRegistry.ts）
  const [indicatorParams, setIndicatorParams] = useState<Record<string, any>>({
    macd: "12,26,9",
    kdj: "9,3,3",
    boll: "20,2.0",
    rsi: "14",
    vol_ma: "5,10,20", // 三条均量线周期（MA1, MA2, MA3）
    avwap_anchor: "", // AVWAP 锚定日期（空 = 上市日）
    avwap_source: "hlc3", // 权重价格源（hlc3/hl2/ohlc4/close/open/high/low）
    avwap_bands: "off", // 标准差带开关（on/off，纯前端显隐）
    avwap_bands_mult: "2.0", // 标准差倍数（min 0 / step 0.5）
  });

  // 当前弹窗目标指标（齿轮 target）—— 表单结构由 paramRegistry 按此 target 解析
  const [activeParamTarget, setActiveParamTarget] = useState<string | null>(null);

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

  // 打开参数弹窗：字段结构/初值解析/写回规则全部由 paramRegistry 描述，
  // App 不含任何指标特定逻辑（旧版 openParamDialog/handleParamOk 已迁出）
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

  // 当前弹窗的描述符（由 paramRegistry 解析；null = 弹窗关闭）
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
            />{" "}
            VPVR
          </label>
          {/* SMC 开关（Smart Money Concepts） */}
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
              checked={isSmcVisible}
              onChange={(e) => setIsSmcVisible(e.target.checked)}
            />{" "}
            SMC
          </label>
          {/* SMC 参数齿轮 → paramRegistry.smc 描述符（31 字段分组面板） */}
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
            ⚙
          </button>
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
            smcVisible={isSmcVisible}
          />
        </div>
      </div>

      {/* 通用参数弹窗（模态 + 可拖动）：确定/取消是唯一关闭途径。
          字段结构/初值/写回规则全部来自 paramRegistry 的描述符，
          本处只做状态接线：onOk 写回 indicatorParams，onCancel 仅关闭。 */}
      {dialogDesc && (
        <ParamDialog
          key={dialogDesc.id}
          title={dialogDesc.title}
          fields={dialogDesc.fields}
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
                return changed ? { ...prev, ...patch } : prev; // 值未变 → 原引用返回，不触发重取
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
