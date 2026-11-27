# ==============================================================================
# 文件名: download_test_ticks.py
# 功能说明:
#   指定单只或多只股票及具体日期，下载逐笔数据并入库。
#
# 用法:
#   python -m scripts.download_test_ticks <股票代码> <日期 YYYY-MM-DD>
# 示例:
#   python -m scripts.download_test_ticks sh600000 2026-11-12
#   python -m scripts.download_test_ticks sz000001,sh600000 2026-11-12
# ==============================================================================

import asyncio
import sys
from datetime import date, datetime
from src.ingest.ticks import fetch_many, write_partitioned
from src.analysis.cvd import aggregate_daily_cvd

async def main(symbols_str: str, date_str: str):
    # 1. 解析参数
    symbols = [s.strip() for s in symbols_str.split(",") if s.strip()]
    if not symbols:
        print("[ERROR] 请输入有效的股票代码。")
        return

    try:
        trade_date = datetime.strptime(date_str, "%Y-%m-%d").date()
    except ValueError:
        print("[ERROR] 日期格式错误，请使用 YYYY-MM-DD 格式（如 2026-11-12）。")
        return

    print(f"开始下载 {symbols} 在 {trade_date} 的逐笔数据...")
    
    # 2. 获取数据
    df = await fetch_many(symbols, trade_date)
    
    # 3. 入库
    if df.height > 0:
        write_partitioned(df)
        print(f"[OK] 下载并保存成功，共 {df.height} 条记录。")
        
        # 4. 顺手把当天的 CVD 算出来
        print("正在更新 CVD 数据...")
        for sym in symbols:
            aggregate_daily_cvd(sym, trade_date.strftime("%Y-%m-%d"))
    else:
        print("[WARN] 未获取到数据，可能是该日无交易、节假日或接口限制。")

if __name__ == "__main__":
    if len(sys.argv) < 3:
        print("用法: python -m scripts.download_test_ticks <股票代码> <日期 YYYY-MM-DD>")
        print("示例: python -m scripts.download_test_ticks sh600000,sz000001 2026-11-12")
        sys.exit(1)
        
    symbols_arg = sys.argv[1]
    date_arg = sys.argv[2]
    
    asyncio.run(main(symbols_arg, date_arg))