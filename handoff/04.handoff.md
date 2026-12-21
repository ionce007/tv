# HANDOFF — KLineChart 瘦身重构（stock-analysis/frontend）

> 新会话开工指令：**读 handoff.md，开工 stage-3：fib 链抽离。先勘察后动手，闸门纪律按 §8 执行。**
> 本档事实来源：stage-2 全弧的落盘输出、三重闸结果与人工点验记录。数字以盘面为准，出入时现场核实。

## 1. 环境与命令

- 仓库：`E:\SourceCode\stock-analysis\frontend`；包管 npm；node_modules 在位
- Shell：**Windows PowerShell 5.1**（注意 §8-#39：无 BOM UTF-8 中文 `.ps1` 会在解析期乱码 → **`.ps1` 一律纯 ASCII，中文走数据文件显式 UTF8 读**）
- 闸门命令（**分开跑**）：`npm run build` / `npm run lint` / `npm run test`；点验用 `npm run dev`

## 2. 总体进度

| 阶段 | 内容 | 状态 |
|---|---|---|
| 历史弧（细节不在本档） | 抽出 `useChartData` / `useChartInstance` / `usePropSyncRefs` + `src/chart/types` 模块 → **2339 行基线** | ✓ |
| **stage-1** | 基线固化（2339） | ✓ 入库 |
| **stage-2** | 流动性链 → `useLiquidity` hook；幻影参数退场；theme 入参；18 具 import 尸体清扫 | **✓ 三闸全绿 + 点验 6 项全过 + 已提交**（`refactor(chart): extract liquidity chain from KLineChart into useLiquidity hook (stage-1+2 milestone)`；hash 用 `git log` 查；.bak 系已删） |
| **stage-3** | **fib 链抽离** | **未开工——本次任务** |
| 后续弧 | 图例/水印等剩余链（未勘察）、清理弧 | 未开工 |

**瘦身账**：2339 → **1824**（−515 行，−22%）。组件仍 1824 行、靠 eslint legacy 名单豁免活着——瘦身未终。

## 3. 当前盘面（关键事实）

- `src/components/KLineChart.tsx` **1824 行**。主函数 `function KLineChartInner({ ... }: KLineChartProps)`（props 直接解构，`symbol`/`theme` 等在签名内）；`useLiquidity` 调用**仅一处**，8 参。
- `src/chart/useLiquidity.ts` **562 行**，verbatim 搬移的流动性链：
  - **入参 8**：`symbol, overlays, indicatorParams, loading, dataVersion, dataRef, chart, theme`
  - **返回 5**：`lqdPrimRef, lqdDashPrimRef, lqdResultRef, lqdProbeDoneRef, lqdProbeDone`
  - 头部豁免（verbatim 遗产代码待遇，照抄给新 hook）：
    `/* eslint-disable max-lines, max-lines-per-function, react-hooks/refs, react-hooks/set-state-in-effect, react-hooks/exhaustive-deps */`
  - hook 内 `theme` 是参数（链内 `themes[theme]`）——切主题颜色随之变，已点验
- 组件豁免：注册在 `eslint.config` 的 legacy 名单（glob 现场看）
- `WYCKOFF_DASH_SIZE_MAP` **保留**：有孤儿语句引用它，清扫时别误删（先例）

## 4. stage-2 验收记录（可作回归基线）

- 三重闸终态：**tsc 绿（63 modules transformed）/ eslint 0 problems / vitest 9 files · 54 passed**
- 人工点验 6 项全过：① 切主题（lqd 气泡/dash 随 theme 变）② lqd 首帧即显 ③ 切 symbol 触发 probe 重拉 ④ 图例开关 ⑤ attach/cleanup 无重复气泡/幽灵 canvas ⑥ console 零错误零警告
- **stage-3 验收以同一套闸门 + 同一批点验为回归底线**（fib 改造不应破坏上述任何一项）

## 5. stage-3 任务卡：fib 链抽离

