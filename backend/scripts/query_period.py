# ==============================================================================
# 文件名: query_daily.py
# 功能说明:
#   使用 DuckDB 擢询指定股票、指定周期的历史 K 线数据。
#   支持周期: day(日线) / 1m / 5m / 15m / 30m / 60m / week / month
#   输出: 字段结构、数据概览、最新 N 条、最早 N 条。
#
# 目录约定: DATA_ROOT/kline/period=<period>/symbol=<symbol>/data.parquet
#
# 用法:
#   python -m scripts.query_daily sh600000                 # 默认 day
#   python -m scripts.query_daily sh600000 day
#   python -m scripts.query_daily 600000 1m
#   python -m scripts.query_daily 000001 5m --limit 20
#   python -m scripts.query_daily 000001 1m --start 2024-01-01 --end 2024-03-31
#   python -m scripts.query_daily --list-periods           # 查看本地已有哪些周期
# ==============================================================================

from __future__ import annotations

import argparse
import sys
from datetime import datetime
from pathlib import Path

import duckdb
import polars as pl

from config import DATA_ROOT

# --------------------------------------------------------------------------- #
# 1. 周期归一化: 各种写法 -> 目录名 period=xxx
# --------------------------------------------------------------------------- #
PERIOD_ALIASES = {
    # 日线
    "day": "day", "d": "day", "1d": "day", "daily": "day", "日线": "day", "日": "day",
    # 1 分钟
    "1m": "1m", "1": "1m", "1min": "1m", "1minute": "1m", "min1": "1m",
    "1分钟": "1m", "一分钟": "1m",
    # 5 分钟
    "5m": "5m", "5": "5m", "5min": "5m", "5minute": "5m", "5分钟": "5m", "五分钟": "5m",
    # 15 分钟
    "15m": "15m", "15": "15m", "15min": "15m", "15分钟": "15m",
    # 30 分钟
    "30m": "30m", "30": "30m", "30min": "30m", "30分钟": "30m",
    # 60 分钟
    "60m": "60m", "60": "60m", "60min": "60m", "60分钟": "60m",
    "1h": "60m", "h": "60m", "hour": "60m", "小时": "60m", "一小时": "60m",
    # 周线 / 月线
    "week": "week", "w": "week", "1w": "week", "周线": "week", "周": "week",
    "month": "month", "mo": "month", "1mo": "month", "月线": "month", "月": "month",
}

PERIOD_LABELS = {
    "day": "日线", "1m": "1分钟线", "5m": "5分钟线", "15m": "15分钟线",
    "30m": "30分钟线", "60m": "60分钟线", "week": "周线", "month": "月线",
}


def normalize_period(raw: str) -> str | None:
    """把 '1min' / '1分钟' / '5M' 等写法统一成目录名；无法识别返回 None。"""
    key = raw.strip().lower().replace(" ", "").replace("_", "")
    if key in PERIOD_ALIASES:
        return PERIOD_ALIASES[key]
    # 兜底: 形如 3m / 10m / 120m
    if key.endswith("m") and key[:-1].isdigit():
        return key
    return None


def discover_periods() -> list[str]:
    """扫描 DATA_ROOT/kline 下已存在的 period=xxx 目录。"""
    root = DATA_ROOT / "kline"
    if not root.exists():
        return []
    return sorted(p.name.split("=", 1)[1] for p in root.glob("period=*") if p.is_dir())


def normalize_symbol(raw: str) -> str:
    """智能补全代码前缀: sh / sz / bj。"""
    s = raw.strip().lower()
    if s.startswith(("sh", "sz", "bj")):
        return s
    if s.startswith(("6", "9")):
        return f"sh{s}"
    if s.startswith(("0", "2", "3")):
        return f"sz{s}"
    return f"bj{s}"          # 4 / 8 开头等北交所代码


# --------------------------------------------------------------------------- #
# 2. 时间列自动识别（日线是 trade_date，分钟线可能是 trade_time / datetime）
# --------------------------------------------------------------------------- #
def pick_time_column(columns: list[str], period: str) -> str:
    if period in ("day", "week", "month"):
        order = ("trade_date", "date", "datetime", "trade_time", "timestamp")
    else:
        order = ("trade_time", "datetime", "timestamp", "trade_date", "date", "time")
    for name in order:
        if name in columns:
            return name
    return columns[0]        # 兜底: 用第一列


def check_date(value: str | None, name: str) -> str | None:
    if value is None:
        return None
    try:
        datetime.strptime(value, "%Y-%m-%d")
    except ValueError:
        sys.exit(f"[ERROR] {name} 格式应为 YYYY-MM-DD，当前为: {value}")
    return value


