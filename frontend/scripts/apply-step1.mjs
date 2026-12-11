// scripts/apply-step1.mjs
// ==============================================================================
// 重构 Step 1 一次性补丁脚本：KLineChart.tsx 模块级外移（补丁 1~6）
// 用法（在 frontend/ 目录下）：node scripts/apply-step1.mjs
// 安全性：全部锚点先校验，任何一处对不上立即中止、不写盘；跑完验证通过后删除本文件
// 前置：Step 1 的 12 个 chart/ 文件已落盘；KLineChart.tsx 已提交或有 git 兜底
// ==============================================================================
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const FILE = "src/components/KLineChart.tsx";
const src0 = readFileSync(FILE, "utf8");
let src = src0;

const count = (s, sub) => s.split(sub).length - 1;
const fail = (msg) => {
  console.error("\n✗ 中止（未写盘）：" + msg + "\n");
  process.exit(1);
};
const expect = (cond, msg) => {
  if (!cond) fail(msg);
};

// ---------------------------------------------- 前置检查：chart/ 文件齐备
const need = [
  "src/chart/types.ts",
  "src/chart/theme/palette.ts",
  "src/chart/utils/color.ts",
  "src/chart/utils/parse.ts",
  "src/chart/utils/paneTop.ts",
  "src/chart/legend/IndicatorTitlePrimitive.ts",
  "src/chart/ui/dashboardPrimitive.ts",
  "src/chart/overlays/smc/SmcDrawPrimitive.ts",
  "src/chart/overlays/wyckoff/WyckoffChartPrimitive.ts",
  "src/chart/overlays/profitunity/ProfitunityChartPrimitive.ts",
  "src/chart/overlays/fibstop/FibStopChartPrimitive.ts",
  "src/chart/overlays/liquidity/LiquidityChartPrimitive.ts",
];
const missing = need.filter((f) => !existsSync(f));
expect(
  missing.length === 0,
  "chart/ 文件缺失：" + missing.join(", ") + "\n  → 先落盘 Step 1 的 12 个文件再跑本脚本",
);

