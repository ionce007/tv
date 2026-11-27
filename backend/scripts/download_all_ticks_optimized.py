# ==============================================================================
# 文件名: download_all_ticks_optimized.py
# 功能说明:
#   全市场全历史逐笔数据下载与入库程序。
#   支持：断点续传、失败记录补全、本地存在则跳过、--force 强制覆盖更新。
#
# 用法:
#   1. 全量指定股票下载 (默认跳过本地已存在的文件):
#      python -m scripts.download_all_ticks_optimized --mode full --start 2013-04-17 --end 2013-12-13 --symbols sh600110
#   2. 强制覆盖本地已有文件重新下载:
#      python -m scripts.download_all_ticks_optimized --mode full --start 2013-04-17 --end 2013-12-13 --symbols sh600110 --force
# ==============================================================================

import asyncio
import json
import signal
import sys
import argparse
from datetime import date, datetime, timedelta
from pathlib import Path

import polars as pl
import baostock as bs
import axdata as ax
from pytdxdata import TdxData

from config import DATA_ROOT
from src.ingest.ticks import write_partitioned
from src.analysis.cvd import aggregate_daily_cvd

# 路径配置
TICKS_ROOT = DATA_ROOT / "ticks"
FAILED_LOG = DATA_ROOT / "failed_ticks_tasks.json"
PROGRESS_FILE = DATA_ROOT / "_all_ticks_progress.json"

# 全局退出标志
STOP_REQUESTED = False

# ================= 工具函数 =================

def load_json(path: Path, default):
    if path.exists():
        try:
            return json.loads(path.read_text())
        except:
            return default
    return default

def save_json(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2))

def signal_handler(signum, frame):
    global STOP_REQUESTED
    print("\n\n[WARN] 检测到退出信号，正在保存进度，请稍候...")
    STOP_REQUESTED = True

# ================= 1. 日期生成 =================

def get_trade_calendar(start_date: str, end_date: str) -> list[date]:
    print(f"[INFO] 正在生成日期序列 ({start_date} ~ {end_date})...")
    trade_days = []
    curr = datetime.strptime(start_date, "%Y-%m-%d").date()
    end_dt = datetime.strptime(end_date, "%Y-%m-%d").date()
    while curr <= end_dt:
        trade_days.append(curr)
        curr += timedelta(days=1)
    print(f"[INFO] 共生成 {len(trade_days)} 个自然日，将由 BaoStock 筛选真实交易日。")
    return trade_days

# ================= 2. BaoStock 查询 =================

def get_active_stocks_for_date(target_date: date) -> set[str]:
    date_str = target_date.strftime("%Y-%m-%d")
    try:
        # 设置一个超时防卡死 (baostock 较老，这里直接同步调用)
        rs = bs.query_all_stock(day=date_str)
        if rs.error_code != '0':
            print(f"[WARN] BaoStock 查询 {date_str} 失败: {rs.error_msg}")
            return set()
        
        active_stocks = set()
        while (rs.error_code == '0') & rs.next():
            row = rs.get_row_data()
            code = row[0]
            trade_status = row[1]
            if trade_status == "1":
                tdx_code = code.replace(".", "")
                if tdx_code.startswith(("sh6", "sz0", "sz3")):
                    active_stocks.add(tdx_code)
        return active_stocks
    except Exception as e:
        print(f"[ERROR] BaoStock 查询 {date_str} 异常: {e}")
        return set()

# ================= 3. 逐笔下载 =================

async def download_ticks_with_retry(td: TdxData, symbol: str, target_date: date, max_retries: int = 3):
    date_int = int(target_date.strftime("%Y%m%d"))
    for attempt in range(1, max_retries + 1):
        if STOP_REQUESTED: return False
        try:
            ticks = await td.get_ticks([symbol], date=date_int)
            if not ticks:
                return True 
            rows = []
            for t in ticks:
                rows.append({
                    "symbol": t.symbol, "time": t.time, "price": t.price,
                    "vol": t.vol, "trade_count": getattr(t, "trade_count", 0),
                    "bs_flag": t.bs_flag,
                })
            df = pl.DataFrame(rows).with_columns(pl.lit(target_date.strftime("%Y-%m-%d")).alias("trade_date"))
            write_partitioned(df)
            return True
        except Exception as e:
            err_msg = str(e).lower()
            if any(kw in err_msg for kw in ["timeout", "connect", "reset", "refused", "network"]):
                if attempt == max_retries:
                    print(f"\n  [FAIL] {symbol} {target_date} 重试失败: {e}")
                    return False
                await asyncio.sleep(2 ** attempt)
            else:
                print(f"\n  [FAIL] {symbol} {target_date} 未知错误: {e}")
                return False
    return False

