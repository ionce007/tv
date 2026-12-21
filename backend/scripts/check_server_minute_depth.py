# ==============================================================================
# 文件名: check_server_minute_depth.py
# 功能说明:
#   探测通达信服务器上指定股票、指定周期的历史数据深度极限。
#   通过不断向前翻页，直到服务器返回空数据为止。
#
# 用法:
#   python -m scripts.check_server_minute_depth sh600000 1m
# ==============================================================================

import asyncio
import sys
from pytdxdata import TdxData
from pytdxdata.models import KlinePeriod

async def check_depth(symbol: str, period_name: str):
    period_map = {
        "1m": KlinePeriod.MIN_1,
        "5m": KlinePeriod.MIN_5,
        "15m": KlinePeriod.MIN_15,
        "30m": KlinePeriod.MIN_30,
        "60m": KlinePeriod.MIN_60
    }
    if period_name not in period_map:
        print(f"[ERROR] 不支持的周期 {period_name}")
        return
        
    period_enum = period_map[period_name]
    
    print(f"开始探测服务器上 {symbol} 的 {period_name} 数据深度...")
    print("提示：每次向前翻页 800 根，翻页越多耗时越长...")
    
    start = 0
    page_size = 800
    page_count = 0
    last_valid_date = None
    
    async with TdxData() as td:
        while True:
            try:
                bars = await td.get_bars(symbol, period_enum, start=start, count=page_size)
                
                # 如果返回空，说明已经翻到底了
                if not bars:
                    break
                    
                page_count += 1
                # 由于是往前翻，返回的第一条是最新的，最后一条是最老的
                oldest_in_page = bars[-1]
                last_valid_date = f"{oldest_in_page.year:04d}-{oldest_in_page.month:02d}-{oldest_in_page.day:02d}"
                
                # 打印当前进度
                print(f"  翻至第 {page_count} 页 (start={start})，当前页最早日期: {last_valid_date}")
                
                # 如果这一页不满 800 根，说明彻底到底了
                if len(bars) < page_size:
                    break
                    
                start += page_size
                
                # 轻微休眠，防止被服务器限流
                await asyncio.sleep(0.1)
                
            except Exception as e:
                print(f"\n[ERROR] 探测时发生异常: {e}")
                break
                
    if last_valid_date:
        print(f"\n✅ 探测完成！")
        print(f"[结果] 服务器上 {symbol} 的 {period_name} 数据，最多只能回溯到: {last_valid_date}")
        print(f"[统计] 大约共 {page_count * page_size - (page_size - len(bars) if bars else 0)} 根数据。")
    else:
        print(f"\n❌ 未探测到任何数据，可能是该股票退市或服务器无此数据。")

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("用法: python -m scripts.check_server_minute_depth <股票代码> <周期:1m/5m>")
        print("示例: python -m scripts.check_server_minute_depth sh600000 1m")
        sys.exit(1)
        
    sym = sys.argv[1]
    if not sym.startswith(("sh", "sz", "bj")):
        sym = f"sh{sym}" if sym.startswith("6") else f"sz{sym}"
        
    period_arg = sys.argv[2]
    
    asyncio.run(check_depth(sym, period_arg))