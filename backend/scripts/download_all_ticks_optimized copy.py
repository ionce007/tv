# ==============================================================================
# 文件名: download_all_ticks_optimized.py
# 功能说明:
#   全市场全历史逐笔数据下载与入库程序（支持断点续传、失败补全、Ctrl+Q平滑退出、指定多只股票）。
#
#   工作流程:
#   1. 通过 AxData 获取官方交易日历。
#   2. 如果指定了 --symbols，则只处理指定的股票；否则，通过 BaoStock 获取全市场正常交易的股票。
#   3. 仅对“存在且正常交易”的股票，调用 pytdxdata 下载逐笔数据。
#   4. 遇到网络错误自动重试 3~5 次，彻底失败则记录到 failed_ticks_tasks.json。
#   5. 支持断点续传：已存在的本地文件自动跳过，且支持 Ctrl+Q / Ctrl+C 保存进度。
#
# 用法:
#   1. 全市场全量下载:
#      python -m scripts.download_all_ticks_optimized --mode full --start 2025-01-01
#   2. 指定多只股票全量下载:
#      python -m scripts.download_all_ticks_optimized --mode full --start 2025-01-01 --symbols sh600000,sz000001
#   3. 补全失败任务:
#      python -m scripts.download_all_ticks_optimized --mode repair
#   4. 指定单只股票与日期下载 (散点补全):
#      python -m scripts.download_all_ticks_optimized --mode spot --symbol sh600000 --date 2026-11-12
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

# ================= 1. 交易日历 (AxData) =================

def get_trade_calendar(start_date: str, end_date: str) -> list[date]:
    """
    因为 BaoStock 能够精确返回历史每一天的股票列表，
    所以我们直接生成从开始到结束的所有自然日（包含周末）。
    周末/节假日请求 BaoStock 返回空，主循环会自动跳过。
    """
    print(f"[INFO] 正在生成日期序列 ({start_date} ~ {end_date})...")
    trade_days = []
    curr = datetime.strptime(start_date, "%Y-%m-%d").date()
    end_dt = datetime.strptime(end_date, "%Y-%m-%d").date()
    
    while curr <= end_dt:
        trade_days.append(curr)
        curr += timedelta(days=1)
        
    print(f"[INFO] 共生成 {len(trade_days)} 个自然日，将由 BaoStock 筛选真实交易日。")
    return trade_days
    
# ================= 2. 股票存在性与停牌判断 (BaoStock) =================

def get_active_stocks_for_date(target_date: date) -> set[str]:
    date_str = target_date.strftime("%Y-%m-%d")
    try:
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

# ================= 3. 逐笔下载与重试 (pytdxdata) =================

async def download_ticks_with_retry(td: TdxData, symbol: str, target_date: date, max_retries: int = 3):
    date_int = int(target_date.strftime("%Y%m%d"))
    
    for attempt in range(1, max_retries + 1):
        if STOP_REQUESTED:
            return False
        try:
            ticks = await td.get_ticks([symbol], date=date_int)
            if not ticks:
                return True
            
            rows = []
            for t in ticks:
                rows.append({
                    "symbol": t.symbol,
                    "time": t.time,
                    "price": t.price,
                    "vol": t.vol,
                    "trade_count": getattr(t, "trade_count", 0),
                    "bs_flag": t.bs_flag,
                })
            df = pl.DataFrame(rows)
            df = df.with_columns(pl.lit(target_date.strftime("%Y-%m-%d")).alias("trade_date"))
            write_partitioned(df)
            return True
            
        except Exception as e:
            err_msg = str(e).lower()
            if any(kw in err_msg for kw in ["timeout", "connect", "reset", "refused", "network"]):
                if attempt == max_retries:
                    print(f"\n  [FAIL] {symbol} {target_date} 重试 {max_retries} 次仍失败: {e}")
                    return False
                wait = 2 ** attempt
                print(f"  [RETRY] {symbol} {target_date} 网络异常，{wait}s 后重试 ({attempt}/{max_retries})...")
                await asyncio.sleep(wait)
            else:
                print(f"\n  [FAIL] {symbol} {target_date} 未知错误: {e}")
                return False
    return False

# ================= 4. 主流程 =================

