# ==============================================================================
# 文件名: query_ticks.py
# 功能说明:
#   使用 DuckDB 查询指定股票的本地逐笔数据。
#   - 不指定日期：只扫描该股票所有 trade_date 分区，做全局汇总。
#   - 指定日期：只查询该股票该日期的逐笔数据。
#   “最早/最新”按交易日期 trade_date 判定，排序键为 (trade_date, time)。
#
# 用法:
#   python -m scripts.query_ticks sh600000
#   python -m scripts.query_ticks sh600000 2026-12-04
# ==============================================================================

import sys
import duckdb
import polars as pl
from config import DATA_ROOT


def normalize_symbol(symbol: str) -> str:
    s = symbol.strip().lower()
    if s.startswith(("sh", "sz", "bj")):
        return s
    if s.startswith("6"):
        return f"sh{s}"
    if s.startswith(("0", "3")):
        return f"sz{s}"
    return f"bj{s}"


def query_ticks(symbol: str, trade_date: str | None = None):
    s = normalize_symbol(symbol)
    ticks_root = DATA_ROOT / "ticks"

    if trade_date:
        tick_dir = ticks_root / f"trade_date={trade_date}" / f"symbol={s}"
        pattern = str(tick_dir / "*.parquet").replace("\\", "/")
        scope_desc = f"{trade_date}"
        if not tick_dir.exists():
            print(f"[ERROR] 目录不存在: {tick_dir}")
            if ticks_root.exists():
                dates = sorted([d.name.replace("trade_date=", "") for d in ticks_root.iterdir() if d.is_dir()])
                if dates:
                    print(f"[HINT] 本地已有逐笔日期: {dates[:5]} ... {dates[-3:] if len(dates) > 5 else ''}")
            return
    else:
        pattern = str(ticks_root / "trade_date=*" / f"symbol={s}" / "*.parquet").replace("\\", "/")
        scope_desc = "全部本地日期（仅限该股票）"
        if not any(ticks_root.glob(f"trade_date=*/symbol={s}/*.parquet")):
            print(f"[ERROR] 未找到 {s} 的任何本地逐笔数据。")
            return

    print(f"[INFO] 查询股票: {s}")
    print(f"[INFO] 查询范围: {scope_desc}")
    print(f"[INFO] 数据路径: {pattern}")

    con = duckdb.connect()
    pl.Config.set_tbl_cols(-1)
    pl.Config.set_tbl_width_chars(220)

    try:
        # 1. 字段结构
        schema_df = con.execute(f"DESCRIBE SELECT * FROM read_parquet('{pattern}')").df()
        print("\n" + "=" * 60)
        print("📌 字段结构 (Schema)")
        print("=" * 60)
        print(pl.from_pandas(schema_df))

        cols = [r[0] for r in con.execute(f"DESCRIBE SELECT * FROM read_parquet('{pattern}')").fetchall()]
        has_time = "time" in cols
        has_date = "trade_date" in cols
        where_symbol = f"WHERE symbol = '{s}'" if "symbol" in cols else ""

        # 2. 概览：最早/最新按 trade_date 判定
        if trade_date is None and has_date:
            stats = con.execute(f"""
                SELECT COUNT(*) AS total_rows,
                       COUNT(DISTINCT trade_date) AS total_days,
                       MIN(trade_date) AS earliest_date,
                       MAX(trade_date) AS latest_date
                FROM read_parquet('{pattern}')
                {where_symbol}
            """).df()
            row = stats.iloc[0]
            print("\n" + "=" * 60)
            print("📌 数据概览")
            print("=" * 60)
            print(f"股票代码 : {s}")
            print(f"总记录数 : {row['total_rows']:,}")
            print(f"覆盖天数 : {row['total_days']:,}")
            print(f"最早交易日 : {str(row['earliest_date'])[:10]}")
            print(f"最新交易日 : {str(row['latest_date'])[:10]}")
            order_col = "trade_date ASC, time ASC" if has_time else "trade_date ASC"
            order_desc = "trade_date DESC, time DESC" if has_time else "trade_date DESC"
        else:
            # 指定日期时，只有当天，时间范围仍看 time
            if has_time:
                stats = con.execute(f"""
                    SELECT COUNT(*) AS total_rows,
                           MIN(time) AS earliest,
                           MAX(time) AS latest
                    FROM read_parquet('{pattern}')
                    {where_symbol}
                """).df()
                row = stats.iloc[0]
                print("\n" + "=" * 60)
                print("📌 数据概览")
                print("=" * 60)
                print(f"股票代码 : {s}")
                print(f"交易日期 : {trade_date}")
                print(f"总记录数 : {row['total_rows']:,}")
                print(f"最早时间 : {row['earliest']}")
                print(f"最新时间 : {row['latest']}")
            order_col = "time ASC" if has_time else cols[0]
            order_desc = "time DESC" if has_time else cols[0]

        # 3. 最早 10 条：按交易日 + 时间升序
        earliest_df = con.execute(f"""
            SELECT * FROM read_parquet('{pattern}')
            {where_symbol}
            ORDER BY {order_col}
            LIMIT 10
        """).df()
        print("\n" + "=" * 60)
        print(f"📌 {s} 最早 10 条逐笔（最早交易日 {trade_date or str(row['earliest_date'])[:10]}）")
        print("=" * 60)
        print(pl.from_pandas(earliest_df))

        # 4. 最新 10 条：按交易日 + 时间降序
        latest_df = con.execute(f"""
            SELECT * FROM read_parquet('{pattern}')
            {where_symbol}
            ORDER BY {order_desc}
            LIMIT 10
        """).df()
        print("\n" + "=" * 60)
        print(f"📌 {s} 最新 10 条逐笔（最新交易日 {trade_date or str(row['latest_date'])[:10]}）")
        print("=" * 60)
        print(pl.from_pandas(latest_df))

    except duckdb.IOException as e:
        print(f"[ERROR] 读取 Parquet 失败: {e}")
    except Exception as e:
        print(f"[ERROR] 查询异常: {e}")
    finally:
        con.close()


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法:")
        print("  python -m scripts.query_ticks <股票代码>              # 查该股票全部本地逐笔")
        print("  python -m scripts.query_ticks <股票代码> <YYYY-MM-DD> # 查该股票指定日期")
        sys.exit(1)

    symbol_arg = sys.argv[1]
    date_arg = sys.argv[2] if len(sys.argv) > 2 else None
    query_ticks(symbol_arg, date_arg)