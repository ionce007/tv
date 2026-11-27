# backend/scripts/test_tick_vpvr.py
import polars as pl
import time
from config import DATA_ROOT

def calculate_tick_vpvr(symbol: str, bins: int = 100):
    print(f"正在扫描 {symbol} 的本地逐笔数据...")
    
    # 1. 找到该股票所有的逐笔文件
    tick_pattern = str(DATA_ROOT / "ticks" / "trade_date=*" / f"symbol={symbol}" / "*.parquet")
    
    start_time = time.time()
    
    # 2. 使用 LazyFrame 进行延迟加载（这不会把几十 GB 的数据一次性读进内存）
    lf = pl.scan_parquet(tick_pattern)
    
    # 3. 快速计算最高和最低价（用于切片）
    stats = lf.select([
        pl.col("price").min().alias("min_p"),
        pl.col("price").max().alias("max_p"),
        pl.len().alias("total_ticks")
    ]).collect()
    
    if stats.height == 0 or stats["total_ticks"][0] == 0:
        print("[ERROR] 未找到该股票的逐笔数据。")
        return

    min_price = stats["min_p"][0]
    max_price = stats["max_p"][0]
    total_ticks = stats["total_ticks"][0]
    
    print(f"总逐笔条数: {total_ticks:,} 条")
    print(f"历史最低价: {min_price:.2f}")
    print(f"历史最高价: {max_price:.2f}")
    
    if max_price == min_price:
        print("[WARN] 价格没有波动，无法划分档位。")
        return

    # 4. 划分档位并聚合
    bin_size = (max_price - min_price) / bins
    
    # 核心聚合逻辑
    vpvr_df = (
        lf.with_columns([
            # 计算每一笔成交落在哪个价格档位 (0 到 bins-1)
            ((pl.col("price") - min_price) / bin_size).floor().cast(pl.Int32).alias("price_bin")
        ])
        .group_by("price_bin")
        .agg([
            # 累加该档位的成交量 (这里 vol 是手或者股)
            pl.col("vol").sum().alias("total_vol"),
            # 顺便统计一下买和卖的真实差额
            pl.when(pl.col("bs_flag") == 0).then(pl.col("vol")).otherwise(0).sum().alias("buy_vol"),
            pl.when(pl.col("bs_flag") == 1).then(pl.col("vol")).otherwise(0).sum().alias("sell_vol"),
        ])
        .with_columns([
            # 把索引还原成真实价格
            (min_price + (pl.col("price_bin") + 0.5) * bin_size).alias("price_level")
        ])
        .sort("price_bin")
        .collect() # 此时才真正执行计算
    )
    
    end_time = time.time()
    print(f"\n[OK] 聚合完成！耗时: {end_time - start_time:.3f} 秒")
    
    # 5. 找出 POC (成交量最大的点)
    poc_row = vpvr_df.sort("total_vol", descending=True).head(1)
    poc_price = poc_row["price_level"][0]
    poc_vol = poc_row["total_vol"][0]
    
    print(f"👉 POC (最大成交量点): 价格 {poc_price:.2f}，成交量: {poc_vol:,.0f}")
    
    # 6. 打印分布前十的档位
    print("\n=== 成交量最大的前 10 个价格档位 ===")
    top10 = vpvr_df.sort("total_vol", descending=True).head(10)
    for row in top10.iter_rows(named=True):
        print(f"价格: {row['price_level']:.2f} | 总量: {row['total_vol']:>10,.0f} | 买: {row['buy_vol']:>8,.0f} | 卖: {row['sell_vol']:>8,.0f}")

if __name__ == "__main__":
    # 测试科创板股票
    calculate_tick_vpvr("sh688535", bins=100)