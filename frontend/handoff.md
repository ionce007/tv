# HANDOFF — stock-analysis/frontend（KLineChart 瘦身弧线收关）

> 本文件自足：新对话只需此文件即可恢复全部上下文。
> 生成时零点 HEAD = e53244dc779a89b630d82e40d515e0599591290a

## 0. TL;DR

- **KLineChart 瘦身工作已收关**（结构层 + 账面层双闭环，证据见 §3）。
- 树净、已推送、三闸全绿。剩余工作只有 3 笔小尾巴（§4），均不阻塞收关结论。
- 候选新题目见 §5；**VPVR 优化为新题目，尚未启动**，启动须走 §8 协议。

## 1. 仓库与环境

- 仓库：`E:\SourceCode\stock-analysis`，前端子目录 `frontend/`（所有 npm/git 命令在此执行）
- 环境：Windows + PowerShell；`core.autocrlf = true`（EOL 唯一纪律，仓库**无 .gitattributes**）
- 工具链：`npm run build`（tsc -b + vite）、`npm run lint`、`npm test`（vitest，9 files / 54 passed 基线）
- 提交链（截至零点）：
  `17622af` (stage-4) → `d241f70` (fix: useFib tsc) → `fc137c5` (stage-5 handoff) → `e53244d` (KLineChart瘦身收关)

## 2. 零点状态（机器读数，入档勿凭记忆）

- HEAD = `e53244dc779a89b630d82e40d515e0599591290a`，origin/main 同步，`git status --porcelain` 空
- 组件 blob 前缀：KlineChart `f780a7f`、viewMappers `f118318`、SmcDrawPrimitive `bd4b11c8`
- 三闸（e53244d 树认证）：build 0 errors / 65 modules；lint 静默；9 files 54 passed
- 浏览器回归豁免（e53244d 纯注释，零发射 JS）

## 3. 已完结：KLineChart 瘦身（stage 1–6 全弧）

### 3.1 结构层（代码搬家，已闭）

- 组件 1644 → **1401 行**；三套 6 步计划全部走完：
  - **A. 全项目重构 Step 1–6**：adapter.ts L5 存有渲染裁决记录（过去时）；
    useChartData 258 行（blob a316a033）承接渲染期 ref 镜像；
    组件内 `useSmcChain` 单点接线；**SMCOverlay.tsx 已删除**（文件 0 个、注释全过去时）
  - **B. profitunity 桶 1/6–6/6**：全栈活体（8 条 import + 106 处桶外提及：
    analysis/overlay/theme/types/paramRegistry/App/KlineChart 全链）；桶内 21 测试通过（adapter 9 + view 12）
  - **C. 组件内部节**：§5/6 墓碑（L977）为真历史；§1–4 活体
- 死文件/死代码假说**全部闭案**：profitunity 活体、SMCOverlay 已删、
  indicators/smc/viewMappers.ts 单文件活体（1 importer = view.ts L8；overlays 侧无同名文件）

### 3.2 账面层（T2 注释同步，已闭）

- 提交 `e53244d`："KLineChart瘦身收关"，3 files, 6+/6-，**全注释行、零代码行**（git show 逐行核验）
- 五处编辑：KlineChart 头注完成态（Step 1–6）+ Step-2 职责去向；两处 Step 5 未来时→过去时
  （"已在 Step 5 裁决: 保留"/"已改 effect 镜像"——后者为用户方确认）；
  SmcDrawPrimitive 待裁决行→完成态；viewMappers 头注自称 view.ts→viewMappers.ts
- 裁决原则入档：**身份标签不腐化，状态声明会过期**——
  profitunity/index.ts L1 "5/6" 与 runner.ts "Step 5/6" 为产物身份标签，不动；

## 4. 未竟事项（3 笔小尾巴）

1. **stage-6 handoff 条目落稿**：上述 §3 内容需写进既有 handoff 文档并 docs 提交
   （本文件可兼任该条目；提交后零点再次前移并回填 §2）
2. **可选清理（先查后删）**：
   `git show e53244d:frontend/src/components/KlineChart.tsx | Select-String '死活'`
   若输出含 "(括注原因不动)" 字样 → 为指令元注泄漏入注释，删除该括注段（纯注释，可并入下次 docs 提交）；无输出则零动作
3. **"已改 effect 镜像"断言**：系用户对着代码的过去时确认，我方证据不矛盾，按用户方确认入档即可

## 5. 候选题目池（按优先级）