// ---------------------------------------------- 补丁 1：收窄 lightweight-charts 类型 import
const lcRe = /import type \{[^}]*ISeriesPrimitive[^}]*\} from ["']lightweight-charts["'];?/;
expect(
  lcRe.test(src),
  "补丁1：未找到含 ISeriesPrimitive 的 lightweight-charts 类型 import（是否已应用过本补丁？若 wc -l 已是 ~3500 行说明已完成，直接做验收即可）",
);
src = src.replace(
  lcRe,
  'import type { IChartApi, ISeriesApi, LogicalRange, MouseEventParams, SeriesType, Time } from "lightweight-charts";',
);

// ---------------------------------------------- 补丁 2：删除 ThemeType 类型 import（Props 已外移）
const themeRe = /import type \{\s*ThemeType\s*\} from ["'][^"']*themes["'];?[ \t]*\r?\n/;
expect(themeRe.test(src), "补丁2：未找到 ThemeType 类型 import（是否已应用过？）");
src = src.replace(themeRe, "");

// ---------------------------------------------- 补丁 3+4：类型/工具/常量/7 个 Primitive 整段出仓
const START = "type SubIndicatorType =";
const END = "export default function KLineChart(";
expect(
  count(src, START) === 1,
  "补丁3：`type SubIndicatorType =` 应恰好出现 1 次，实际 " + count(src, START) +
    "（为 0 说明补丁已应用过——wc -l 确认 ~3500 行后直接验收）",
);
expect(count(src, END) === 1, "补丁3：`export default function KLineChart(` 应恰好出现 1 次，实际 " + count(src, END));
const si = src.indexOf(START);
const ei = src.indexOf(END);
expect(ei > si, "补丁3：锚点顺序异常");

const IMPORT_BLOCK = `// —— chart/ 新架构模块（重构 Step 1 外移，逻辑零改动）——
import type { KLineChartProps, SubIndicatorType, TitlePart } from "../chart/types";
import { hexToRgba, safeColor } from "../chart/utils/color";
import { parseMultiLines } from "../chart/utils/parse";
import { measurePaneTops } from "../chart/utils/paneTop";
import {
  VOL_MA_COLORS, VOL_MA_DEFAULT, SMA_COLORS, KAMA_COLORS,
  AVWAP_BULL, AVWAP_BEAR, AVWAP_NEUTRAL, AVWAP_BANDS_COLOR,
  SMC_BULL, SMC_BEAR, SMC_MONO_BULL, SMC_MONO_BEAR, SMC_MTF_BLUE,
  SMC_INTERNAL_OB_BULL, SMC_INTERNAL_OB_BEAR,
  SMC_SWING_OB_BULL, SMC_SWING_OB_BEAR, SMC_FVG_BULL, SMC_FVG_BEAR,
  SMC_SIZE_MAP, smcKindText,
  WYCKOFF_LABEL_SIZE_MAP, WYCKOFF_DASH_SIZE_MAP, WYCKOFF_DASH_POS_MAP,
  PFT_DASH_COLORS, LQD_BUBBLE_RADIUS,
} from "../chart/theme/palette";
import { IndicatorTitlePrimitive } from "../chart/legend/IndicatorTitlePrimitive";
import { WyckoffDashboardPrimitive } from "../chart/ui/dashboardPrimitive";
import { SmcDrawPrimitive } from "../chart/overlays/smc/SmcDrawPrimitive";
import type { SmcDrawData } from "../chart/overlays/smc/SmcDrawPrimitive";
import { WyckoffChartPrimitive } from "../chart/overlays/wyckoff/WyckoffChartPrimitive";
import type { WyckoffDrawData } from "../chart/overlays/wyckoff/WyckoffChartPrimitive";
import { ProfitunityChartPrimitive } from "../chart/overlays/profitunity/ProfitunityChartPrimitive";
import type { PftDrawData } from "../chart/overlays/profitunity/ProfitunityChartPrimitive";
import { FibStopChartPrimitive } from "../chart/overlays/fibstop/FibStopChartPrimitive";
import type { FtsDrawData } from "../chart/overlays/fibstop/FibStopChartPrimitive";
import { LiquidityChartPrimitive } from "../chart/overlays/liquidity/LiquidityChartPrimitive";
import type { LqdDrawData } from "../chart/overlays/liquidity/LiquidityChartPrimitive";

`;
src = src.slice(0, si) + IMPORT_BLOCK + src.slice(ei);

// ---------------------------------------------- 补丁 5：函数签名 Props → KLineChartProps
const sigRe = /\}:\s*Props\s*\)\s*\{/g;
const sigMatches = src.match(sigRe) || [];
expect(sigMatches.length === 1, "补丁5：`}：Props) {` 应恰好出现 1 次，实际 " + sigMatches.length);
src = src.replace(sigRe, "}: KLineChartProps) {");

// ---------------------------------------------- 补丁 6：删除失效的 eslint-disable 注释
// legacy 豁免后 exhaustive-deps 已对该文件整体关闭，留着会报 unused-directive
const ddRe = /^[ \t]*\/\/ eslint-disable-next-line react-hooks\/exhaustive-deps[ \t]*\r?\n/gm;
const removed = (src.match(ddRe) || []).length;
src = src.replace(ddRe, "");

// ---------------------------------------------- 写盘
writeFileSync(FILE, src);
const lines = (s) => s.split("\n").length;
console.log("✓ Step 1 补丁完成");
console.log("  " + FILE + ": " + lines(src0) + " → " + lines(src) + " 行（预期 ~5000 → ~3500）");
console.log("  删除 eslint-disable 注释：" + removed + " 条（预期 2）");
console.log("\n下一步：npm run build → 报错按说明表格机械调整 import → npm run lint / npm test");