# --------------------------------------------------------------------------- #
# 3. 主查询逻辑
# --------------------------------------------------------------------------- #
def query_kline(
    symbol: str,
    period: str = "day",
    start: str | None = None,
    end: str | None = None,
    limit: int = 10,
) -> None:
    per = normalize_period(period)
    if per is None:
        print(f"[ERROR] 无法识别的周期: {period}")
        print(f"[INFO]  本地已有周期: {discover_periods() or '（无）'}")
        return

    sym = normalize_symbol(symbol)
    file_path = DATA_ROOT / "kline" / f"period={per}" / f"symbol={sym}" / "data.parquet"

    label = PERIOD_LABELS.get(per, per)
    print(f"[INFO] 查询股票: {sym}")
    print(f"[INFO] 查询周期: {per}（{label}）")
    print(f"[INFO] 数据路径: {file_path}")

    if not file_path.exists():
        print(f"[ERROR] 找不到 {label} 数据文件: {file_path}")
        print(f"[INFO]  本地已有周期: {discover_periods() or '（无）'}")
        return

    start = check_date(start, "--start")
    end = check_date(end, "--end")
    limit = max(1, int(limit))

    # 路径转义，避免 Windows 反斜杠 / 单引号破坏 SQL
    src = str(file_path).replace("\\", "/").replace("'", "''")
    src = f"read_parquet('{src}')"

    pl.Config.set_tbl_cols(-1)
    pl.Config.set_tbl_rows(-1)
    pl.Config.set_tbl_width_chars(200)

    con = duckdb.connect()
    try:
        # --- 字段结构 ---
        schema = con.execute(f"DESCRIBE SELECT * FROM {src}").fetchall()
        columns = [row[0] for row in schema]
        print("\n" + "=" * 60)
        print("📌 字段结构 (Schema)")
        print("=" * 60)
        print(pl.DataFrame({
            "column_name": [row[0] for row in schema],
            "column_type": [row[1] for row in schema],
        }))

        tcol = pick_time_column(columns, per)
        print(f"[INFO] 时间列: {tcol}")

        # --- 日期过滤条件（统一转 DATE 比较，兼容 DATE / TIMESTAMP / VARCHAR）---
        conds = []
        if start:
            conds.append(f"CAST({tcol} AS DATE) >= DATE '{start}'")
        if end:
            conds.append(f"CAST({tcol} AS DATE) <= DATE '{end}'")
        where_sql = f" WHERE {' AND '.join(conds)}" if conds else ""
        if conds:
            print(f"[INFO] 过滤区间: {start or '不限'} ~ {end or '不限'}")

        # --- 数据概览 ---
        total_rows, earliest, latest, n_days = con.execute(f"""
            SELECT COUNT(*),
                   MIN({tcol}),
                   MAX({tcol}),
                   COUNT(DISTINCT CAST({tcol} AS DATE))
            FROM {src}{where_sql}
        """).fetchone()

        print("\n" + "=" * 60)
        print("📌 数据概览")
        print("=" * 60)
        print(f"总记录数   : {total_rows:,} 条")
        print(f"覆盖交易日 : {n_days:,} 天")
        if total_rows and n_days:
            print(f"日均记录数 : {total_rows / n_days:.1f} 条/天")
        print(f"最早时间   : {earliest}")
        print(f"最新时间   : {latest}")

        # --- 最新 N 条 ---
        latest_df = con.execute(
            f"SELECT * FROM {src}{where_sql} ORDER BY {tcol} DESC LIMIT {limit}"
        ).df()
        print("\n" + "=" * 60)
        print(f"📌 最新 {len(latest_df)} 条{label}数据")
        print("=" * 60)
        print(pl.from_pandas(latest_df))

        # --- 最早 N 条 ---
        earliest_df = con.execute(
            f"SELECT * FROM {src}{where_sql} ORDER BY {tcol} ASC LIMIT {limit}"
        ).df()
        print("\n" + "=" * 60)
        print(f"📌 最早 {len(earliest_df)} 条{label}数据")
        print("=" * 60)
        print(pl.from_pandas(earliest_df))

    except duckdb.IOException as e:
        print(f"[ERROR] 读取文件失败: {e}")
    except Exception as e:
        print(f"[ERROR] 查询异常: {e}")
    finally:
        con.close()


# --------------------------------------------------------------------------- #
# 4. 命令行入口
# --------------------------------------------------------------------------- #
def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="按周期查询本地 Parquet K 线数据",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例:\n"
            "  python -m scripts.query_daily sh600000\n"
            "  python -m scripts.query_daily 600000 1m\n"
            "  python -m scripts.query_daily 000001 5m --start 2024-01-01 --end 2024-06-30\n"
        ),
    )
    p.add_argument("symbol", nargs="?", help="股票代码，如 sh600000 / 600000")
    p.add_argument("period", nargs="?", default="day",
                   help="周期: day/1m/5m/15m/30m/60m，默认 day")
    p.add_argument("--start", help="开始日期 YYYY-MM-DD（可选）")
    p.add_argument("--end", help="结束日期 YYYY-MM-DD（可选）")
    p.add_argument("--limit", type=int, default=10, help="首尾各展示条数，默认 10")
    p.add_argument("--list-periods", action="store_true", help="列出本地已有周期目录")
    return p


def main(argv: list[str] | None = None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.list_periods:
        periods = discover_periods()
        print("本地已有周期:")
        for per in periods:
            print(f"  - {per:<8} {PERIOD_LABELS.get(per, '')}")
        if not periods:
            print("  （未找到任何 period=* 目录）")
        return

    if not args.symbol:
        parser.error("缺少股票代码，例如: python -m scripts.query_daily sh600000 1m")

    query_kline(
        symbol=args.symbol,
        period=args.period,
        start=args.start,
        end=args.end,
        limit=args.limit,
    )


if __name__ == "__main__":
    main()
