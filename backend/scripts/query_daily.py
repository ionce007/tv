# ==============================================================================
# 文件名: query_daily.py
# 功能说明:
#   使用 DuckDB 查询指定股票的全历史日线数据。
#   输出字段结构、最新 10 条数据、最早 10 条数据以及总行数。
#
# 用法:
#   python -m scripts.query_daily sh600000
#   python -m scripts.query_daily 600000
# ==============================================================================

import sys
import duckdb
import polars as pl
from pathlib import Path
from config import DATA_ROOT


def query_daily(symbol: str, period: str):
    # 1. 智能补全代码前缀
    s = symbol.strip().lower()
    if not (s.startswith("sh") or s.startswith("sz") or s.startswith("bj")):
        if s.startswith("6"):
            s = f"sh{s}"
        elif s.startswith(("0", "3")):
            s = f"sz{s}"
        else:
            s = f"bj{s}"

    per = period.strip().lower()
    # 2. 构造 Parquet 文件路径
    # 目录结构约定：DATA_ROOT/kline/period=day/symbol=sh600000/data.parquet
    file_path = DATA_ROOT / "kline" / "period={per}" / f"symbol={s}" / "data.parquet"
    
    print(f"[INFO] 查询股票: {s}")
    print(f"[INFO] 数据路径: {file_path}")

    if not file_path.exists():
        print(f"[ERROR] 找不到日线数据文件: {file_path}")
        return

    path_str = str(file_path).replace("\\", "/")
    con = duckdb.connect()
    
    pl.Config.set_tbl_cols(-1)
    pl.Config.set_tbl_width_chars(200)

    try:
        # 3. 获取字段结构
        schema_df = con.execute(f"DESCRIBE SELECT * FROM read_parquet('{path_str}')").df()
        print("\n" + "=" * 60)
        print("📌 字段结构 (Schema)")
        print("=" * 60)
        print(pl.from_pandas(schema_df))

        # 4. 总行数 & 时间范围
        stats = con.execute(f"""
            SELECT 
                COUNT(*) AS total_rows,
                MIN(trade_date) AS earliest_date,
                MAX(trade_date) AS latest_date
            FROM read_parquet('{path_str}')
        """).df()
        row = stats.iloc[0]
        print("\n" + "=" * 60)
        print("📌 数据概览")
        print("=" * 60)
        print(f"总交易天数 : {row['total_rows']:,} 天")
        print(f"最早日期   : {row['earliest_date']}")
        print(f"最新日期   : {row['latest_date']}")

        # 5. 最新 10 条数据
        latest_df = con.execute(f"""
            SELECT * FROM read_parquet('{path_str}')
            ORDER BY trade_date DESC
            LIMIT 10
        """).df()
        print("\n" + "=" * 60)
        print("📌 最新 10 条日线数据")
        print("=" * 60)
        print(pl.from_pandas(latest_df))

        # 6. 最早 10 条数据
        earliest_df = con.execute(f"""
            SELECT * FROM read_parquet('{path_str}')
            ORDER BY trade_date ASC
            LIMIT 10
        """).df()
        print("\n" + "=" * 60)
        print("📌 最早 10 条日线数据")
        print("=" * 60)
        print(pl.from_pandas(earliest_df))

    except duckdb.IOException as e:
        print(f"[ERROR] 读取文件失败: {e}")
    except Exception as e:
        print(f"[ERROR] 查询异常: {e}")
    finally:
        con.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python -m scripts.query_daily <股票代码> <period>")
        print("示例: python -m scripts.query_daily sh600000 day")
        sys.exit(1)
    print("sys.argv[2] = {sys.argv[2]}")
    query_daily(symbol = sys.argv[1], period = sys.argv[2])