# ==============================================================================
# 文件名: inspect_duckdb_dir.py
# 功能说明:
#   使用 DuckDB 扫描指定目录下的所有 Parquet 文件，输出所有字段名、类型以及前 5 条数据。
#
# 用法:
#   python -m scripts.inspect_duckdb_dir <目录路径>
# 示例:
#   python -m scripts.inspect_duckdb_dir D:\StockData\kline\period=1m\symbol=sh600000
# ==============================================================================

import sys
import duckdb
import polars as pl
from pathlib import Path

def inspect_directory(dir_path: str):
    p = Path(dir_path)
    if not p.exists():
        print(f"[ERROR] 目录不存在: {dir_path}")
        return

    # 构造 DuckDB 的通配符路径 (兼容 Windows 路径)
    pattern = str(p / "**" / "*.parquet").replace("\\", "/")
    
    print(f"[INFO] 正在扫描目录: {dir_path}")
    print(f"[INFO] 通配符路径: {pattern}\n")

    con = duckdb.connect()
    try:
        # 1. 先获取所有字段信息
        schema_query = f"DESCRIBE SELECT * FROM read_parquet('{pattern}')"
        schema_df = con.execute(schema_query).df()
        
        print("=" * 60)
        print("📌 字段结构 (Schema)")
        print("=" * 60)
        # 转为 Polars 以便漂亮打印
        pl.Config.set_tbl_cols(-1)
        pl.Config.set_tbl_width_chars(150)
        print(pl.from_pandas(schema_df))
        
        # 2. 查询前 5 条数据
        data_query = f"SELECT * FROM read_parquet('{pattern}') LIMIT 5"
        data_df = con.execute(data_query).df()
        
        print("\n" + "=" * 60)
        print("📌 前 5 条数据")
        print("=" * 60)
        if data_df.empty:
            print("[WARN] 该目录下没有数据。")
        else:
            print(pl.from_pandas(data_df))
            
        # 3. 顺便统计总行数
        count_query = f"SELECT COUNT(*) as total_rows FROM read_parquet('{pattern}')"
        total = con.execute(count_query).fetchone()[0]
        print(f"\n[INFO] 该目录下 Parquet 文件总行数: {total:,}")

    except duckdb.IOException as e:
        print(f"[ERROR] 读取失败（目录下可能没有 .parquet 文件）: {e}")
    except Exception as e:
        print(f"[ERROR] 查询异常: {e}")
    finally:
        con.close()

if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python -m scripts.inspect_duckdb_dir <目录路径>")
        print("示例: python -m scripts.inspect_duckdb_dir D:\\StockData\\kline\\period=1m\\symbol=sh600000")
        sys.exit(1)
        
    inspect_directory(sys.argv[1])