# backend/src/api/controllers/kline_controller.py
import polars as pl
from datetime import date
from config import DATA_ROOT
# 引入改名后的 load_kline
from src.analysis.price_adjust import load_kline
from src.analysis.indicators import calc_all_indicators, add_anchored_vwap, add_ttm_squeeze

# 直接在文件中定义路径变量
BASIC_INFO_FILE = DATA_ROOT / "basic_info.parquet"
CVD_DIR = DATA_ROOT / "daily_cvd"
CAPITAL_CHANGES_FILE = DATA_ROOT / "capital_changes.parquet"

def get_kline_data(symbol: str, limit: int, before_date: str | None = None, adjust_type: str = "qfq"):
    try:
        # 1. 根据复权类型加载数据
        df = load_kline(symbol, adjust_type=adjust_type)
        if df.is_empty():
            return None

        # 2. 计算基础指标
        df = calc_all_indicators(df)
        df = add_ttm_squeeze(df)

        # 3. 计算 AVWAP
        df = add_anchored_vwap(df) 

        # ================= 核心修复：换手率计算 =================
        # 换手率绝不能用复权后的数据去算，必须用不复权的成交量和股本
        from src.analysis.price_adjust import load_kline as load_raw_kline
        df_raw = load_raw_kline(symbol, adjust_type="none").select(["trade_date", "vol"])
        
        # 把原始 vol 列合并进来（覆盖掉复权算出来的 vol，防止后复权把成交量也放大了）
        df = df.drop("vol").join(df_raw, on="trade_date", how="left")

        tdx_symbol_val = symbol
        current_float_shares = 0.0
        
        if BASIC_INFO_FILE.exists():
            basic_df = pl.read_parquet(BASIC_INFO_FILE).filter(pl.col("tdx_symbol") == tdx_symbol_val)
            if not basic_df.is_empty():
                current_float_shares = basic_df["float_shares"][0] or 0.0
        
        shares_df = pl.DataFrame()
        if CAPITAL_CHANGES_FILE.exists():
            shares_df = pl.read_parquet(CAPITAL_CHANGES_FILE).filter(pl.col("tdx_symbol") == tdx_symbol_val)
        
        if not shares_df.is_empty():
            df = df.with_columns(pl.col("trade_date").cast(pl.Utf8)).sort("trade_date")
            shares_df = shares_df.with_columns(pl.col("change_date").cast(pl.Utf8)).sort("change_date")
            
            df = df.join_asof(
                shares_df.select(["change_date", "prev_float_shares", "new_float_shares"]),
                left_on="trade_date",
                right_on="change_date",
                strategy="backward"
            )
            
            first_event_prev = shares_df["prev_float_shares"][0] if len(shares_df) > 0 and shares_df["prev_float_shares"][0] > 0 else current_float_shares
            fallback_shares = first_event_prev if first_event_prev > 0 else current_float_shares
            
            df = df.with_columns(
                pl.coalesce([pl.col("new_float_shares"), pl.lit(fallback_shares)]).alias("current_float_shares")
            )
            
            df = df.with_columns(
                pl.when(pl.col("current_float_shares") <= 0)
                .then(fallback_shares)
                .otherwise(pl.col("current_float_shares"))
                .alias("current_float_shares")
            )
        else:
            df = df.with_columns(pl.lit(current_float_shares).alias("current_float_shares"))

        # 【修复】：vol 单位是手（100股），流通股本是股，需要乘 100 再算比例，最后乘 100 转百分比
        df = df.with_columns([
            pl.when(pl.col("current_float_shares") > 0)
            .then((pl.col("vol") * 100 / pl.col("current_float_shares")) * 100)
            .otherwise(0.0)
            .alias("turnover_rate")
        ])

        drop_cols = ["change_date", "prev_float_shares", "new_float_shares", "current_float_shares"]
        df = df.drop([c for c in drop_cols if c in df.columns])

        # ================= 换手率计算结束 =================

        # 4. 合并 CVD 等 (保持原有逻辑)
        cvd_file = CVD_DIR / f"symbol={symbol}" / "data.parquet"
        if cvd_file.exists():
            cvd_df = pl.read_parquet(cvd_file).select(["trade_date", "cvd", "delta"])
            df = df.join(cvd_df, on="trade_date", how="left")
        else:
            df = df.with_columns([
                pl.lit(None).cast(pl.Float64).alias("cvd"),
                pl.lit(None).cast(pl.Float64).alias("delta")
            ])

        # 5. 过滤和返回
        if before_date:
            df_slice = df.filter(pl.col("trade_date") < before_date)
        else:
            df_slice = df
            
        if df_slice.height == 0:
            return []
            
        df_result = df_slice.tail(limit)
        
        float_cols = [c for c, t in zip(df_result.columns, df_result.dtypes) if t == pl.Float64]
        df_result = df_result.with_columns([
            pl.col(c).fill_nan(None) for c in float_cols
        ])
        
        return df_result.to_dicts()
    except Exception as e:
        import traceback
        traceback.print_exc()
        return []


# ================= VPVR 数据接口 =================
def get_vpvr_data(symbol: str, start_date: str, end_date: str, bins: int = 100, adjust_type: str = "qfq"):
    """
    获取指定日期区间的 VPVR。
    【核心原则】：VPVR 是筹码真实分布，永远不使用复权价计算！
    参数 adjust_type 仅作接口对齐，内部强制计算真实成交价。
    """
    
    # 1. 尝试读取本地逐笔数据 (逐笔数据一定是真实价格)
    tick_pattern = str(DATA_ROOT / "ticks" / "trade_date=*" / f"symbol={symbol}" / "*.parquet")
    try:
        lf = pl.scan_parquet(tick_pattern).filter(
            (pl.col("trade_date") >= start_date) & (pl.col("trade_date") <= end_date)
        )
        
        stats = lf.select([
            pl.col("price").min().alias("min_p"),
            pl.col("price").max().alias("max_p"),
            pl.len().alias("count")
        ]).collect()
        
        # 如果有 Tick 数据，直接算
        if stats.height > 0 and stats["count"][0] > 0:
            min_price = stats["min_p"][0]
            max_price = stats["max_p"][0]
            
            if max_price == min_price:
                return {"min_price": min_price, "max_price": max_price, "profile": []}

            bin_size = (max_price - min_price) / bins
            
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
            
            poc_row = result.sort("vol", descending=True).head(1)
            poc_price = poc_row["price"][0] if poc_row.height > 0 else None
            
            return {"min_price": min_price, "max_price": max_price, "poc": poc_price, "profile": result.to_dicts()}
            
    except Exception as e:
        print(f"VPVR Tick计算失败，转日线估算: {e}")

    # 2. 如果没有 Tick 数据，降级使用【不复权】日线估算
    return get_vpvr_fallback(symbol, start_date, end_date, bins, adjust_type="none")

def get_vpvr_fallback(symbol, start_date, end_date, bins, adjust_type="none"):
    """降级方案：强制用不复权日线估算真实筹码"""
    try:
        # 【核心】无论前端传什么，这里强制加载 "none" (不复权) 的日线
        df = load_kline(symbol, adjust_type="none") 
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
        
        result = []
        for i in range(bins):
            price_level = min_price + (i + 0.5) * bin_size
            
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