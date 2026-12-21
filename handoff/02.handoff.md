# 项目交接文档（KLineChart 分层重构）

## 项目与目标
stock-analysis/frontend：KLineChart.tsx 分层重构。
chart/ 目录启用严格 lint 层（react-hooks 全家桶 + max-lines-per-function），规则比全仓更严。

## 进度（截至本次提交）
- Step 1 ✅ 参数解析/色板外移（chart/utils/parse、chart/theme/palette）
- Step 2 ✅ 数据层 src/chart/data/useChartData.ts
  - 架构：取数管线为模块级 async 函数 fetchChartData，refs + setState setters 经 ctx 参数注入
  - loading 为派生值（loadedSig !== requestSig），签名在请求发起时捕获
- Step 3 计算链迁入 chart/indicators/<name>/（adapter 纯计算 + runner hook + index 桶文件）：
  - SMC ✅ 已落盘并验证
    - 文件：adapter.ts / runner.ts / index.ts / adapter.test.ts（3 测试）
    - 导出：useSmcCandleBias(args) → Int8Array | null（K 线染色门控）
    - 双轨裁决：保留 components/SMCOverlay.tsx（页面实际渲染）；KLineChart 内
      SmcDrawPrimitive 绘制轨退役（Step 6 执行删除）；保留染色链 candleBias
  - WYCKOFF ✅ 已落盘并验证
    - 文件：adapter.ts / view.ts / runner.ts / index.ts / adapter.test.ts(4) / view.test.ts(8)
    - view.ts 三个消费端：draw（zigzag Primitive）/ columns（副图直方图点）/ dash 四件套（面板）
    - runner 返回完整 result：组件侧需镜像到 wyckoffResultRef 供图例（refreshWatermarkText）读取
  - PFT ⬜ 未开始 —— 开工前置条件（硬性）：
    1) 贴 KLineChart.tsx 内 pft/alligator 段原文（含鳄鱼线三线 series、AO、信号气泡、面板行）
    2) 贴 analysis/profitunity 导出签名（Select-String -Pattern "^export"）
    3) 先出「迁移清单」经确认，再写代码
  - FIB ⬜ / LIQ ⬜ 未开始（同样先贴原文再动笔）
- Step 6 ⬜（最后做）KLineChart 接线：删旧内联链、改调各 runner hook；SMC 绘制轨一并删除

## 硬约束（踩坑换来的，必须遵守）
1. react-hooks/set-state-in-effect：沿组件作用域函数全链路追踪 setState，包 useCallback
   躲不掉。解法：异步管线放模块级函数，setters 以参数注入（范本 useChartData.ts）。
2. react-hooks/exhaustive-deps：空 deps 的 useCallback 值也必须显式列入依赖数组
   （引用恒定，列入不改变实际重跑条件）。
3. react-hooks/refs：渲染期（含 useMemo 回调）不得读 ref.current。数据以值传入 hook
   （rows: ChartDataRow[]），依赖数组用 [rows]；数据层每次发布更换数组 identity，
   memo 触发时机与原 dataVersion 依赖一致。
4. max-lines-per-function：chart/ 有行数预算，超长纯逻辑提取为模块级函数。
5. 迁移保真：与原 KLineChart 内联实现逐行等价；算法函数沿用 analysis/ 仓，不改算法。
6. 不凭记忆推断字段名：迁移前必须读原代码/类型签名；测试夹具字段以真实类型为准
   （WYCKOFF 夹具曾靠推断，侥幸通过——不许再赌）。
7. 落盘完整性校验：每文件粘贴后跑 npm run build 确认无 TS2305 等残缺错误
   （SMC runner.ts 曾落盘不完整导致 TS2305，重发后通过）。

## 验收基线
npm run build 绿 / npm run lint 0 errors 0 warnings / npm test 21 passed
（Step2 6 + SMC 3 + WYCKOFF 12）

## Git 状态
已提交：refactor(chart): Step 3 部分——SMC/WYCKOFF 计算链迁入 chart/indicators
工作区干净，可随时回滚到此提交。

## 交付协议（AI 助手必须执行）
- 每条回复最多 1 个代码块、≤60 行，块尾附落盘指令 + 验收命令
- 出现污染 token（乱码/残缺变量名）立即作废该块重发，不得将污染块交付用户
- 每链顺序：adapter → view（如有）→ runner → index → 测试
- 迁移类任务：先读原文出清单，经确认后再写代码

## 下一步
PFT：等用户贴原文 → 出迁移清单 → 确认 → 按协议逐块交付。
