# backend/src/api/controllers/kline_controller.py
import polars as pl
from datetime import date, timedelta
from config import DATA_ROOT
from src.analysis.price_adjust import load_qfq
from src.analysis.indicators import calc_all_indicators, add_anchored_vwap

# 数据文件路径常量
BASIC_INFO_FILE = DATA_ROOT / "basic_info.parquet"
CAPITAL_CHANGES_FILE = DATA_ROOT / "capital_changes.parquet"
CVD_DIR = DATA_ROOT / "daily_cvd"

def get_kline_data(symbol: str, limit: int, before_date: str | None = None, anchor_date: str | None = None):
    """
    获取指定股票的前复权 K 线，并计算全套指标、动态换手率、AVWAP 和日线 CVD。
    """
    # 1. 加载基础 K 线数据
    df = load_qfq(symbol)
    if df.is_empty():
        return None

    # 2. 计算基础指标（包含均线、MACD、KDJ等）
    df = calc_all_indicators(df)
    
    # 3. 【核心修复】：调用 TTM Squeeze 计算
    # 把 SQZ 指标算进去！
    from src.analysis.indicators import add_ttm_squeeze
    df = add_ttm_squeeze(df)
        
    # 4. 计算 AVWAP
    if anchor_date:
        df = add_anchored_vwap(df, anchor_date=anchor_date)
    else:
        df = add_anchored_vwap(df) 

    # 5. 动态历史换手率计算
    tdx_symbol_val = symbol
    current_float_shares = 0.0
    
    # 从基础信息中获取流通股本
    if BASIC_INFO_FILE.exists():
        basic_df = pl.read_parquet(BASIC_INFO_FILE).filter(pl.col("tdx_symbol") == tdx_symbol_val)
        if not basic_df.is_empty():
            current_float_shares = basic_df["float_shares"][0] or 0.0
    
    # 从股本变迁表中获取历史动态股本
    shares_df = pl.DataFrame()
    if CAPITAL_CHANGES_FILE.exists():
        shares_df = pl.read_parquet(CAPITAL_CHANGES_FILE).filter(pl.col("tdx_symbol") == tdx_symbol_val)
    
    if not shares_df.is_empty():
        df = df.with_columns(pl.col("trade_date").cast(pl.Utf8)).sort("trade_date")
        shares_df = shares_df.with_columns(pl.col("change_date").cast(pl.Utf8)).sort("change_date")
        
        # 使用 asof join 匹配历史每一天的流通股本
        df = df.join_asof(
            shares_df.select(["change_date", "prev_float_shares", "new_float_shares"]),
            left_on="trade_date",
            right_on="change_date",
            strategy="backward"
        )
        
        # 处理缺失值：如果匹配不到，用变迁前股本或当前股本兜底
        first_event_prev = shares_df["prev_float_shares"][0] if len(shares_df) > 0 and shares_df["prev_float_shares"][0] > 0 else current_float_shares
        fallback_shares = first_event_prev if first_event_prev > 0 else current_float_shares
        
        df = df.with_columns(
            pl.coalesce([pl.col("new_float_shares"), pl.lit(fallback_shares)]).alias("current_float_shares")
        )
        
        # 极端情况下的零值防御
        df = df.with_columns(
            pl.when(pl.col("current_float_shares") <= 0)
            .then(fallback_shares)
            .otherwise(pl.col("current_float_shares"))
            .alias("current_float_shares")
        )
    else:
        df = df.with_columns(pl.lit(current_float_shares).alias("current_float_shares"))

    # 计算真实换手率 (vol 单位通常是股或手，这里假设单位为股。如果为手，需要 * 100)
    df = df.with_columns([
        pl.when(pl.col("current_float_shares") > 0)
        .then((pl.col("vol") / pl.col("current_float_shares")) * 100)
        .otherwise(0.0)
        .alias("turnover_rate")
    ])

    # 清理中间计算列
    drop_cols = ["change_date", "prev_float_shares", "new_float_shares", "current_float_shares"]
    df = df.drop([c for c in drop_cols if c in df.columns])

    # 5. 合并日线 CVD (每日Delta和累计CVD)
    cvd_file = CVD_DIR / f"symbol={symbol}" / "data.parquet"
    if cvd_file.exists():
        cvd_df = pl.read_parquet(cvd_file).select(["trade_date", "cvd", "delta"])
        df = df.join(cvd_df, on="trade_date", how="left")
    else:
        df = df.with_columns([
            pl.lit(None).cast(pl.Float64).alias("cvd"),
            pl.lit(None).cast(pl.Float64).alias("delta")
        ])

    # 6. 过滤日期与切片返回
    if before_date:
        df_slice = df.filter(pl.col("trade_date") < before_date)
    else:
        df_slice = df
        
    if df_slice.height == 0:
        return []  # 返回空列表，表示没有更多数据了
        
    df_result = df_slice.tail(limit)
    
    # 7. 数据清洗（将 NaN 转为 null，防止前端绘图报错）
    float_cols = [c for c, t in zip(df_result.columns, df_result.dtypes) if t == pl.Float64]
    df_result = df_result.with_columns([
        pl.col(c).fill_nan(None) for c in float_cols
    ])
    
    return df_result.to_dicts()