**目标**：把 fib（斐波那契类 overlay）计算/绘制链从 KLineChart 抽成独立 hook（建议 `src/chart/useFib.ts`），流程复刻 stage-2：

1. **勘察（第一件事，不许跳）**：读组件全文，定位 fib 链的真实形状——state/ref/useMemo/useEffect 面、import 面、与 legend/水印/attach 的耦合点。**本档对 fib 链形状零知识——勿按想象动手，一切以盘面为准。**
2. 探针脚本先行：自由变量扫描**先剥注释和字符串**（#33），断言钉结构、名字从字节提取（#32/#36）。
3. 抽离脚本：`.bak` 基线 = **1824**；hook 契约照 stage-2 风格（含头部豁免、ESM import 路径改写）；双文件最后一次性写盘；失败零写盘。
4. tsc 兜底网：漏名/幻影参数由错误点名即修；然后 patch（契约修正 + import 尸体机械清扫）。
5. 三闸分开跑 → 人工点验（§4 的 6 项 + fib 自身：绘制的 fib 线/带随行情与主题正确）→ 删 .bak → 里程碑提交 `refactor(chart): extract fib chain ... (stage-3)`。

## 6. 遗留债务（不阻塞，记账在案）

- 组件 1824 行仍超 400 行红线（legacy 豁免）→ 继续抽链
- `useLiquidity.ts` 562 行单文件，后续弧可拆 probe/draw/push 子链
- 清理弧：`WYCKOFF_DASH_SIZE_MAP` 孤儿语句
- **一次性手术脚本**（stage2.ps1 / patch2.ps1 / patch3.ps1 / handoff.ps1 / handoff-block.md）是否已入库——现场 `git status`/`git ls-files` 核实，建议删除或移 `scripts/` 并 `.gitignore`

## 7. 需现场核实（诚实区——新会话勿当已知）

- 历史弧与 stage-1 的细节、stage-1 之前的原始行数
- 坑账本 **#1–31 在此前记录/旧 HANDOFF**，本档只有 #32–39 全文
- fib 链真实形状（§5-1 勘察前为未知）
- eslint.config legacy 名单确切 glob；旧 HANDOFF（若存在）与本文档的合并

## 8. 工程纪律 + 坑账本 #32–39（stage-3 设闸必读）

**通用纪律**：断言先行、失败零写盘、单次运行、`.bak` 基线、变更后重定位（锚+回扫）、验收打印**落盘内容**而非意图变量、三闸分开跑、人工点验后才删 bak 提交。

- **#32** OCR/记忆字面量当事实（D/B 六轮悬案）→ 断言钉**结构**，名字一律**字节提取**；隐形字符理论全撤
- **#33** 注释幽灵造幻影参数（themeRef/paramsRef/stockNameRef 实为注释命中）→ 自由变量扫描**先剥注释/字符串**
- **#34** eslint 文件级指令不随代码旅行 → 搬移时随迁或给新文件补豁免头
- **#35** import 门控漏活名（WyckoffDashPosition）→ tsc 兜底网，点名即修
- **#36** 硬编码声明形态（`function KLineChart(` vs 实际 `function KLineChartInner(`）→ 结构断言 + 全文件验证
- **#37** 变更列表后沿用旧索引（删 3 行后 `$ip` 失效）→ 删改后必重定位
- **#38** PowerShell 数组字面量内 `+` 拼接陷阱（逗号优先于加号，静默生成错数组，theme 行丢失）→ 直接赋值，禁数组内拼接
- **#39** PowerShell 5.1 + 无 BOM UTF-8 中文 = 解析期乱码（14 条 ParserError）→ `.ps1` 纯 ASCII，中文走数据文件（显式 UTF8 读 + U+FFFD 检测）

## 二、给 stage-4 handoff 的定稿内容（可直接粘贴）
--------------------------------

**当前态**

