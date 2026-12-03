# 专门负责 SMC (Smart Money Concepts) 指标的数据获取与结构检测
# backend/src/api/controllers/smc_controller.py

import polars as pl
from src.analysis.price_adjust import load_kline
from src.analysis.smc import detect_smc_all


def get_smc_data(symbol: str, limit: int = 300, before_date: str | None = None,
                 adjust_type: str = "qfq", swing_length: int = 10):
    """
    返回结构化 dict（非 DataFrame 行），由前端 SMCOverlay 用 SeriesPrimitive 自绘：
    {
      structure: [...],        # BOS / CHoCH 事件
      order_blocks: [...],     # 订单块（含 mitigated 状态）
      fvg: [...],              # 公允价值缺口（含 filled 状态）
      equal_highs_lows: [...], # EQH / EQL
      premium_discount: {...}, # 溢价/折价区
      meta: {...}
    }
    无数据/异常时返回 None（路由层包装为 {"code": 200, "data": None}）
    """
    try:
        df = load_kline(symbol, adjust_type=adjust_type)
        if df is None or df.is_empty():
            return None

        # 支持向前翻页场景：只检测 before_date 之前的数据
        if before_date:
            df = df.filter(pl.col("trade_date") < before_date)
            if df.is_empty():
                return None

        # 只取最近 limit 根K线做结构检测，与前端可见窗口保持一致
        # （swing 检测需要左右各 swing_length 根的上下文，保底 100 根）
        df = df.tail(max(limit, 100))

        return detect_smc_all(df, swing_length=swing_length)

    except Exception:
        import traceback
        traceback.print_exc()
        return None
