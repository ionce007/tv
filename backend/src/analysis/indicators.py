# ==============================================================================
# 文件名: indicators.py
# 功能说明:
#   量化指标计算核心库（基于 Polars 向量化实现）。
#   包含基础均线、BOLL、MACD、KDJ、CVD、AVWAP 及高级指标。
# 用法:
#   在 API 控制器中调用，例如：
#       df = calc_all_indicators(df, sma_period=20, macd_fast=12)
# ==============================================================================

import polars as pl
import numpy as np


def add_sma(df: pl.DataFrame, windows: list[int] = [5, 10, 20, 60]) -> pl.DataFrame:
    cols = [pl.col("close").rolling_mean(window_size=w).alias(f"sma_{w}") for w in windows]
    return df.with_columns(cols)


def add_ema(df: pl.DataFrame, windows: list[int] = [12, 26]) -> pl.DataFrame:
    cols = [pl.col("close").ewm_mean(span=w, adjust=False).alias(f"ema_{w}") for w in windows]
    return df.with_columns(cols)


def add_macd(df: pl.DataFrame, fast: int = 12, slow: int = 26, signal: int = 9) -> pl.DataFrame:
    ema_fast = pl.col("close").ewm_mean(span=fast, adjust=False)
    ema_slow = pl.col("close").ewm_mean(span=slow, adjust=False)
    dif = ema_fast - ema_slow
    dea = dif.ewm_mean(span=signal, adjust=False)
    macd = (dif - dea) * 2
    return df.with_columns([
        dif.alias("macd_dif"),
        dea.alias("macd_dea"),
        macd.alias("macd_hist")
    ])


def add_kdj(df: pl.DataFrame, n: int = 9, m1: int = 3, m2: int = 3) -> pl.DataFrame:
    low_n = pl.col("low").rolling_min(window_size=n)
    high_n = pl.col("high").rolling_max(window_size=n)
    rsv = pl.when(high_n == low_n).then(50.0).otherwise(
        (pl.col("close") - low_n) / (high_n - low_n) * 100
    )
    k = rsv.ewm_mean(alpha=1/m1, adjust=False)
    d = k.ewm_mean(alpha=1/m2, adjust=False)
    j = 3 * k - 2 * d
    return df.with_columns([
        k.alias("kdj_k"),
        d.alias("kdj_d"),
        j.alias("kdj_j")
    ])


def add_rsi(df: pl.DataFrame, window: int = 14) -> pl.DataFrame:
    delta = pl.col("close").diff()
    gain = pl.when(delta > 0).then(delta).otherwise(0)
    loss = pl.when(delta < 0).then(-delta).otherwise(0)
    avg_gain = gain.ewm_mean(alpha=1/window, adjust=False)
    avg_loss = loss.ewm_mean(alpha=1/window, adjust=False)
    rs = avg_gain / avg_loss
    rsi = 100 - (100 / (1 + rs))
    return df.with_columns(rsi.alias(f"rsi_{window}"))


def add_bollinger_bands(df: pl.DataFrame, window: int = 20, num_std: float = 2.0) -> pl.DataFrame:
    mid = pl.col("close").rolling_mean(window_size=window)
    std = pl.col("close").rolling_std(window_size=window)
    return df.with_columns([
        mid.alias("boll_mid"),
        (mid + num_std * std).alias("boll_upper"),
        (mid - num_std * std).alias("boll_lower")
    ])


def add_atr(df: pl.DataFrame, window: int = 14) -> pl.DataFrame:
    prev_close = pl.col("close").shift(1)
    tr1 = pl.col("high") - pl.col("low")
    tr2 = (pl.col("high") - prev_close).abs()
    tr3 = (pl.col("low") - prev_close).abs()
    tr = pl.max_horizontal(tr1, tr2, tr3)
    atr = tr.ewm_mean(alpha=1/window, adjust=False)
    return df.with_columns(atr.alias(f"atr_{window}"))


def add_kama(df: pl.DataFrame, n: int = 10, fast: int = 2, slow: int = 30) -> pl.DataFrame:
    close = df["close"].to_numpy()
    length = len(close)
    kama = np.zeros(length)
    if length < n:
        return df.with_columns(pl.Series(f"kama_{n}", close))
    kama[:n] = close[:n]
    fast_sc = 2 / (fast + 1)
    slow_sc = 2 / (slow + 1)
    for i in range(n, length):
        change = abs(close[i] - close[i-n])
        volatility = sum(abs(close[j] - close[j-1]) for j in range(i-n+1, i+1))
        er = change / volatility if volatility != 0 else 0
        sc = (er * (fast_sc - slow_sc) + slow_sc) ** 2
        kama[i] = kama[i-1] + sc * (close[i] - kama[i-1])
    return df.with_columns(pl.Series(f"kama_{n}", kama))