# ================= VPVR 数据接口 =================

def get_vpvr_data(symbol: str, start_date: str, end_date: str, bins: int = 100):
    """
    获取指定日期区间的 VPVR。
    优先读取本地逐笔数据，如果没有，则降级使用日线估算。
    """
    # 1. 尝试读取本地逐笔数据
    tick_pattern = str(DATA_ROOT / "ticks" / "trade_date=*" / f"symbol={symbol}" / "*.parquet")
    
    try:
        # 用 pl.scan_parquet 过滤出该日期区间的数据
        lf = pl.scan_parquet(tick_pattern).filter(
            (pl.col("trade_date") >= start_date) & (pl.col("trade_date") <= end_date)
        )
        
        # 先算一下有没有数据
        stats = lf.select([
            pl.col("price").min().alias("min_p"),
            pl.col("price").max().alias("max_p"),
            pl.len().alias("count")
        ]).collect()
        
        # 如果本地没有这期间的逐笔数据，进入降级方案
        if stats.height == 0 or stats["count"][0] == 0:
            return get_vpvr_fallback(symbol, start_date, end_date, bins)

        min_price = stats["min_p"][0]
        max_price = stats["max_p"][0]
        
        if max_price == min_price:
            return {"min_price": min_price, "max_price": max_price, "profile": []}

        bin_size = (max_price - min_price) / bins
        
        # 2. 核心聚合 (逐笔精准版)
        result = (
            lf.with_columns([
                ((pl.col("price") - min_price) / bin_size).floor().cast(pl.Int32).alias("bin_idx")
            ])
            .group_by("bin_idx")
            .agg([
                pl.col("vol").sum().alias("vol"),
                pl.when(pl.col("bs_flag") == 0).then(pl.col("vol")).otherwise(0).sum().alias("buy"),
                pl.when(pl.col("bs_flag") == 1).then(pl.col("vol")).otherwise(0).sum().alias("sell"),
            ])
            .with_columns([
                (min_price + (pl.col("bin_idx") + 0.5) * bin_size).alias("price")
            ])
            .sort("bin_idx")
            .collect()
        )
        
        # 找出 POC
        poc_row = result.sort("vol", descending=True).head(1)
        poc_price = poc_row["price"][0] if poc_row.height > 0 else None
        
        return {
            "min_price": min_price,
            "max_price": max_price,
            "poc": poc_price,
            "profile": result.to_dicts()
        }
    except Exception as e:
        print(f"VPVR计算失败: {e}")
        return {"error": str(e), "profile": []}

def get_vpvr_fallback(symbol, start_date, end_date, bins):
    """降级方案：用日线估算（当逐笔数据缺失时）"""
    try:
        df = load_qfq(symbol)
        if df.is_empty():
            return {"error": "no data", "profile": []}
            
        df = df.filter((pl.col("trade_date") >= start_date) & (pl.col("trade_date") <= end_date))
        if df.is_empty():
            return {"error": "no data in range", "profile": []}
            
        min_price = df["low"].min()
        max_price = df["high"].max()
        if max_price == min_price:
            return {"min_price": min_price, "max_price": max_price, "profile": []}
            
        bin_size = (max_price - min_price) / bins
        
        # 用日线的 high/low 去均摊成交量
        result = []
        for i in range(bins):
            # 简化的日线估算，实际工程中可用 Polars 的 explode 加速
            price_level = min_price + (i + 0.5) * bin_size
            
            # 粗略估算：用当日成交量除以价格区间来分配
            total_vol = 0.0
            for row in df.iter_rows(named=True):
                if row["low"] <= price_level <= row["high"]:
                    total_vol += row["vol"] / max(1, int((row["high"] - row["low"]) / bin_size) + 1)
            
            result.append({
                "bin_idx": i,
                "price": price_level,
                "vol": total_vol,
                "buy": total_vol / 2,
                "sell": total_vol / 2
            })
            
        result_df = pl.DataFrame(result)
        poc_row = result_df.sort("vol", descending=True).head(1)
        poc_price = poc_row["price"][0] if poc_row.height > 0 else None
        
        return {
            "min_price": min_price,
            "max_price": max_price,
            "poc": poc_price,
            "profile": result
        }
    except Exception as e:
        return {"error": str(e), "profile": []}