# backend/scripts/cvd_calc.py
"""
================================================================================
cvd_calc.py —— 单/多标的逐笔数据下载 + CVD 计算工具
================================================================================

【功能总览】
本脚本针对指定股票，完成以下两类工作：

  A. 下载 + 计算模式（单只股票）
     1. 按交易日循环拉取逐笔成交数据（pytdxdata），写入 Hive 分区
        data/ticks/trade_date=YYYY-MM-DD/symbol=xxx/（Parquet）。
     2. 支持三种时间范围：
        - 指定回溯天数（如 30）
        - all：从上市日期（读取 basic_info.parquet 的 list_date）全历史回溯
     3. 断点续传：下载进度记录在 data/_single_ticks_progress.json，
        仅 all 模式启用断点（从上次成功日期的次日继续）。
     4. 本地已存在的交易日自动跳过，不重复下载。
     5. 单日失败自动重试（默认 3 次，指数退避）；彻底失败则保存断点并中断。
     6. 下载结束后，对本次涉及的交易日增量计算 CVD：
        - 逐日调用 aggregate_daily_cvd，得到 buy_vol / sell_vol / delta
        - 与已有 data/daily_cvd/symbol=xxx/data.parquet 合并（按 trade_date 去重取最新）
        - 重新 cum_sum 计算累积列 cvd 并写回
        （注：aggregate_daily_cvd 内部还会顺手生成 VPVR 日级筹码直方图，
          写入 data/vpvr_hist/symbol=xxx/data.parquet，本脚本无需额外处理。）

  B. 纯计算模式（calc_only，支持多只股票）
     不访问网络，仅扫描本地已有逐笔数据，重算 CVD 并合并写回。
     - 支持一次传入多只股票（逗号分隔），逐只处理。
     - 单只失败不影响其余股票（try/except 隔离），末尾输出汇总统计。
     - 每只股票独立扫描其本地交易日（data/ticks/trade_date=*/symbol=xxx 存在即计入）。
     - 适用于：修正 CVD 聚合逻辑后批量重算、或补齐历史 CVD 文件。


【命令行用法】
  python -m scripts.cvd_calc <代码> <参数>

  参数说明：
    <代码>  股票代码。下载模式下为单只；calc_only 模式下可用英文逗号分隔多只。
            代码前缀可省略，脚本自动补全：
              - 以 6 开头            → sh 前缀（沪市）
              - 以 0 或 3 开头       → sz 前缀（深市）
              - 其他                 → bj 前缀（北交所）
            也可显式带前缀 sh/sz/bj（原样保留）。

    <参数>  以下三种之一：
            1) 数字（如 30）      → 下载模式：回溯最近 N 个自然日内的交易日
            2) all                → 下载模式：从上市日期起全历史回溯（支持断点续传）
            3) calc_only          → 纯计算模式：不下载，仅用本地数据重算 CVD

【用法示例】
  # 1. 下载最近 30 天逐笔并更新 CVD（单只）
  python -m scripts.cvd_calc 600000 30

  # 2. 全历史回溯下载 + CVD（单只，断点续传）
  python -m scripts.cvd_calc sz000001 all

  # 3. 纯计算 CVD（单只）
  python -m scripts.cvd_calc calc_only 600000

  # 4. 纯计算 CVD（多只，逗号分隔，自动补前缀）
  python -m scripts.cvd_calc calc_only 600000,000001,300750

  # 5. 纯计算 CVD（多只，显式前缀 / 混合写法均可）
  python -m scripts.cvd_calc calc_only sh600000,sz000001,bj430047


【输入依赖】
  - data/basic_info.parquet        含 tdx_symbol 与 list_date（8 位 YYYYMMDD）列，
                                   all 模式用于确定上市日期。
  - data/ticks/                    本地逐笔分区数据（calc_only 模式的输入源）。
  - data/daily_cvd/                已有 CVD 文件（合并写入的基底）。

【输出产物】
  - data/ticks/trade_date=*/symbol=*/   下载模式：逐笔成交 Parquet 分区。
  - data/daily_cvd/symbol=*/data.parquet   CVD 结果（symbol/trade_date/
                                            buy_vol/sell_vol/delta/cvd）。
  - data/vpvr_hist/symbol=*/data.parquet   （副作用）VPVR 日级筹码直方图，
                                            由 aggregate_daily_cvd 内部触发。
  - data/_single_ticks_progress.json       下载断点记录（仅 all 模式写入）。

【行为约定与注意事项】
  - 下载模式当前仅支持单只股票（多只请多次调用或改用批量下载脚本）。
  - 纯计算模式（calc_only）支持多只股票；每只股票的 CVD 文件独立读写，
    互不干扰。
  - 本地无逐笔数据的股票在 calc_only 下会被「跳过」并计入汇总，不报错。
  - CVD 合并采用「按 trade_date 去重取最新（keep="last"）」策略，
    并对老文件缺失列做兼容补空（lit(None)），防止 schema 不一致报错。
  - 累积列 cvd 在每次合并后基于全量 delta 重新 cum_sum，保证连续性。
  - 下载节流：每个交易日之间 sleep 0.7s；失败重试退避 2^attempt 秒。
================================================================================
"""

