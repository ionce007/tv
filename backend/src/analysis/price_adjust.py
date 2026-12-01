# src/analysis/price_adjust.py
import polars as pl
from config import KLINE_ROOT

def load_kline(symbol: str, adjust_type: str = "qfq") -> pl.DataFrame:
    base_dir = KLINE_ROOT / "period=day" / f"symbol={symbol}"
    f_raw = base_dir / "data.parquet"
    f_hfq = base_dir / "data_hfq.parquet"

    if not f_raw.exists():
        raise FileNotFoundError(f"{symbol} 缺少原始数据文件")

    cols = ["trade_date", "open", "high", "low", "close", "vol", "amount"]
    
    if adjust_type == "none":
        df = pl.read_parquet(f_raw, columns=cols)
        return df.with_columns(pl.lit(symbol).alias("symbol"))
        
    if not f_hfq.exists():
        raise FileNotFoundError(f"{symbol} 缺少后复权数据文件")
        
    df_raw = pl.read_parquet(f_raw, columns=cols)
    df_hfq = pl.read_parquet(f_hfq, columns=cols)

    if adjust_type == "hfq":
        return df_hfq.with_columns(pl.lit(symbol).alias("symbol"))

    # 前复权
    last_raw = df_raw.sort("trade_date").tail(1)
    last_hfq = df_hfq.sort("trade_date").tail(1)
    latest_raw_close = last_raw["close"][0]
    latest_hfq_close = last_hfq["close"][0]
    
    factor = latest_raw_close / latest_hfq_close if latest_hfq_close != 0 else 1.0

    return df_hfq.with_columns([
        (pl.col("open") * factor).alias("open"),
        (pl.col("high") * factor).alias("high"),
        (pl.col("low") * factor).alias("low"),
        (pl.col("close") * factor).alias("close"),
        pl.lit(symbol).alias("symbol")
    ])
    
# 追加兼容别名（防止报错）
def load_qfq(symbol: str) -> pl.DataFrame:
    return load_kline(symbol, adjust_type="qfq")