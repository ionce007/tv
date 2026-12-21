# 项目交接文档（HANDOFF）—— 量化终端
> 用法：新会话第一条消息 = 粘贴本文件 + 一句需求描述。

## 技术栈
- 前端: React + TS + Vite(5173)，图表 lightweight-charts v5
- 后端: FastAPI + polars(8081)，API 前缀 /api，前端经 VITE_API_URL 配置

## 架构基线（已完成并验证）
1. 指标参数弹窗 = schema 驱动体系
   - src/paramRegistry.ts：全部指标的字段定义/初值/写回规则
     （两种存储约定并存：打包式 macd:"12,26,9" / 独立键式 avwap_*、smc_*）
   - src/components/ParamDialog.tsx：通用弹窗——模态(仅确定/取消可关)、
     标题栏可拖动+双击复位、68vh 滚动、group 分节标题
   - 新增指标参数弹窗 = 只在 paramRegistry 加描述符，App/KLineChart 零改动
2. AVWAP（完成）
   - 前端四参数 avwap_anchor/source/bands/bands_mult；锚定空 = 上市日
   - 主线逐点着色(#089981/#f23645/#787b86)；上下带恒计算、显隐前端切不重取
   - 后端 indicator_controller.py V2：calc_avwap_aligned，
     锚定优先级 avwap_anchor > anchor_date > 上市日
3. SMC（完成，忠实移植 LuxAlgo Pine v6）
   - src/analysis/smc.ts：computeSMC 逐 bar 状态机(leg/枢轴/BOS·CHoCH/OB/FVG/
     EQH·EQL/trailing/PD 区/candleBias) + applyPresentMode + computeMtfLevels
   - KLineChart.tsx：SmcDrawPrimitive 挂 K 线 series 绘制；已修复
     scope.media→bitmapSize 崩溃，draw 全体 try/catch 防拖垮图表
   - SMCOverlay.tsx 与后端 /api/smc 已退役（无引用，待删）
   - Color Candles：applyCandleData 按 candleBias 逐 bar 染色
   - 31 参数弹窗见 paramRegistry.smc

## 硬性约定（任何改动不得破坏）
- App.tsx DEFAULT_WATCHLIST = VITE_DEFAULT_WATCHLIST env 读取 + trim 回落
- KLineChart effect 6 fetch 签名排除 avwap_bands 与全部 smc_*
  （纯前端参数禁止触发网络重取）
- ParamDialog 模态硬约束：遮罩点击/ESC 均不关闭
- 请求参数（如 /kline limit=300）变更须先征询

## 待办
- [ ] 验证 SMC 修复补丁后清理：删 SMCOverlay.tsx、后端 /api/smc 端点
- [ ] indicator_controller.py 三处 [V2] 调试 print 待删
- [ ] /kline limit=300 时 ATR(200)/swing(50) 预热不足（是否调大待定）