import asyncio
import sys
import json
from datetime import date, datetime, timedelta
import polars as pl
from config import DATA_ROOT
from src.ingest.ticks import fetch_many, write_partitioned
from src.analysis.cvd import aggregate_daily_cvd

BASIC_INFO_FILE = DATA_ROOT / "basic_info.parquet"
CVD_DIR = DATA_ROOT / "daily_cvd"
PROGRESS_FILE = DATA_ROOT / "_single_ticks_progress.json"

def get_list_date(symbol: str) -> date | None:
    if not BASIC_INFO_FILE.exists():
        return None
    try:
        basic_df = pl.read_parquet(BASIC_INFO_FILE).filter(pl.col("tdx_symbol") == symbol)
        if not basic_df.is_empty() and "list_date" in basic_df.columns:
            date_str = basic_df["list_date"][0]
            if date_str and len(str(date_str)) == 8:
                return datetime.strptime(str(date_str), "%Y%m%d").date()
    except Exception:
        pass
    return None

def load_progress() -> dict:
    if PROGRESS_FILE.exists():
        return json.loads(PROGRESS_FILE.read_text())
    return {}

def save_progress(symbol: str, last_date: str):
    progress = load_progress()
    progress[symbol] = last_date
    PROGRESS_FILE.write_text(json.dumps(progress, indent=2))

async def download_with_retry(symbol: str, t_date: date, max_retries: int = 3) -> bool:
    date_str = t_date.strftime("%Y-%m-%d")
    for attempt in range(1, max_retries + 1):
        try:
            df = await fetch_many([symbol], t_date)
            if df.height > 0:
                write_partitioned(df)
                return True
            else:
                return True # 停牌或空数据
        except Exception as e:
            if attempt == max_retries:
                print(f"\n  [FAIL] {date_str} 重试 {max_retries} 次依然失败: {e}")
                return False
            await asyncio.sleep(2 ** attempt)
    return False