def add_chop(df: pl.DataFrame, window: int = 14) -> pl.DataFrame:
    high, low, close = pl.col("high"), pl.col("low"), pl.col("close")
    tr = pl.max_horizontal(high - low, (high - close.shift(1)).abs(), (low - close.shift(1)).abs())
    atr_sum = tr.rolling_sum(window_size=window)
    hh = high.rolling_max(window_size=window)
    ll = low.rolling_min(window_size=window)
    chop_val = 100 * (atr_sum / (hh - ll)).log10() / np.log10(window)
    return df.with_columns(chop_val.alias(f"chop_{window}"))


def add_connors_rsi(df: pl.DataFrame, rsi_period: int = 3, streak_period: int = 2, rank_period: int = 100) -> pl.DataFrame:
    close = df["close"].to_numpy()
    length = len(close)
    if length < rank_period:
        return df

    delta = np.diff(close, prepend=close[0])
    gain = np.where(delta > 0, delta, 0)
    loss = np.where(delta < 0, -delta, 0)

    def wilder_smooth(arr, period):
        out = np.zeros_like(arr)
        if len(arr) > 0:
            out[0] = arr[0]
        for i in range(1, len(arr)):
            out[i] = out[i-1] + (arr[i] - out[i-1]) / period
        return out

    avg_gain = wilder_smooth(gain, rsi_period)
    avg_loss = wilder_smooth(loss, rsi_period)
    rs = avg_gain / np.where(avg_loss == 0, 1e-9, avg_loss)
    rsi_price = 100 - (100 / (1 + rs))

    streak = np.zeros(length)
    for i in range(1, length):
        if close[i] > close[i-1]:
            streak[i] = max(streak[i-1] + 1, 1) if streak[i-1] >= 0 else 1
        elif close[i] < close[i-1]:
            streak[i] = min(streak[i-1] - 1, -1) if streak[i-1] <= 0 else -1
        else:
            streak[i] = 0

    streak_gain = np.where(streak > 0, streak, 0)
    streak_loss = np.where(streak < 0, -streak, 0)
    streak_avg_gain = wilder_smooth(streak_gain, streak_period)
    streak_avg_loss = wilder_smooth(streak_loss, streak_period)
    streak_rs = streak_avg_gain / np.where(streak_avg_loss == 0, 1e-9, streak_avg_loss)
    rsi_streak = 100 - (100 / (1 + streak_rs))

    roc = np.zeros(length)
    roc[1:] = (close[1:] - close[:-1]) / close[:-1]

    percent_rank = np.zeros(length)
    for i in range(rank_period, length):
        window = roc[i-rank_period+1:i+1]
        percent_rank[i] = np.sum(window < roc[i]) / rank_period * 100

    crsi = (rsi_price + rsi_streak + percent_rank) / 3
    return df.with_columns(pl.Series("crsi", crsi))


def add_ulcer_index(df: pl.DataFrame, window: int = 14) -> pl.DataFrame:
    rolling_max = pl.col("close").rolling_max(window_size=window)
    drawdown = ((pl.col("close") - rolling_max) / rolling_max) * 100
    ulcer = (drawdown ** 2).rolling_mean(window_size=window).sqrt()
    return df.with_columns(ulcer.alias(f"ulcer_{window}"))


def add_pring_ksk_enhanced(df: pl.DataFrame, k: float = 1.0, use_log_returns: bool = False, smooth_method: str = "sma") -> pl.DataFrame:
    periods = [10, 15, 20, 30, 40, 65, 75, 100, 195, 265, 390, 530]
    smooths = [10, 10, 10, 15, 50, 65, 75, 100, 130, 130, 130, 195]
    weights = [1, 2, 3, 4, 1, 2, 3, 4, 1, 2, 3, 4]
    close = pl.col("close")
    ksk_expr = None
    for p, s, w in zip(periods, smooths, weights):
        p_k, s_k = max(int(p * k), 2), max(int(s * k), 2)
        roc = (close / close.shift(p_k)).log() * 100 if use_log_returns else ((close - close.shift(p_k)) / close.shift(p_k)) * 100
        smoothed = roc.ewm_mean(span=s_k, adjust=False) if smooth_method == "ema" else roc.rolling_mean(window_size=s_k)
        term = smoothed * w
        ksk_expr = term if ksk_expr is None else ksk_expr + term
    return df.with_columns((ksk_expr / 10).alias(f"pring_ksk_enh_k{k}"))


