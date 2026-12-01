# 专门负责按需计算指标，只计算前端请求的指标
# backend/src/api/controllers/indicator_controller.py

import polars as pl
from src.analysis.price_adjust import load_kline
from src.analysis.indicators import (
    add_macd,
    add_kdj,
    add_bollinger_bands,
    add_rsi,
    add_sma,
    add_ema,
    add_anchored_vwap,
    add_vol_ma  # ★ 新增：均量线
)


def get_indicators_data(symbol: str, limit: int, before_date: str | None, anchor_date: str | None, indicators: dict, adjust_type: str = "qfq"):
    try:
        df = load_kline(symbol, adjust_type=adjust_type)  # 指标默认用前复权计算

        if df.is_empty():
            return []

        # ====== 按需计算主图指标 ======
        if "sma" in indicators:
            windows = [int(w) for w in str(indicators["sma"]).split(",") if w]
            df = add_sma(df, windows=windows)

        if "ema" in indicators:
            windows = [int(w) for w in str(indicators["ema"]).split(",") if w]
            df = add_ema(df, windows=windows)

        if "boll" in indicators:
            # 参数格式: "20,2.0" (周期, 倍数)
            params = str(indicators["boll"]).split(",")
            window = int(params[0]) if len(params) > 0 else 20
            num_std = float(params[1]) if len(params) > 1 else 2.0
            df = add_bollinger_bands(df, window=window, num_std=num_std)

        if "avwap" in indicators:
            df = add_anchored_vwap(df, anchor_date=anchor_date)

        # ====== 按需计算副图指标 ======
        if "macd" in indicators:
            # 参数格式: "12,26,9" (快线, 慢线, 信号线)
            params = [int(x) for x in str(indicators["macd"]).split(",")]
            df = add_macd(df, fast=params[0], slow=params[1], signal=params[2])

        if "kdj" in indicators:
            # 参数格式: "9,3,3" (N, M1, M2)
            params = [int(x) for x in str(indicators["kdj"]).split(",")]
            df = add_kdj(df, n=params[0], m1=params[1], m2=params[2])

        if "rsi" in indicators:
            window = int(indicators["rsi"])
            df = add_rsi(df, window=window)

        # ★ 新增：均量线分支 ================================================
        # 参数格式: "5,10,20" (三条均量线周期，逗号分隔，最多 3 条)
        # - 成交量与复权无关，qfq/hfq/none 结果一致
        # - 返回列: vol_ma1 / vol_ma2 / vol_ma3
        # - 参数为空或非法时回落到默认 5/10/20，保证首次加载即有均量线
        if "vol_ma" in indicators:
            raw = str(indicators["vol_ma"]).strip()
            periods = [int(x) for x in raw.split(",") if x.strip().isdigit() and int(x) >= 1]
            if not periods:
                periods = [5, 10, 20]
            df = add_vol_ma(df, periods=periods)
        # ==================================================================

        # ====== 过滤和返回 ======
        if before_date:
            df = df.filter(pl.col("trade_date") < before_date)

        if df.height == 0:
            return []

        df_result = df.tail(limit)

        # 清洗 NaN
        float_cols = [c for c, t in zip(df_result.columns, df_result.dtypes) if t == pl.Float64]
        df_result = df_result.with_columns([
            pl.col(c).fill_nan(None) for c in float_cols
        ])

        return df_result.to_dicts()

    except Exception as e:
        import traceback
        traceback.print_exc()
        return []