| 候选 | 状态 | 说明 |
|---|---|---|
| **VPVR 指标优化** | **未启动（新题目）** | 复杂度未知——**禁止整题直接开做**，须先走 §8 协议：初测（代码位置/规模/测试覆盖/交互面）→ 分 lane（bug修/性能/交互/重写）→ 再定范围。上轮对话曾尝试 8 题问卷但因乱码作废，新对话重发 |
| .gitattributes 补齐 | 候选 | EOL 纪律现全靠 autocrlf=true 裸撑；防协作者机器配置差异把 CRLF 提进索引（曾验 i/lf w/crlf 读数相容） |
| KlineChart 本体单测 | 已知边界 | 54 个测试覆盖的全是搬运产物，组件本体零测试文件；非债务，是边界 |
| T3 渲染期 ref 写 | **封存** | KlineChart L172–186（formatNum/adjustRightScale/refreshWatermarkText）为 legacy 豁免区命令式图表助手，评估为不够格独立成题，勿重开 |

## 6. 工作协议与纪律（新对话必须遵守）

1. **零点先行**：任何工作开始前先 `git rev-parse HEAD` + `git status --porcelain` 对表 §2
2. **三闸纪律**：代码/注释改动后必跑 build + lint + test，全绿才提交；纯注释编辑豁免浏览器回归
3. **信道纪律（本弧最大教训）**：
   - **中文 verbatim 一律走文本信道**（标记→复制成文本），截图仅用于机器生成的 ASCII 输出
   - 本弧截图误读 **5 笔**（profitunity→profitability、L110→L10、L12→L2、L119/L112 自相矛盾、import 行误读），全部由机器输出（码点/verbatim dump/计数）收回
   - **编辑一律内容锚定，不押行号**；中文替换文本走编辑器信道（编码安全已验证）
4. **探针纪律**：只读、全 ASCII、自删；**不可中断的单命令块禁止**——验证+提交必须门控分步，每步一个机器可判停点（本弧两次 nothing-to-commit 皆因编辑未落盘而整块照跑）
5. **提交协议**：add 指定文件（勿 add -A）→ 语义化 message → porcelain 空 → push → 贴 HEAD 入账
6. **预告表制度**：每轮给"观察→预告→若不符意味着"三列；预告失准如实入账
7. **账本制度**：每轮结尾"闭/开"两栏；零点漂移即停并重审

## 7. 启动新话题协议（适用于 VPVR 或任何新题目）

1. **初测探针先行**（只读、ASCII、自删）：定位代码（文件/行数/importer）、测试覆盖、参数注册面、交互面
2. **分 lane**：bug 修（症状驱动，需复现）｜性能（需症状，未报告不开）｜交互/视觉 ｜重写（最重，需单独立项）
3. **范围定稿后再动手**：初测读数 → 与用户对齐 lane 与验收标准 → 才进编辑-闸-提交流程
4. **VPVR 特别提醒**：上轮用户问"剩余对话长度可否完成 VPVR 优化"，我方判断**完整优化不宜整题启动**（复杂度未知、中途撞上限弃稿率高）——新对话额度充足，但仍须初测先行

## 8. 备注

- 上轮（长度咨询轮）回复因复制乱码作废，本文件为干净替代
- 所有"我的写盘"本弧为：零（探针只读自删）；编辑经编辑器信道由用户手改，git diff 文本验收

## 9. VPVR指标性能优化

- **新表契约**：`vpvr_hist/symbol=*/data.parquet`，列 `[trade_date, price_level, vol, buy_vol, sell_vol]`，0.001 绝对价格网格，`price>0`、`bs_flag 0=买/1=卖`—— 两侧生产者（[cvd.py](http://cvd.py) 入库 upsert /controller 在线仅增）口径必须保持一致，修改任一侧需同步另一侧；
- **可调参数**：`_VPVR_SYNC_MAX_DAYS=40`、`POLL_MS=3000`、`POLL_MAX=5`（按观测读数调优）；
- **验收读数基线**：热窗口 `uncached≤50ms`、短窗亚秒、长窗首访 `est=1 <100ms` → 3~15s 换精算；入库链跑过后当日窗口零首访成本；
- **遗留观察项（未立项）**：① `mapPriceToY` 相对拉伸在 Y 轴缩放时会 warp（视觉语义变更，需单独立项确认）；② 存量历史股需跑一次 rebuild 才能全窗毫秒级（或自然依赖在线自愈）；③ `_TICKS_MAX_DAYS=600` 仅作用于 /ticks，VPVR 不截断窗口（有意为之，防静默缺数据）。