*   `src/components/KLineChart.tsx`：1645 行；三闸绿（`npx tsc --noEmit` / `npx eslint <两个文件>` / `npx vitest run` = 9 files · 54 passed）。  [VOID: bare tsc --noEmit is a NO-OP gate; the tsc-green claim on this line is retracted - see GATE CORRECTION below]
*   `src/chart/useFib.ts`：199 行；头行 3 条豁免（`max-lines-max-lines-per-function`？——**以文件实际头行为准，不要抄我这句话**，它是 `--fix` 裁剪后的实测 3 条：`max-lines-per-function, react-hooks/refs, react-hooks/exhaustive-deps`）。
*   契约：入 5（`fibResultRef, dataRef,\dataVersion, indicatorParams, overlays`）/ 返 2（`fibResult, fibDraw`）；refs 三行留组件。
*   已入库且已推送：全部代码变动都在 `b248dd3` 一笔 squash 里（含 .bak，已后续清退）；取回锚 `b248dd3`。

**坑账本（按伤到我们的程度排序）**

1.  **基线证人的作用域必须先从 `git log` 措辞推导，再选 HEAD~1** —— squash 会静默作废一切 per-stage 假设（\[0b\]/\[2b\] 两条假 FAIL 的共同根因）。
2.  **OCR 行号/标识符不可信** —— 本阶段五个幻觉（`ldx`/`y1`/`y2`/`yTop`/`yBottom`）全部由磁盘报告 + 机械分类器清零；定位必须出自磁盘证据。
3.  **PowerShell 嵌套群组子表达式在第一个参数位置**：`Need (-not ([regex]::IsMatch(...)))` 期待括号群组而不是表达式——嵌套即解析失败，整脚本零执行（v2 实证，也顺带证明了零写盘框架有效）。
4. **`2>$null` 吞线索（v1 审计实证）**：git 子命令调用一律 `2>&1`，把 stderr 捕获进诊断信息，不许静默。
5. **豁免头流程**：拷贝 useLiquidity.ts 头行后，必须用 `eslint --fix` 按本文件实际触发情况裁剪死指令；
   useFib.ts 终版 3 条：max-lines-per-function / react-hooks/refs / react-hooks/exhaustive-deps。
6. **行尾/BOM/换行一致性不能只活在假设里**：审计 [4] 段实测把关（三文件同风格、无混合换行、无 BOM），每阶段保持。

- stage-4 done: dynamic sub-chart effect (245 lines) moved byte-verbatim from
  src/components/KLineChart.tsx to src/chart/useDynamicSubCharts.ts (9-param contract,
  ref types extracted from source useRef generics, not hand-transcribed). Dead
  HistogramSeries import removed; hook eslint header 3 directives (all content-justified).
  Gates: tsc green, eslint 0/0, vitest 9 files 54 passed (baseline unchanged).
  Manual regression 4/4 + console clean. Scripts and .bak deleted.
  Component 1644 -> 1401 lines. Zero-point for stage-5: next HEAD + clean tree.

- stage-4 closing (corrected): eslint 0/0, vitest 9 files 54 passed; tsc-green retracted (no-op gate). Manual regression 4/4 + console clean. Component 1644 -> 1401 lines. Scripts and .bak deleted.

- stage-5 done: fixed 2 pre-existing tsc -b errors in src/chart/useFib.ts (debt since
  b248dd3, unrelated to stage-4): phantom generic T removed (param -> { current: FtsResult | null }),
  overlays param retyped FibHookOverlays -> OverlaysState (import type from ./types), dead alias
  FibHookOverlays deleted. TYPE-ONLY; emitted JS byte-identical. Gates after: build green
  (tsc -b 0 errors, vite first run OK: v8.3.6, 65 modules), lint clean, vitest 9 files 54 passed.
- GATE CORRECTION (repo-level): bare `npx tsc --noEmit` at root is a NO-OP (solution-style
  tsconfig: files: [] + references). ALL prior "tsc green" claims from that command are VOID.
  Canonical gates: npm run build / npm run lint / npm test. A gate's green counts only after
  it has been observed red once.
- stage-4 compile certification issued post-hoc: tsc -b green with hook extraction in tree.