def process_cvd_logic(symbol: str, trade_days_to_calc: list[date], progress_label: str = ""):
    """统一处理 CVD 计算与合并，剥离了下载逻辑。
    progress_label: 可选，用于多股票场景下在进度中标识当前股票，如 "[2/5] sz000001"。
    """
    prefix = f"{progress_label} " if progress_label else ""
    print(f"{prefix}[INFO] 开始增量计算并更新 CVD，共 {len(trade_days_to_calc)} 个交易日...")
    cvd_results = []
    total = len(trade_days_to_calc)

    for i, t_date in enumerate(trade_days_to_calc, 1):
        date_str = t_date.strftime("%Y-%m-%d")
        tick_folder = DATA_ROOT / "ticks" / f"trade_date={date_str}" / f"symbol={symbol}"
        if not tick_folder.exists():
            if i % 20 == 0 or i == total:
                print(f"{prefix}[{i}/{total}] {date_str} ... [无本地数据, 跳过]")
            continue

        if i % 20 == 0 or i == total or i == 1:
            print(f"{prefix}[{i}/{total}] 计算 {date_str} ...", end=" ")
        res = aggregate_daily_cvd(symbol, date_str)
        if res:
            cvd_results.append(res)
            if i % 20 == 0 or i == total or i == 1:
                print("OK")
        else:
            if i % 20 == 0 or i == total or i == 1:
                print("EMPTY")

    if not cvd_results:
        print(f"{prefix}[WARN] {symbol} 未找到任何本地逐笔数据，CVD 未更新。")
        return

    df_cvd = pl.DataFrame(cvd_results).sort("trade_date")
    cvd_file = CVD_DIR / f"symbol={symbol}" / "data.parquet"

    if cvd_file.exists():
        old_df = pl.read_parquet(cvd_file)
        base_cols = ["symbol", "trade_date", "buy_vol", "sell_vol", "delta"]

        # 兼容处理：防止老文件缺列或有多余的 6 列引发 ShapeError
        for col in base_cols:
            if col not in old_df.columns:
                old_df = old_df.with_columns(pl.lit(None).alias(col))

        old_df = old_df.select(base_cols)
        df_cvd = df_cvd.select(base_cols)

        merged_df = pl.concat([old_df, df_cvd]).unique(subset=["trade_date"], keep="last").sort("trade_date")
    else:
        merged_df = df_cvd.sort("trade_date")

    # 重新计算累积值
    final_df = merged_df.with_columns(pl.col("delta").cum_sum().alias("cvd"))

    cvd_file.parent.mkdir(parents=True, exist_ok=True)
    final_df.write_parquet(cvd_file)
    print(f"{prefix}[OK] {symbol} CVD 更新完成！本次计算 {len(cvd_results)} 天，累计 {final_df.height} 天历史数据。")

def collect_existing_days(symbol: str) -> list[date]:
    """扫描本地 ticks 分区，返回该股票已有逐笔数据的交易日（升序）。"""
    all_tick_folders = list((DATA_ROOT / "ticks").glob("trade_date=*"))
    existing_days = []
    for f in all_tick_folders:
        date_str = f.name.replace("trade_date=", "")
        if (f / f"symbol={symbol}").exists():
            try:
                existing_days.append(datetime.strptime(date_str, "%Y-%m-%d").date())
            except ValueError:
                continue
    existing_days.sort()
    return existing_days


def normalize_symbol(symbol_input: str) -> str:
    """统一补全 sh/sz/bj 前缀。"""
    if symbol_input.startswith("sh") or symbol_input.startswith("sz") or symbol_input.startswith("bj"):
        return symbol_input
    if symbol_input.startswith("6"):
        return f"sh{symbol_input}"
    if symbol_input.startswith("0") or symbol_input.startswith("3"):
        return f"sz{symbol_input}"
    return f"bj{symbol_input}"


def run_calc_only(symbols: list[str]) -> None:
    """纯计算模式：对多只股票逐一重算 CVD（单只失败不影响其他）。"""
    total_symbols = len(symbols)
    print(f"[INFO] 进入【纯计算模式】，共 {total_symbols} 只股票: {', '.join(symbols)}")

    ok_list, skip_list, fail_list = [], [], []

    for idx, symbol in enumerate(symbols, 1):
        label = f"[{idx}/{total_symbols}] {symbol}"
        print(f"\n{label} 开始处理 ...")
        try:
            existing_days = collect_existing_days(symbol)
            if not existing_days:
                print(f"{label} [WARN] 本地没有找到任何逐笔数据，跳过。")
                skip_list.append(symbol)
                continue
            print(f"{label} [INFO] 找到 {len(existing_days)} 个本地交易日，准备重算...")
            process_cvd_logic(symbol, existing_days, progress_label=label)
            ok_list.append(symbol)
        except Exception as e:
            print(f"{label} [ERROR] 计算失败: {e}")
            fail_list.append(symbol)

    print("\n" + "=" * 50)
    print(f"[SUMMARY] 共 {total_symbols} 只：成功 {len(ok_list)}，跳过 {len(skip_list)}，失败 {len(fail_list)}")
    if ok_list:
        print(f"  成功: {', '.join(ok_list)}")
    if skip_list:
        print(f"  跳过(无本地数据): {', '.join(skip_list)}")
    if fail_list:
        print(f"  失败: {', '.join(fail_list)}")

