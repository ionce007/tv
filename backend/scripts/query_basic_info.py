# query_basic_info.py
"""
查询指定股票的基础信息与股本变化。

数据源：
  - E:\\StockData\\basic_info.parquet
  - E:\\StockData\\capital_changes.parquet

用法：
  python query_basic_info.py 600000
  python query_basic_info.py 600000,000001
  python query_basic_info.py 600000 --symbol-col tdx_symbol
"""

import sys
from pathlib import Path

import polars as pl

BASIC_INFO_FILE = Path(r"E:\StockData\basic_info.parquet")
CAPITAL_CHANGES_FILE = Path(r"E:\StockData\capital_changes.parquet")


def normalize_symbol(symbol: str) -> str:
    """补全 sh/sz/bj 前缀（与项目其他脚本保持一致）。"""
    s = symbol.strip()
    if s.startswith(("sh", "sz", "bj")):
        return s
    if s.startswith("6"):
        return f"sh{s}"
    if s.startswith(("0", "3")):
        return f"sz{s}"
    return f"bj{s}"


def query_basic_info(symbols: list[str], symbol_col: str | None = None) -> pl.DataFrame:
    """查询基础信息。symbol_col 为空时自动探测代码列。"""
    if not BASIC_INFO_FILE.exists():
        raise FileNotFoundError(f"找不到基础信息文件: {BASIC_INFO_FILE}")

    df = pl.read_parquet(BASIC_INFO_FILE)

    # 自动探测代码列
    if symbol_col is None:
        candidates = ["tdx_symbol", "symbol", "code", "ts_code"]
        symbol_col = next((c for c in candidates if c in df.columns), None)
        if symbol_col is None:
            raise ValueError(f"无法在 basic_info 中识别代码列，现有列: {df.columns}")

    return df.filter(pl.col(symbol_col).is_in(symbols))


def query_capital_changes(symbols: list[str], symbol_col: str | None = None) -> pl.DataFrame:
    """查询股本变化。symbol_col 为空时自动探测代码列。"""
    if not CAPITAL_CHANGES_FILE.exists():
        raise FileNotFoundError(f"找不到股本变化文件: {CAPITAL_CHANGES_FILE}")

    df = pl.read_parquet(CAPITAL_CHANGES_FILE)

    if symbol_col is None:
        candidates = ["tdx_symbol", "symbol", "code", "ts_code"]
        symbol_col = next((c for c in candidates if c in df.columns), None)
        if symbol_col is None:
            raise ValueError(f"无法在 capital_changes 中识别代码列，现有列: {df.columns}")

    return df.filter(pl.col(symbol_col).is_in(symbols))


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    raw = sys.argv[1]
    symbols = [normalize_symbol(s) for s in raw.split(",") if s.strip()]

    # 可选：--symbol-col 指定代码列名（默认自动探测）
    symbol_col = None
    if "--symbol-col" in sys.argv:
        idx = sys.argv.index("--symbol-col")
        if idx + 1 < len(sys.argv):
            symbol_col = sys.argv[idx + 1]

    print(f"查询股票: {', '.join(symbols)}")

    # 基础信息
    basic_df = query_basic_info(symbols, symbol_col)
    print("\n" + "=" * 60)
    print(f"[基础信息] 命中 {basic_df.height} 条，列: {basic_df.columns}")
    print("=" * 60)
    if basic_df.height > 0:
        with pl.Config(tbl_cols=-1, tbl_rows=20, fmt_str_lengths=60):
            print(basic_df)
    else:
        print("未找到匹配的基础信息。")

    # 股本变化
    cap_df = query_capital_changes(symbols, symbol_col)
    print("\n" + "=" * 60)
    print(f"[股本变化] 命中 {cap_df.height} 条，列: {cap_df.columns}")
    print("=" * 60)
    if cap_df.height > 0:
        with pl.Config(tbl_cols=-1, tbl_rows=50, fmt_str_lengths=60):
            print(cap_df)
    else:
        print("未找到匹配的股本变化。")


if __name__ == "__main__":
    main()