# ================= 4. 主流程 =================

async def main():
    global STOP_REQUESTED
    parser = argparse.ArgumentParser(description="全历史逐笔下载工具")
    parser.add_argument("--mode", choices=["full", "repair", "spot"], default="full")
    parser.add_argument("--start", type=str, default="1990-12-19")
    parser.add_argument("--end", type=str, default=date.today().strftime("%Y-%m-%d"))
    parser.add_argument("--symbols", type=str, help="指定多只股票")
    parser.add_argument("--symbol", type=str)
    parser.add_argument("--date", type=str)
    parser.add_argument("--force", action="store_true", help="强制覆盖本地已存在的数据")
    args = parser.parse_args()

    signal.signal(signal.SIGINT, signal_handler) 

    print("[INFO] 正在登录 BaoStock...")
    lg = bs.login()
    if lg.error_code != '0':
        print("[ERROR] BaoStock 登录失败")
        return
    print("[INFO] BaoStock 登录成功。")

    failed_tasks = load_json(FAILED_LOG, [])

    try:
        # async with TdxData(pool_max=2) as td:
        async with TdxData() as td:
            # ===== 模式: 散点补全 =====
            if args.mode == "spot":
                if not args.symbol or not args.date:
                    print("[ERROR] 散点模式需要 --symbol 和 --date 参数")
                    return
                target_date = datetime.strptime(args.date, "%Y-%m-%d").date()
                print(f"[{datetime.now().strftime('%H:%M:%S')}] [INFO] 开始散点下载: {args.symbol} @ {args.date}")
                success = await download_ticks_with_retry(td, args.symbol, target_date)
                if success:
                    print("[OK] 下载成功")
                    aggregate_daily_cvd(args.symbol, args.date)
                else:
                    print("[FAIL] 下载失败，记录到日志")
                    failed_tasks.append({"symbol": args.symbol, "date": args.date})
                    save_json(FAILED_LOG, failed_tasks)
                return

            # ===== 模式: 补全失败任务 =====
            if args.mode == "repair":
                print(f"[INFO] 进入补全模式，待补全任务数: {len(failed_tasks)}")
                if not failed_tasks:
                    return
                remaining = []
                for i, task in enumerate(failed_tasks):
                    if STOP_REQUESTED:
                        remaining.extend(failed_tasks[i:])
                        break
                    sym = task["symbol"]
                    dt = datetime.strptime(task["date"], "%Y-%m-%d").date()
                    print(f"[{datetime.now().strftime('%H:%M:%S')}] [{i+1}/{len(failed_tasks)}] 开始补全 {sym} @ {dt}...", end=" ")
                    
                    # 本地存在且未强制更新，则跳过
                    if not args.force:
                        tick_folder = TICKS_ROOT / f"trade_date={dt}" / f"symbol={sym}"
                        if tick_folder.exists():
                            print("跳过(已存在)")
                            continue
                            
                    active = get_active_stocks_for_date(dt)
                    if sym not in active:
                        print("跳过(当日停牌或不存在)")
                        continue
                    success = await download_ticks_with_retry(td, sym, dt)
                    print(f"结束 -> {'OK' if success else 'FAIL'} [{datetime.now().strftime('%H:%M:%S')}]")
                    if success:
                        aggregate_daily_cvd(sym, dt.strftime("%Y-%m-%d"))
                    else:
                        remaining.append(task)
                    await asyncio.sleep(1.5)
                save_json(FAILED_LOG, remaining)
                return

            # ===== 模式: 全量下载 =====
            trade_days = get_trade_calendar(args.start, args.end)
            if not trade_days: return

            target_symbols_set = None
            if args.symbols:
                target_symbols_set = set([s.strip() for s in args.symbols.split(",") if s.strip()])
                print(f"[INFO] 已指定 {len(target_symbols_set)} 只特定股票进行下载。")

            progress = load_json(PROGRESS_FILE, {"last_day": None, "last_symbol": None})
            last_day = progress.get("last_day")
            last_symbol = progress.get("last_symbol")

            if last_day:
                print(f"[INFO] 发现断点记录，上次运行至: {last_day} (股票: {last_symbol})")
                trade_days = [d for d in trade_days if d.strftime("%Y-%m-%d") >= last_day]

            total_days = len(trade_days)
            for day_idx, target_date in enumerate(trade_days):
                if STOP_REQUESTED: break
                date_str = target_date.strftime("%Y-%m-%d")
                skip_until = last_symbol if date_str == last_day else None

                print(f"\n[{datetime.now().strftime('%H:%M:%S')}] ========== [{day_idx+1}/{total_days}] 开始处理日期: {date_str} ==========")
                
                active_stocks = get_active_stocks_for_date(target_date)
                if not active_stocks:
                    print(f"[INFO] {date_str} 无正常交易股票（可能为周末或节假日），跳过。")
                    save_json(PROGRESS_FILE, {"last_day": date_str, "last_symbol": None})
                    continue

                if target_symbols_set is not None:
                    normalized_targets = set()
                    for s in target_symbols_set:
                        if s.startswith(("sh", "sz", "bj")): normalized_targets.add(s)
                        elif s.startswith("6"): normalized_targets.add(f"sh{s}")
                        elif s.startswith(("0", "3")): normalized_targets.add(f"sz{s}")
                    stock_list = sorted(list(active_stocks.intersection(normalized_targets)))
                    if not stock_list:
                        print(f"[INFO] 指定股票今日均未交易/停牌或尚未上市，跳过。")
                        save_json(PROGRESS_FILE, {"last_day": date_str, "last_symbol": None})
                        continue
                else:
                    stock_list = sorted(list(active_stocks))

                print(f"[INFO] 当日待处理股票数: {len(stock_list)}")
                
                for i, symbol in enumerate(stock_list):
                    if STOP_REQUESTED:
                        save_json(PROGRESS_FILE, {"last_day": date_str, "last_symbol": symbol})
                        print(f"\n[INFO] 进度已保存至: {date_str} -> {symbol}")
                        break
                    if skip_until and symbol < skip_until: continue
                    
                    # 【核心优化】：如果本地已存在，且没有指定 --force，直接跳过
                    tick_folder = TICKS_ROOT / f"trade_date={date_str}" / f"symbol={symbol}"
                    if tick_folder.exists() and not args.force:
                        print(f"[{date_str}]  已存在 {symbol} 的数据，跳过。")
                        continue

                    start_time = datetime.now().strftime('%H:%M:%S')
                    print(f"[{start_time}] [{i+1}/{len(stock_list)}] 开始下载 {symbol} ...", end=" ")
                    
                    success = await download_ticks_with_retry(td, symbol, target_date)
                    
                    end_time = datetime.now().strftime('%H:%M:%S')
                    print(f"结束 -> {'OK' if success else 'FAIL'} [{end_time}]")
                    
                    if not success:
                        failed_tasks.append({"symbol": symbol, "date": date_str})
                        save_json(FAILED_LOG, failed_tasks)
                    
                    await asyncio.sleep(1.5)
                
                if STOP_REQUESTED: break
                save_json(PROGRESS_FILE, {"last_day": date_str, "last_symbol": None})
                print(f"[{datetime.now().strftime('%H:%M:%S')}] ========== [{day_idx+1}/{total_days}] 结束处理日期: {date_str} ==========")

    except Exception as e:
        import traceback
        traceback.print_exc() # 这里能打印出之前为什么没有提示的异常堆栈
        print(f"[FATAL ERROR] 程序崩溃: {e}")
    finally:
        print("[INFO] 正在登出 BaoStock...")
        bs.logout()
        print("[DONE] 程序结束。")

if __name__ == "__main__":
    asyncio.run(main())