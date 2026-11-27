# ==============================================================================
# 文件名: query_ticks_duckdb.py
# 功能说明:
#   使用 DuckDB 查询指定股票、指定日期的本地逐笔数据，并打印出来。
#
# 用法:
#   python -m scripts.query_ticks_duckdb <股票代码> <日期 YYYY-MM-DD> [显示条数，默认 20]
# 示例:
#   python -m scripts.query_ticks_duckdb sz000001 2026-11-06 30
# ==============================================================================

import sys
import duckdb
from config import DATA_ROOT

def query_ticks(symbol: str, trade_date: str, limit: int = 20):
    print(f"[INFO] 正在从 DuckDB 查询 {symbol} 在 {trade_date} 的逐笔数据...")
    
    # 1. 拼接 Parquet 的路径模式
    # 数据结构: DATA_ROOT/ticks/trade_date=2026-11-06/symbol=sz000001/*.parquet
    parquet_path = str(DATA_ROOT / "ticks" / f"trade_date={trade_date}" / f"symbol={symbol}" / "*.parquet")
    
    # 2. 建立 DuckDB 连接
    con = duckdb.connect()
    
    # 3. 构造 SQL 查询
    # DuckDB 可以直接识别 Parquet 文件中的列名
    query = f"""
        SELECT 
            time, 
            price, 
            vol, 
            bs_flag, 
            trade_count
        FROM read_parquet('{parquet_path}')
        ORDER BY time ASC
        LIMIT {limit}
    """
    
    try:
        # 执行查询并转为 Polars DataFrame (或 Pandas)
        import polars as pl
        
        pd_df = con.execute(query).df()
        result_df = pl.from_pandas(pd_df)
        
        if result_df.height == 0:
            print("[WARN] 没有查到任何数据，请确认本地是否有该股票当天的逐笔文件。")
            return
            
        print(f"\n[OK] 查询成功，显示前 {result_df.height} 条数据：")
        
        pl.Config.set_tbl_cols(-1)          
        pl.Config.set_tbl_width_chars(150)  
        print(result_df)
        
        print("\n--- 数据统计 ---")
        stats = result_df.select([
            pl.col("vol").sum().alias("总成交量"),
            (pl.col("bs_flag") == 0).sum().alias("主动买笔数"),
            (pl.col("bs_flag") == 1).sum().alias("主动卖笔数"),
        ])
        print(stats)

    except duckdb.IOException as e:
        print(f"[ERROR] 找不到文件或读取失败: {e}")
    except Exception as e:
        print(f"[ERROR] 查询异常: {e}")
    finally:
        con.close()

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("用法: python -m scripts.query_ticks_duckdb <股票代码> <日期 YYYY-MM-DD> [显示条数]")
        print("示例: python -m scripts.query_ticks_duckdb sz000001 2026-11-06 20")
        sys.exit(1)
        
    symbol_input = sys.argv[1]
    date_input = sys.argv[2]
    limit_input = int(sys.argv[3]) if len(sys.argv) > 3 else 20
    
    # 智能补全代码前缀
    if not (symbol_input.startswith("sh") or symbol_input.startswith("sz") or symbol_input.startswith("bj")):
        if symbol_input.startswith("6"):
            symbol_input = f"sh{symbol_input}"
        elif symbol_input.startswith(("0", "3")):
            symbol_input = f"sz{symbol_input}"
        else:
            symbol_input = f"bj{symbol_input}"

    query_ticks(symbol_input, date_input, limit_input)