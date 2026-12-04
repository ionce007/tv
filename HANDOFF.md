# HANDOF — 量化终端开发交接文档

> 最后更新：本次会话结束（Liquidity Structure & Order Flow 右侧渲染修复并入）

## 1. 项目概述

A 股 K 线量化终端：React 18 + TypeScript + Vite + lightweight-charts v5，后端 FastAPI
（K 线 / 指标计算）。主图 overlay 指标与副图指标均支持「图例齿轮 ⚙ → 独立参数弹窗」，
纯前端计算的指标参数变化即时生效、不触发网络请求。

## 2. 文件清单

| 文件 | 说明 |
|---|---|
| `src/App.tsx` | 工具栏（复权/主图/副图/VPVR/主题）、indicatorParams 全量默认值、参数弹窗路由 |
| `src/paramRegistry.ts` | 参数弹窗 schema 注册表（字段/分组/校验/中文选项） |
| `src/components/KLineChart.tsx` | 图表核心：series 管理、绘制 Primitive ×6、计算接线、齿轮命中 |
| `src/components/ParamDialog.tsx` | 通用模态弹窗（可拖动/双击复位/color 字段） |
| `src/components/VolumeProfile.tsx` | VPVR（未改动） |
| `src/analysis/smc.ts` | SMC 算法 |
| `src/analysis/wyckoffWave.ts` | WYCK 波动状态机 |
| `src/analysis/profitunity.ts` | 比尔·威廉斯利润统一 |
| `src/analysis/fibTrailingStop.ts` | 斐波那契移动止损 |
| `src/analysis/liquidityFlow.ts` | 流动性结构与订单流（分布/POC/VA/Void/曲线/Delta/气泡） |
| `src/services/tickData.ts` | 逐笔成交探测与按日买卖聚合（Tick Rule 兜底） |
| 后端 | **零改动**（`indicator_controller.py` 锚定优先级链不变） |

## 3. 渲染架构硬性约束（不得破坏）

1. **参数弹窗**：模态（遮罩/ESC 不关闭），标题栏可拖动、双击复位，确定/取消唯一关闭途径，
   body ≤68vh 滚动；schema 全部走 `paramRegistry.ts`。
2. **图例齿轮**：`IndicatorTitlePrimitive` 绘制 `⚙️` 并登记 `gearZones`；
   mousedown→click 位移 <4px 判定点击，`hitGear` 按 pane 定位（主图 pane0 / 副图按活动列表）。
3. **副图增删（effect 4）**：不重载数据、不重置视图——新增仅 `updateSubSeriesById(id)`；
   移除先 `removeSeries` 再对比 `chart.panes().length`（**v5 空窗格自愈**：移除最后一个
   series 会自动删窗格且后续索引前移，需 `panesBefore` 检测，否则误删相邻指标窗格）；
   前后保存/恢复 `getVisibleLogicalRange`。
4. **effect 6 排除名单**（纯前端参数不触发网络重取）：
   `avwap_bands`、`smc_*`、`wyckoff_*`、`profitunity_*`、`fibstop_*`、`liquidity_*`。
5. **K 线染色优先级**：Profitunity 区域染色 > SMC Color Candles > 主题默认。
6. **信息面板**：`WyckoffDashboardPrimitive` 三处复用（WYCK 副图 / PFT 主图 / LIQ 主图），
   支持 `divider` 分隔行；PFT/LIQ 用 Pine 同款深色固定配色。
7. **未来索引坐标**：`logicalToCoordinate` 对超出数据范围的逻辑索引返回 `null`。
   需要画未来（LIQ 曲线/spine、位移投影、FTS 延伸等）时使用
   **`baseIdx 基准坐标 + barSpacing 线性外推`**（见 `LiquidityChartPrimitive`）。
   多边形填充与描边各自独立重建路径（fill 后 beginPath 会清路径导致描边丢失）。
8. **AVWAP 默认锚定**：`getDefaultAvwapAnchor()` = 当前日期年份-1（同月同日，02-29 回落
   02-28）；清空输入仍表示锚定上市日（后端语义）。`avwap_anchor` 修改触发一次重取。

## 4. 指标清单

### 主图 overlay（OverlaysState 勾选，图例齿轮 target）

