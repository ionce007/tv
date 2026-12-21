# list_kline_columns.py
"""
列出 E:\\StockData\\kline\\period=day 下所有日线 Parquet 文件的列名。
"""

from pathlib import Path

import polars as pl

KLINE_DAY_DIR = Path(r"E:\StockData\kline\period=day")


def list_columns(root: Path) -> None:
    if not root.exists():
        print(f"[ERROR] 目录不存在: {root}")
        return

    parquet_files = list(root.rglob("data.parquet"))
    if not parquet_files:
        print(f"[ERROR] 目录下没有找到 parquet 文件: {root}")
        return

    print(f"[INFO] 扫描目录: {root}")
    print(f"[INFO] 找到 {len(parquet_files)} 个 parquet 文件\n")

    # 用第一个文件快速获取列名（顺序完整）
    first_schema = pl.read_parquet_schema(parquet_files[0])
    base_columns = list(first_schema.keys())

    print("=" * 60)
    print(f"[列名] 共 {len(base_columns)} 列（来自首个文件: {parquet_files[0].name}）")
    print("=" * 60)
    for i, (col, dtype) in enumerate(first_schema.items(), 1):
        print(f"  {i:2d}. {col:<20s} {dtype}")

    # 检查所有文件 schema 是否一致
    print("\n" + "=" * 60)
    print("[一致性检查] 比对其余文件的 schema")
    print("=" * 60)
    inconsistent = []
    for f in parquet_files[1:]:
        try:
            schema = pl.read_parquet_schema(f)
            if list(schema.keys()) != base_columns:
                inconsistent.append((f.name, list(schema.keys())))
        except Exception as e:
            print(f"  [WARN] 读取 {f.name} schema 失败: {e}")

    if not inconsistent:
        print(f"  [OK] 全部 {len(parquet_files)} 个文件列名一致")
    else:
        print(f"  [WARN] 发现 {len(inconsistent)} 个文件列名不一致:")
        for name, cols in inconsistent[:10]:
            print(f"    - {name}: {cols}")
        if len(inconsistent) > 10:
            print(f"    ... 还有 {len(inconsistent) - 10} 个")

    # 抽样查看一行数据，辅助确认列含义
    print("\n" + "=" * 60)
    print("[样例数据] 首文件前 3 行")
    print("=" * 60)
    sample = pl.read_parquet(parquet_files[0]).head(3)
    with pl.Config(tbl_cols=-1, tbl_rows=10, fmt_str_lengths=40):
        print(sample)


if __name__ == "__main__":
    list_columns(KLINE_DAY_DIR)