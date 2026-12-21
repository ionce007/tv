# ==============================================================================
# 文件名: test_zzshare_depth.py
# 功能说明:
#   使用“粗二分 + 细二分”探测 zzshare 分钟线的准确历史深度极限。
#   1min / 5min 均支持，最终输出精确到“最早有数据的交易日”。
#
# 用法:
#   python -m scripts.test_zzshare_depth 600000 1min
#   python -m scripts.test_zzshare_depth 600000 5min
# ==============================================================================

import sys
import time
from datetime import datetime, timedelta
from zzshare.client import DataApi

# 缓存查询结果，避免重复请求
_cache = {}

def query_window(api: DataApi, ts_code: str, start_date: datetime, window_days: int, freq: str):
    """查询从 start_date 开始、跨度 window_days 的数据。返回 (has_data, earliest_in_result)。"""
    key = (ts_code, freq, start_date.date(), window_days)
    if key in _cache:
        return _cache[key]

    start_str = start_date.strftime("%Y%m%d") + " 00:00:00"
    end_dt = start_date + timedelta(days=window_days)
    end_str = end_dt.strftime("%Y%m%d") + " 23:59:59"

    try:
        df = api.stk_mins(ts_code=ts_code, start_time=start_str, end_time=end_str, freq=freq)
        if df is None or df.empty:
            result = (False, None)
        else:
            min_time = str(df["trade_time"].min())
            # trade_time 格式如 202504031430
            earliest = datetime.strptime(min_time[:8], "%Y%m%d")
            result = (True, earliest)
    except Exception as e:
        print(f"  [WARN] {start_str[:8]} 查询异常: {e}")
        result = (False, None)

    _cache[key] = result
    time.sleep(1.2)  # 限速，避免触发频率限制
    return result

def has_any_data(api, ts_code, date: datetime, freq: str) -> bool:
    """精确检查某一天是否有数据（窗口 = 1 天）。"""
    window = 0
    start_str = date.strftime("%Y%m%d") + " 00:00:00"
    end_str = date.strftime("%Y%m%d") + " 23:59:59"
    try:
        df = api.stk_mins(ts_code=ts_code, start_time=start_str, end_time=end_str, freq=freq)
        time.sleep(1.2)
        return df is not None and not df.empty
    except Exception as e:
        print(f"  [WARN] {date.date()} 单日查询异常: {e}")
        return False

def probe_depth(ts_code: str, freq: str):
    if freq == "1min":
        coarse_window = 30
    elif freq == "5min":
        coarse_window = 90
    else:
        print("[ERROR] 仅支持 1min 或 5min")
        return

    api = DataApi()

    hi = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    lo = datetime(2005, 1, 1)

    print(f"[INFO] 探测 {ts_code} 的 {freq} 数据深度...")
    print(f"[INFO] 粗二分区间: {lo.date()} ~ {hi.date()} (窗口 {coarse_window} 天)\n")

    # 确认上界有数据
    ok, _ = query_window(api, ts_code, hi - timedelta(days=coarse_window), coarse_window, freq)
    if not ok:
        print("[ERROR] 最近窗口无数据，请检查股票代码是否正确。")
        return

    # ===== 粗二分：收敛到一个月内 =====
    iteration = 0
    while (hi - lo).days > coarse_window:
        iteration += 1
        mid = lo + (hi - lo) / 2
        mid = mid.replace(hour=0, minute=0, second=0, microsecond=0)

        ok, earliest = query_window(api, ts_code, mid, coarse_window, freq)
        if ok:
            print(f"[粗二分 {iteration}] {mid.date()} 有数据 (最早={earliest.date() if earliest else '?'})")
            hi = mid
        else:
            print(f"[粗二分 {iteration}] {mid.date()} 无数据")
            lo = mid

    # 此时 lo ~ hi 区间已小于一个窗口
    print(f"\n[INFO] 粗二分收敛: {lo.date()} ~ {hi.date()}")
    print("[INFO] 进入细二分，逐日精确定位...\n")

    # ===== 细二分：在 lo ~ hi 内逐日定位最早交易日 =====
    # 先把下界稍微往前退一点，确保 lo 确实早于真实最早日期
    lo = max(datetime(2005, 1, 1), lo - timedelta(days=5))
    # 从上界向前逐日探测（窗口小，日数不多）
    earliest_valid = None
    current = lo
    while current <= hi:
        if has_any_data(api, ts_code, current, freq):
            earliest_valid = current
            print(f"[细二分] 找到最早有效日期: {earliest_valid.date()}")
            break
        print(f"[细二分] {current.date()} 无数据")
        current += timedelta(days=1)

    # ===== 边界确认：再往前查一天，确认确实没有 =====
    if earliest_valid:
        prev_day = earliest_valid - timedelta(days=1)
        if has_any_data(api, ts_code, prev_day, freq):
            print(f"[边界确认] {prev_day.date()} 竟然也有数据，说明细二分下界过晚，需继续往前。")
        else:
            print(f"[边界确认] {prev_day.date()} 无数据，确认 {earliest_valid.date()} 为最早交易日。")

    print("\n" + "=" * 60)
    if earliest_valid:
        print(f"[最终结果] {ts_code} 的 {freq} 数据，服务器最早可提供: {earliest_valid.date()}")
    else:
        print("[最终结果] 未能定位到有效日期。")
    print("=" * 60)


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("用法: python -m scripts.test_zzshare_depth <股票代码> [1min|5min]")
        sys.exit(1)

    code = sys.argv[1].strip()
    if "." not in code:
        if code.startswith("6"):
            code = f"{code}.SH"
        elif code.startswith(("0", "3")):
            code = f"{code}.SZ"
        else:
            code = f"{code}.BJ"

    freq_arg = sys.argv[2] if len(sys.argv) > 2 else "1min"
    probe_depth(code, freq_arg)