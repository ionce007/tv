# src/analysis/price_adjust.py
import polars as pl

from src.ingest.common import DAY_PERIOD, HFQ_PERIOD, local_file, read_local

_COLS = ["trade_date", "open", "high", "low", "close", "vol", "amount"]


def _read(period: str, symbol: str, label: str) -> pl.DataFrame:
    fp = local_file(period, symbol)
    if not fp.exists():
        raise FileNotFoundError(f"{symbol} 缺少{label}数据文件：{fp}")
    return read_local(period, symbol, columns=_COLS)


def load_kline(symbol: str, adjust_type: str = "qfq") -> pl.DataFrame:
    if adjust_type not in {"none", "hfq", "qfq"}:
        raise ValueError(f"adjust_type 必须是 none/hfq/qfq，实得 {adjust_type!r}")

    df_raw = _read(DAY_PERIOD, symbol, "原始")

    if adjust_type == "none":
        return df_raw.with_columns(pl.lit(symbol).alias("symbol"))

    df_hfq = _read(HFQ_PERIOD, symbol, "后复权")

    if adjust_type == "hfq":
        return df_hfq.with_columns(pl.lit(symbol).alias("symbol"))

    # 前复权：以最新交易日原始收盘价为基准，缩放整条后复权序列。
    last_raw = df_raw.sort("trade_date").tail(1)
    last_hfq = df_hfq.sort("trade_date").tail(1)

    raw_date = last_raw["trade_date"][0]
    hfq_date = last_hfq["trade_date"][0]
    if raw_date != hfq_date:
        raise ValueError(
            f"{symbol} 原始日线与后复权最新日期不一致："
            f"{raw_date} vs {hfq_date}，请先补齐日线和后复权"
        )

    latest_raw_close = last_raw["close"][0]
    latest_hfq_close = last_hfq["close"][0]
    factor = latest_raw_close / latest_hfq_close if latest_hfq_close != 0 else 1.0

    return df_hfq.with_columns([
        (pl.col("open") * factor).alias("open"),
        (pl.col("high") * factor).alias("high"),
        (pl.col("low") * factor).alias("low"),
        (pl.col("close") * factor).alias("close"),
        pl.lit(symbol).alias("symbol"),
    ])


def load_qfq(symbol: str) -> pl.DataFrame:
    return load_kline(symbol, adjust_type="qfq")
