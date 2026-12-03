# ==============================================================================
# 文件名: avwap.py
# 功能说明: 锚定 VWAP (Anchored VWAP) —— 对齐 LuxAlgo/TradingView AVWAP 指标
# 参数语义:
#   anchor_date = None / ""    → 锚定上市日（全量数据首根）
#   anchor_date = "YYYY-MM-DD" → 锚定该日期（取 >= 该日的首个交易日）
#   source       = hlc3/hl2/ohlc4/close/open/high/low（权重价格源，默认 hlc3）
#   bands_mult   = 标准差带倍数（默认 2.0；上/下轨恒输出，显隐由前端控制）
# 输出列: avwap / avwap_upper / avwap_lower（锚定点之前均为 null）
# 算法参考: LuxAlgo "Anchored VWAP" Pine Script (CC BY-NC-SA 4.0):
#   avwap = Σ(src·vol)/Σvol
#   stdev = sqrt(max(Σ(src²·vol)/Σvol - avwap², 0))   # 负方差(浮点误差)截断为 0
#   upper = avwap + mult·stdev ; lower = avwap - mult·stdev
# ==============================================================================

import math
import polars as pl

VALID_SOURCES = {"hlc3", "hl2", "ohlc4", "close", "open", "high", "low"}


def calc_avwap_aligned(
    df: pl.DataFrame,
    anchor_date: str | None = None,
    source: str = "hlc3",
    bands_mult: float = 2.0,
) -> pl.DataFrame:
    """计算锚定 VWAP，返回带 avwap / avwap_upper / avwap_lower 三列、与输入等长的 DataFrame"""
    if df is None or df.is_empty():
        return df
    df = df.sort("trade_date")
    n = df.height
    if source not in VALID_SOURCES:
        source = "hlc3"
    try:
        bands_mult = float(bands_mult)
    except (TypeError, ValueError):
        bands_mult = 2.0

    o = df["open"].to_list()
    h = df["high"].to_list()
    l = df["low"].to_list()
    c = df["close"].to_list()
    v = df["vol"].to_list()

    def src_at(i: int) -> float | None:
        if source == "hlc3":
            vals = (h[i], l[i], c[i])
        elif source == "hl2":
            vals = (h[i], l[i])
        elif source == "ohlc4":
            vals = (o[i], h[i], l[i], c[i])
        else:
            vals = ({"close": c, "open": o, "high": h, "low": l}[source][i],)
        if any(x is None for x in vals):
            return None
        return sum(float(x) for x in vals) / len(vals)

    # 锚定起点索引 = 第一个 trade_date >= anchor_date 的行号（无锚定 → 0 = 上市日）
    if anchor_date:
        anchor_date = str(anchor_date)[:10].replace("/", "-")
        start_idx = df.filter(pl.col("trade_date") < anchor_date).height
    else:
        start_idx = 0

    if start_idx >= n:
        # 锚定日期晚于最后交易日 → 无法锚定，三列全 null
        nullf = pl.lit(None, dtype=pl.Float64)
        return df.with_columns([
            nullf.alias("avwap"),
            nullf.alias("avwap_upper"),
            nullf.alias("avwap_lower"),
        ])

    avwap_vals: list[float | None] = [None] * n
    upper_vals: list[float | None] = [None] * n
    lower_vals: list[float | None] = [None] * n

    sum_pv = 0.0    # Σ src·vol
    sum_v = 0.0     # Σ vol
    sum_pv2 = 0.0   # Σ src²·vol

    for i in range(start_idx, n):
        s = src_at(i)
        # vol 缺失按 0（等价 Pine 的 nz(volume)）；src 缺失跳过累积，线保持前值延伸
        w = float(v[i]) if v[i] is not None else 0.0
        if s is not None:
            sum_pv += s * w
            sum_v += w
            sum_pv2 += s * s * w
        if sum_v > 0:
            av = sum_pv / sum_v
            var = sum_pv2 / sum_v - av * av
            sd = math.sqrt(var) if var > 0 else 0.0
            avwap_vals[i] = av
            upper_vals[i] = av + bands_mult * sd
            lower_vals[i] = av - bands_mult * sd

    return df.with_columns([
        pl.Series("avwap", avwap_vals, dtype=pl.Float64),
        pl.Series("avwap_upper", upper_vals, dtype=pl.Float64),
        pl.Series("avwap_lower", lower_vals, dtype=pl.Float64),
    ])