async def main():
    global STOP_REQUESTED
    parser = argparse.ArgumentParser(description="全历史逐笔下载工具")
    parser.add_argument("--mode", choices=["full", "repair", "spot"], default="full", help="运行模式")
    parser.add_argument("--start", type=str, default="1990-12-19", help="全量下载的起始日期")
    parser.add_argument("--end", type=str, default=date.today().strftime("%Y-%m-%d"), help="全量下载的结束日期")
    parser.add_argument("--symbols", type=str, help="指定多只股票代码，用英文逗号分隔 (例如: sh600000,sz000001)")
    parser.add_argument("--symbol", type=str, help="散点模式股票代码")
    parser.add_argument("--date", type=str, help="散点模式日期")
    args = parser.parse_args()

    # 注册信号监听，支持 Ctrl+C 安全退出
    signal.signal(signal.SIGINT, signal_handler) 

    lg = bs.login()
    if lg.error_code != '0':
        print("[ERROR] BaoStock 登录失败")
        return
    print("[INFO] BaoStock 登录成功。")

    failed_tasks = load_json(FAILED_LOG, [])

    # 限制单次并发连接数为 2，降低被封 IP 的风险
    async with TdxData(pool_max=2) as td:
        # ===== 模式: 散点补全 =====
        if args.mode == "spot":
            if not args.symbol or not args.date:
                print("[ERROR] 散点模式需要 --symbol 和 --date 参数")
                bs.logout()
                return
            target_date = datetime.strptime(args.date, "%Y-%m-%d").date()
            
            print(f"[{datetime.now().strftime('%H:%M:%S')}] [INFO] 开始散点下载: {args.symbol} @ {args.date}")
            success = await download_ticks_with_retry(td, args.symbol, target_date)
            print(f"[{datetime.now().strftime('%H:%M:%S')}] [INFO] 散点下载结束")
            
            if success:
                print("[OK] 下载成功")
                aggregate_daily_cvd(args.symbol, args.date)
            else:
                print("[FAIL] 下载失败，记录到日志")
                failed_tasks.append({"symbol": args.symbol, "date": args.date})
                save_json(FAILED_LOG, failed_tasks)
            bs.logout()
            return

        # ===== 模式: 补全失败任务 =====
        if args.mode == "repair":
            print(f"[INFO] 进入补全模式，待补全任务数: {len(failed_tasks)}")
            if not failed_tasks:
                print("[INFO] 没有失败任务。")
                bs.logout()
                return
            
            remaining = []
            for i, task in enumerate(failed_tasks):
                if STOP_REQUESTED:
                    remaining.extend(failed_tasks[i:])
                    break
                
                sym = task["symbol"]
                dt = datetime.strptime(task["date"], "%Y-%m-%d").date()
                
                print(f"[{datetime.now().strftime('%H:%M:%S')}] [{i+1}/{len(failed_tasks)}] 开始补全 {sym} @ {dt}...", end=" ")
                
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
                await asyncio.sleep(1)
            
            save_json(FAILED_LOG, remaining)
            print(f"[DONE] 补全结束，剩余失败任务: {len(remaining)}")
            bs.logout()
            return

        # ===== 模式: 全量下载 =====
        print(f"[{datetime.now().strftime('%H:%M:%S')}] [INFO] 开始生成日期序列...")
        trade_days = get_trade_calendar(args.start, args.end)
        if not trade_days:
            bs.logout()
            return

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
            if STOP_REQUESTED:
                break
                
            date_str = target_date.strftime("%Y-%m-%d")
            skip_until = last_symbol if date_str == last_day else None

            print(f"\n[{datetime.now().strftime('%H:%M:%S')}] ========== [{day_idx+1}/{total_days}] 开始处理日期: {date_str} ==========")
            
            # 1. 通过 BaoStock 获取当天存在且正常交易的股票
            active_stocks = get_active_stocks_for_date(target_date)
            
            # 如果 BaoStock 没数据（周末或节假日），直接跳过，不消耗 sleep
            if not active_stocks:
                print(f"[INFO] {date_str} 无正常交易股票（可能为周末或节假日），跳过。")
                save_json(PROGRESS_FILE, {"last_day": date_str, "last_symbol": None})
                continue
            
            # 2. 判断待处理股票列表
            if target_symbols_set is not None:
                normalized_targets = set()
                for s in target_symbols_set:
                    if s.startswith(("sh", "sz", "bj")):
                        normalized_targets.add(s)
                    elif s.startswith("6"):
                        normalized_targets.add(f"sh{s}")
                    elif s.startswith(("0", "3")):
                        normalized_targets.add(f"sz{s}")
                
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
                
                if skip_until and symbol < skip_until:
                    continue
                
                # 本地文件存在则跳过
                tick_folder = TICKS_ROOT / f"trade_date={date_str}" / f"symbol={symbol}"
                if tick_folder.exists():
                    continue

                start_time = datetime.now().strftime('%H:%M:%S')
                print(f"[{start_time}] [{i+1}/{len(stock_list)}] 开始下载 {symbol} ...", end=" ")
                
                success = await download_ticks_with_retry(td, symbol, target_date)
                
                end_time = datetime.now().strftime('%H:%M:%S')
                print(f"结束 -> {'OK' if success else 'FAIL'} [{end_time}]")
                
                if not success:
                    failed_tasks.append({"symbol": symbol, "date": date_str})
                    save_json(FAILED_LOG, failed_tasks)
                
                # 只有在真正发起网络请求时才休眠
                await asyncio.sleep(1)
            
            if STOP_REQUESTED:
                break

            save_json(PROGRESS_FILE, {"last_day": date_str, "last_symbol": None})
            print(f"[{datetime.now().strftime('%H:%M:%S')}] ========== [{day_idx+1}/{total_days}] 结束处理日期: {date_str} ==========")

    bs.logout()
    if STOP_REQUESTED:
        print("[INFO] 程序已安全退出，下次启动将自动从断点继续。")
    else:
        print("[DONE] 全量下载任务结束。")

if __name__ == "__main__":
    asyncio.run(main())