def add_ttm_squeeze(df: pl.DataFrame, bb_len: int = 20, bb_mult: float = 2.0, kc_len: int = 20, kc_mult: float = 1.5) -> pl.DataFrame:
    # 1. 布林带
    df = df.with_columns([
        pl.col("close").rolling_mean(window_size=bb_len).alias("bb_mid"),
        pl.col("close").rolling_std(window_size=bb_len).alias("bb_std")
    ])
    df = df.with_columns([
        (pl.col("bb_mid") + bb_mult * pl.col("bb_std")).alias("bb_upper"),
        (pl.col("bb_mid") - bb_mult * pl.col("bb_std")).alias("bb_lower")
    ])

    # 2. 肯特纳通道
    prev_close = pl.col("close").shift(1)
    tr = pl.max_horizontal(
        pl.col("high") - pl.col("low"),
        (pl.col("high") - prev_close).abs(),
        (pl.col("low") - prev_close).abs()
    )
    df = df.with_columns(tr.alias("_tr"))
    df = df.with_columns([
        pl.col("close").ewm_mean(span=kc_len, adjust=False).alias("kc_mid"),
        pl.col("_tr").ewm_mean(span=kc_len, adjust=False).alias("kc_atr")
    ])
    df = df.with_columns([
        (pl.col("kc_mid") + kc_mult * pl.col("kc_atr")).alias("kc_upper"),
        (pl.col("kc_mid") - kc_mult * pl.col("kc_atr")).alias("kc_lower")
    ])

    # 3. 挤压状态
    squeeze_on = (pl.col("bb_upper") < pl.col("kc_upper")) & (pl.col("bb_lower") > pl.col("kc_lower"))

    # 4. 动量 (用最高最低价的中点与收盘价的差值，保证有正负且波动明显)
    highest_high = pl.col("high").rolling_max(window_size=bb_len)
    lowest_low = pl.col("low").rolling_min(window_size=bb_len)
    mid_line = (highest_high + lowest_low) / 2
    delta = pl.col("close") - mid_line
    momentum = delta.ewm_mean(span=10, adjust=False)

    # 5. 为了防止数值太小，强制按当日收盘价进行归一化放大（让柱子在 -1 到 1 左右波动）
    momentum_norm = momentum / pl.col("close") * 100

    return df.with_columns([
        squeeze_on.alias("squeeze_on"),
        momentum_norm.alias("squeeze_momentum")
    ]).drop(["_tr", "bb_mid", "bb_std", "kc_mid", "kc_atr", "bb_upper", "bb_lower", "kc_upper", "kc_lower"])


def add_vwap(df: pl.DataFrame, window: int = None) -> pl.DataFrame:
    typical_price = (pl.col("high") + pl.col("low") + pl.col("close")) / 3
    vol = pl.col("vol")
    if window is None:
        cum_tp_vol = (typical_price * vol).cum_sum()
        cum_vol = vol.cum_sum()
        vwap_val = cum_tp_vol / cum_vol
        name = "vwap_cum"
    else:
        rolling_tp_vol = (typical_price * vol).rolling_sum(window_size=window)
        rolling_vol = vol.rolling_sum(window_size=window)
        vwap_val = rolling_tp_vol / rolling_vol
        name = f"vwap_{window}"
    return df.with_columns(vwap_val.alias(name))


def add_anchored_vwap(df: pl.DataFrame, anchor_date: str = None) -> pl.DataFrame:
    tp = (pl.col("high") + pl.col("low") + pl.col("close")) / 3
    if anchor_date:
        mask = pl.col("trade_date") >= anchor_date
        tp = pl.when(mask).then(tp).otherwise(0.0)
        vol = pl.when(mask).then(pl.col("vol")).otherwise(0.0)
    else:
        vol = pl.col("vol")
    cum_tp_vol = (tp * vol).cum_sum()
    cum_vol = vol.cum_sum()
    avwap = pl.when(cum_vol == 0).then(None).otherwise(cum_tp_vol / cum_vol)
    return df.with_columns(avwap.alias("avwap"))


# ★ 新增：均量线（成交量移动平均）================================================
# - 对 vol 列做简单移动平均（SMA）
# - 成交量不受复权影响，qfq / hfq / none 计算结果一致，无需区分 adjust_type
# - periods 依次映射到 vol_ma1 / vol_ma2 / vol_ma3（最多 3 条，超出部分忽略）
# - 窗口未满的前 n-1 行为 null，API 层统一清洗后前端 safeNum 自动跳过
# - 前提：df 已按 trade_date 升序排列（与其它 MA 类指标同一前提）
# ============================================================================
def add_vol_ma(df: pl.DataFrame, periods: list[int] = [5, 10, 20]) -> pl.DataFrame:
    cols = []
    for i, n in enumerate(periods[:3], start=1):
        n = max(1, int(n))
        cols.append(pl.col("vol").rolling_mean(window_size=n).alias(f"vol_ma{i}"))
    return df.with_columns(cols)


# === 核心聚合入口，支持动态参数 ===
def calc_all_indicators(
    df: pl.DataFrame,
    sma_period: int = 20,
    boll_period: int = 20,
    macd_fast: int = 12,
    macd_slow: int = 26,
    macd_signal: int = 9,
    kdj_period: int = 9
) -> pl.DataFrame:
    df = df.sort("trade_date")
    df = add_sma(df, windows=[5, 10, sma_period, 60])
    df = add_ema(df, windows=[macd_fast, macd_slow])
    df = add_macd(df, fast=macd_fast, slow=macd_slow, signal=macd_signal)
    df = add_kdj(df, n=kdj_period)
    df = add_rsi(df)
    df = add_bollinger_bands(df, window=boll_period)
    df = add_atr(df)
    df = add_kama(df, n=10)
    df = add_chop(df)
    df = add_connors_rsi(df)
    df = add_ulcer_index(df)
    df = add_pring_ksk_enhanced(df)
    df = add_vwap(df)
    return df
