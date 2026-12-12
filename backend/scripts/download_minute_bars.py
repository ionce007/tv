# ==============================================================================
# 文件名: download_minute_bars.py
# 功能说明:
#   基于通达信原始数据的分钟线下载工具。
#   通达信原生只提供 1m 和 5m 数据，其它周期（15m/30m/60m）由本脚本在本地自动合成。
#
# 用法:
#   python -m scripts.download_minute_bars --symbols sh600000 --period 1m --start 2024-01-01
#   python -m scripts.download_minute_bars --symbols sh600000,sz000001 --period 5m --start 2023-01-01 --force
# ==============================================================================

import asyncio
import argparse
from datetime import date, datetime
from pathlib import Path

import polars as pl
from pytdxdata import TdxData
from pytdxdata.models import KlinePeriod
from config import DATA_ROOT

KLINE_ROOT = DATA_ROOT / "kline"

# 严格限制：只下载服务器原生的 1m 和 5m
PERIOD_MAP = {
    "1m": KlinePeriod.MIN_1,
    "5m": KlinePeriod.MIN_5
}

def get_local_data_file(symbol: str, period_name: str) -> Path:
    return KLINE_ROOT / f"period={period_name}" / f"symbol={symbol}" / "data.parquet"

def get_earliest_date(symbol: str, period_name: str) -> str | None:
    file_path = get_local_data_file(symbol, period_name)
    if not file_path.exists():
        return None
    try:
        df = pl.read_parquet(file_path, columns=["trade_date"])
        return str(df["trade_date"].min()) if df.height > 0 else None
    except Exception:
        return None

async def download_minute_klines(td: TdxData, symbol: str, period_name: str, start_date_str: str, force_update: bool = False):
    period_enum = PERIOD_MAP[period_name]
    target_start_dt = datetime.strptime(start_date_str, "%Y-%m-%d").date()
    
    # 断点续传读取
    local_earliest = get_earliest_date(symbol, period_name) if not force_update else None
    
    page_size = 800
    start = 0
    all_bars = []
    
    print(f"[{symbol}] 开始下载原生 {period_name} 数据，目标起始日: {start_date_str}")
    if local_earliest:
        print(f"  -> 检测到本地已有数据，增量起点: {local_earliest}")

    while True:
        try:
            # 向前翻页拉取
            bars = await td.get_bars(symbol, period_enum, start=start, count=page_size)
            if not bars:
                break
            all_bars.extend(bars)
            
            oldest_bar = bars[-1]
            oldest_date = date(oldest_bar.year, oldest_bar.month, oldest_bar.day)
            
            # 到达指定日期或到达本地已有边界，停止翻页
            if oldest_date <= target_start_dt:
                break
            if local_earliest and oldest_date <= datetime.strptime(local_earliest, "%Y-%m-%d").date():
                break
                
            start += page_size
            await asyncio.sleep(0.1)
        except Exception as e:
            print(f"  [WARN] 下载异常 (start={start}): {e}")
            break

    if not all_bars:
        print(f"[{symbol}] 未获取到新数据")
        return

    # 构建 DataFrame
    rows = [{
        "symbol": b.symbol,
        "trade_date": f"{b.year:04d}-{b.month:02d}-{b.day:02d}",
        "time": f"{b.hour:02d}:{b.minute:02d}",
        "datetime_str": f"{b.year:04d}-{b.month:02d}-{b.day:02d} {b.hour:02d}:{b.minute:02d}:00",
        "open": b.open, "high": b.high, "low": b.low, "close": b.close,
        "vol": b.vol, "amount": b.amount
    } for b in all_bars]
    new_df = pl.DataFrame(rows)

    file_path = get_local_data_file(symbol, period_name)
    file_path.parent.mkdir(parents=True, exist_ok=True)
    
    if file_path.exists() and not force_update:
        old_df = pl.read_parquet(file_path)
        merged_df = pl.concat([old_df, new_df]).unique(subset=["datetime_str"], keep="last").sort("datetime_str")
    else:
        merged_df = new_df.sort("datetime_str")
        
    merged_df = merged_df.filter(pl.col("trade_date") >= start_date_str)
    merged_df.write_parquet(file_path)
    
    print(f"[{symbol}] {period_name} 下载完成！本次拉取 {new_df.height} 根，本地总库存 {merged_df.height} 根。")

async def main():
    parser = argparse.ArgumentParser(description="原生分钟线下载工具 (仅支持 1m / 5m)")
    parser.add_argument("--symbols", type=str, required=True, help="逗号分隔的股票代码，如 sh600000")
    parser.add_argument("--period", type=str, default="1m", choices=["1m", "5m"], help="周期，严格限制为 1m 或 5m")
    parser.add_argument("--start", type=str, default="2024-01-01", help="起始日期 YYYY-MM-DD")
    parser.add_argument("--force", action="store_true", help="强制覆盖本地数据重新下载")
    args = parser.parse_args()

    symbols = []
    for s in args.symbols.split(","):
        s = s.strip()
        if s:
            if not s.startswith(("sh", "sz", "bj")):
                s = f"sh{s}" if s.startswith("6") else f"sz{s}"
            symbols.append(s)

    async with TdxData() as td:
        for sym in symbols:
            await download_minute_klines(td, sym, args.period, args.start, args.force)
            await asyncio.sleep(0.5)

if __name__ == "__main__":
    asyncio.run(main())