async def download_history(symbol: str, param: str, calc_only: bool = False):
    today = date.today()

    # ================= 纯计算模式 =================
    if calc_only:
        # 支持逗号分隔的多只股票（symbol 已由 main 统一规范化）
        symbols = [s for s in (x.strip() for x in symbol.split(",")) if s]
        if not symbols:
            print("[ERROR] 未提供有效的股票代码。")
            return
        run_calc_only(symbols)
        return

    # ================= 下载 + 计算模式（单只，保持原逻辑） =================
    if param.lower() == "all":
        list_date = get_list_date(symbol)
        if not list_date:
            print(f"[ERROR] 找不到 {symbol} 的上市日期。")
            return
        start_date = list_date
        print(f"[INFO] {symbol} 上市日期 {start_date}，执行全历史回溯。")
    else:
        try:
            days_back = int(param)
            start_date = today - timedelta(days=days_back)
            print(f"[INFO] 准备回溯 {symbol} 过去 {days_back} 天。")
        except ValueError:
            print("[ERROR] 参数错误：请输入天数或 all。")
            return

    progress = load_progress()
    if symbol in progress and param.lower() == "all":
        last_downloaded = datetime.strptime(progress[symbol], "%Y-%m-%d").date()
        print(f"[INFO] 发现断点记录，上次已下载至 {last_downloaded}。")
        if last_downloaded >= today:
            print("[INFO] 该股票数据已是最新，无需下载。")
            return
        start_date = last_downloaded + timedelta(days=1)

    trade_days = []
    curr = start_date
    while curr <= today:
        if curr.weekday() < 5:
            trade_days.append(curr)
        curr += timedelta(days=1)

    print(f"[INFO] 计划下载 {len(trade_days)} 个交易日，从 {start_date} 开始...")
    success_count = 0
    fail_count = 0
    last_success_date = None

    for i, t_date in enumerate(trade_days):
        date_str = t_date.strftime("%Y-%m-%d")
        
        tick_folder = DATA_ROOT / "ticks" / f"trade_date={date_str}" / f"symbol={symbol}"
        if tick_folder.exists():
            success_count += 1
            last_success_date = date_str
            if i % 10 == 0 or i == len(trade_days) - 1:
                print(f"[{i+1}/{len(trade_days)}] 下载 {date_str} ... [本地已存在, 跳过]")
            continue

        if i % 10 == 0 or i == len(trade_days) - 1:
            print(f"[{i+1}/{len(trade_days)}] 下载 {date_str} ...", end=" ")
            
        success = await download_with_retry(symbol, t_date)
        
        if success:
            success_count += 1
            last_success_date = date_str
            print("OK")
        else:
            fail_count += 1
            if last_success_date:
                save_progress(symbol, last_success_date)
            print(f"\n[WARN] {date_str} 彻底失败，已保存断点至 {last_success_date}。")
            break
            
        await asyncio.sleep(0.7)

    if last_success_date and len(trade_days) > 0 and trade_days[-1] == t_date:
        save_progress(symbol, trade_days[-1].strftime("%Y-%m-%d"))

    print(f"\n[INFO] 下载结束: 成功 {success_count} 天，失败 {fail_count} 天。")
    
    # 下载完成后，进行 CVD 计算
    process_cvd_logic(symbol, trade_days)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法:")
        print("1. 下载并计算: python -m scripts.cvd_calc <代码> <天数或all>")
        print("2. 纯算 CVD : python -m scripts.cvd_calc calc_only <代码[,代码2,...]>")
        print("   例: python -m scripts.cvd_calc calc_only sh600000,sz000001,000002")
        sys.exit(1)
        
    symbol_input = sys.argv[2]
    param_input = sys.argv[1] if len(sys.argv) > 2 else "30"
    
    calc_only_flag = False
    if param_input.lower() == "calc_only":
        calc_only_flag = True

    if calc_only_flag:
        # 多股票：逐个规范化后以逗号拼回
        symbols_norm = [normalize_symbol(s.strip()) for s in symbol_input.split(",") if s.strip()]
        symbol_arg = ",".join(symbols_norm)
    else:
        # 下载模式保持单只
        symbol_arg = normalize_symbol(symbol_input)

    asyncio.run(download_history(symbol_arg, param_input, calc_only=calc_only_flag))