| 指标 | target | 计算文件 | 纯前端 | 要点 |
|---|---|---|---|---|
| SMA | `sma` | 后端 | 否 | 独立键式 `sma_count/sma_w1..w4`，1~4 条，前端色板 |
| KAMA | `kama` | 后端 | 否 | 同 SMA 结构 |
| BOLL | `boll` | 后端 | 否 | 打包式 `"20,2.0"` |
| AVWAP | `avwap` | 后端 | 否 | 锚定日期/价格源/标准差带；默认锚定最近一年 |
| SMC | `smc` | `analysis/smc.ts` | 是 | 31 参数全中文；BOS/CHoCH→结构破坏/性质转变；EQH/EQL→等高/等低；PDH/PDL→前日高/低 |
| Profitunity | `profitunity` | `analysis/profitunity.ts` | 是 | 鳄鱼线 3 系列 + 未来位移投影；三位智者；挂单/交易状态机；区域染色；6 行面板 |
| 斐波那契移动止损 | `fibstop` | `analysis/fibTrailingStop.ts` | 是 | 摆动点栈（同向更强原位更新/反向入栈）；棘轮止损；翻转位=Level 回撤位；渐变阴影带；默认色透明度按 Pine 8 位色常量（0x64/0x70） |
| 流动性结构与订单流 | `liquidity` | `analysis/liquidityFlow.ts` + `services/tickData.ts` | 是* | 150 bins 分布（近期量加权可选/中心加权平滑）；POC 三层发光线；最宽真空区；VAH/VAL/mid；累积深度曲线（spine 延伸 offset）；Delta 背景面板（仅 VA 内、止于曲线边缘）；异常量气泡（Z≥阈值 且 RVOL>1.5，三车道防重叠）；信息面板 |

### 副图（subIndicators，最多 4 个）

| 指标 | id | 数据来源 |
|---|---|---|
| 成交量+均量线 | `volume` | 后端（`vol_ma` 打包式） |
| MACD / KDJ | `macd` / `kdj` | 后端（打包式） |
| CVD / Delta / SQZ | `cvd` / `delta` / `squeeze` | 后端 |
| WYCK | `wyckoff` | `analysis/wyckoffWave.ts`（副图波动量柱 + 主图折线/标签 + 8 行面板） |

## 5. Delta 双数据源机制（LIQ 指标）

- 挂载/换股/数据变化时探测一次：`GET {VITE_API_URL}/ticks?symbol=&start_date=&end_date=`
  （8s 超时；返回 `{code:200,data:[{time,price,volume,side?}]}`）。
- 命中且窗口日期覆盖率 **≥50%** → 逐笔成交聚合 Delta（`side` 缺失按 Tick Rule 判向）；
  否则回落日K线估算（`close>open ? +vol : -vol`）。窗口内缺失日期逐日回落 K 线。
- 信息面板表头实时显示数据源（逐笔成交 / K线估算）；**后端上线 `/ticks` 后前端零改动自动切换**。

## 6. 变更日志

| # | 内容 | 涉及文件 |
|---|---|---|
| 1 | SMC 指标（纯前端，31 参数） | `smc.ts`、`KLineChart.tsx`、`paramRegistry.ts`、`App.tsx` |
| 2 | WYCK 指标（副图+主图+面板；ParamDialog 新增 color 类型） | `wyckoffWave.ts` 等 |
| 3 | WYCK/SMC 全量中文化（选项存储值同步中文） | `paramRegistry.ts`、`KLineChart.tsx`、`App.tsx` |
| 4 | WYCK 面板按用户对照表翻译（波动/多头波动/推进幅度/当前波动解读/上一段已完成波动） | `wyckoffWave.ts`、`KLineChart.tsx`、`paramRegistry.ts` |
| 5 | 副图增删不重载数据、不重置缩放（含误触历史翻页修复） | `KLineChart.tsx` |
| 6 | VOL+WYCK 同开取消 VOL 误删 WYCK 窗格修复（空窗格自愈检测） | `KLineChart.tsx` |
| 7 | Profitunity(利润统一)（鳄鱼线/智者/交易管理/区域染色/面板） | `profitunity.ts` 等 |
| 8 | 斐波那契移动止损（摆动栈/棘轮/渐变阴影带） | `fibTrailingStop.ts` 等 |
| 9 | 流动性结构与订单流（分布/POC/VA/Void/曲线/Delta 双数据源/气泡） | `liquidityFlow.ts`、`tickData.ts` 等 |
| 10 | ★ LIQ 右侧未渲染修复：`baseIdx + barSpacing` 线性外推替代 `logicalToCoordinate`（未来索引返回 null）；多边形描边路径独立重建；曲线 spine 汇合点；VAH/VAL 延伸 1.3×offset | `KLineChart.tsx` |
| — | AVWAP 默认锚定 = 最近一年（备忘执行） | `paramRegistry.ts`、`App.tsx` |

## 7. 待办 / 注意事项

- **后端 `/ticks` 接口**：实现后 LIQ 的 Delta 自动升级为逐笔口径（约定见 §5）。
- **许可**：SMC / WYCK / Profitunity / 斐波那契移动止损 / 流动性结构与订单流算法移植自
  LuxAlgo（Pine v6，CC BY-NC-SA 4.0），仅限非商业用途，建议在关于页保留出处。
- 副图指标上限 4 个（超限 alert）；LIQ 面板与 VPVR 右侧刻度同时开启时注意宽度让位。
- 键盘快捷键：←/→ 平移，↑/→ 缩放，PageUp/PageDown 切换自选股。
