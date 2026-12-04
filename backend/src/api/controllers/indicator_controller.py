# backend/src/api/controllers/indicator_controller.py
# ==============================================================================
# 修改说明（SMA/KAMA 参数化）:
# - import 新增 add_kama
# - SMA 分支：解析健壮化（isdigit 容错 + 去重 + 升序），支持任意窗口列表
# - 新增 KAMA 分支：与 SMA 同构，列名 kama_{n}（indicators.add_kama 现有实现复用）
# - 位置约束：所有按需计算分支必须在 before_date 过滤 / tail(limit) 之前
# ==============================================================================
import polars as pl
from src.analysis.price_adjust import load_kline
from src.analysis.indicators import (
    add_macd,
    add_kdj,
    add_bollinger_bands,
    add_rsi,
    add_sma,
    add_ema,
    add_kama,          # ★ 新增
    add_vol_ma,
)
# ===== AVWAP_V2 =====
from src.analysis.avwap import calc_avwap_aligned

def get_indicators_data(
    symbol: str,
    limit: int,
    before_date: str | None,
    anchor_date: str | None,
    indicators: dict,
    adjust_type: str = "qfq",
):
    try:
        df = load_kline(symbol, adjust_type=adjust_type)
        if df.is_empty():
            return []

        # ====== 按需计算主图指标 ======
        # ★ SMA：支持任意窗口列表（参数格式 "20,60" / "10,20,30" / "5,10,20,60"）
        if "sma" in indicators:
            windows: list[int] = []
            for x in str(indicators["sma"]).split(","):
                x = x.strip()
                if x.isdigit():
                    n = int(x)
                    if n >= 1 and n not in windows:
                        windows.append(n)
            if windows:
                df = add_sma(df, windows=windows)   # 输出列 sma_{w}

        if "ema" in indicators:
            windows = [int(w) for w in str(indicators["ema"]).split(",") if w]
            df = add_ema(df, windows=windows)

        if "boll" in indicators:
            params = str(indicators["boll"]).split(",")
            window = int(params[0]) if len(params) > 0 else 20
            num_std = float(params[1]) if len(params) > 1 else 2.0
            df = add_bollinger_bands(df, window=window, num_std=num_std)

        # ★ KAMA：与 SMA 同构（参数格式 "10" / "10,20"），复用现有 add_kama 实现
        if "kama" in indicators:
            periods: list[int] = []
            for x in str(indicators["kama"]).split(","):
                x = x.strip()
                if x.isdigit():
                    n = int(x)
                    if n >= 2 and n not in periods:  # KAMA 最小窗口 2
                        periods.append(n)
            for n in periods:
                df = add_kama(df, n=n)              # 输出列 kama_{n}

        # ====== ★ AVWAP_V2 ======
        if "avwap" in indicators or "avwap_anchor" in indicators:
            if "avwap_anchor" in indicators:
                _anchor = str(indicators.get("avwap_anchor") or "").strip() or None
            else:
                _anchor = anchor_date
            print(
                f">>> [V2] avwap branch, anchor={_anchor}, "
                f"source={indicators.get('avwap_source')}, mult={indicators.get('avwap_bands_mult')}"
            )
            df = calc_avwap_aligned(
                df,
                anchor_date=_anchor,
                source=str(indicators.get("avwap_source") or "hlc3"),
                bands_mult=indicators.get("avwap_bands_mult") or 2.0,
            )

        # ====== 按需计算副图指标 ======
        if "macd" in indicators:
            params = [int(x) for x in str(indicators["macd"]).split(",")]
            df = add_macd(df, fast=params[0], slow=params[1], signal=params[2])

        if "kdj" in indicators:
            params = [int(x) for x in str(indicators["kdj"]).split(",")]
            df = add_kdj(df, n=params[0], m1=params[1], m2=params[2])

        if "rsi" in indicators:
            window = int(indicators["rsi"])
            df = add_rsi(df, window=window)

        # 均量线分支
        if "vol_ma" in indicators:
            raw = str(indicators["vol_ma"]).strip()
            periods = [
                int(x) for x in raw.split(",")
                if x.strip().isdigit() and int(x) >= 1
            ]
            if not periods:
                periods = [5, 10, 20]
            df = add_vol_ma(df, periods=periods)

        # ====== 过滤和返回 ======
        if before_date:
            df = df.filter(pl.col("trade_date") < before_date)
            if df.height == 0:
                return []

        df_result = df.tail(limit)

        # 清洗 NaN
        float_cols = [
            c for c, t in zip(df_result.columns, df_result.dtypes)
            if t == pl.Float64
        ]
        df_result = df_result.with_columns([
            pl.col(c).fill_nan(None) for c in float_cols
        ])

        return df_result.to_dicts()
    except Exception as e:
        import traceback
        traceback.print_exc()
        return []
