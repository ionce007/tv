# ==============================================================================
# 文件名: download_minute_bars.py
# 路径: backend/scripts/download_minute_bars.py
# 功能说明:
#   分钟线「下载 / 校验」工具，支持多只股票、两种数据源：
#     --source zzshare（默认）：zzshare.stk_mins，1m/5m 历史深度到 2010-01-04（静态归档）；Token 取自 config.ZZSHARE_SECRET_KEY（未配置时按无 Token 使用，配额更小）
#     --source tdx           ：通达信行情服务器（pytdxdata），1m 仅约 100 交易日滚动窗口
#   原生仅 1m/5m；派生周期（15m/30m/60m 等）不在本脚本合成，将在 K 线切换时实现。
#
# 能力清单:
#   1. 多股票：--symbols 逗号分隔，或 --symbols-file 清单文件（每行一个，支持 # 注释）；裸代码自动补前缀
#   2. 断点续传：每个下载窗口（chunk）完成即落盘（checkpoint），中断/Ctrl+C 后重跑幂等续传
#   3. 周期参数：--period 1m,5m（可任选其一或两者）
#   4. 日期段：--start/--end 双闭区间（自然日边界，实际下载区间内有成交的交易日）
#   5. 全量/补全：默认增量补全；--force 全量重拉区间
#   6. 增量跳过已完整日（节省配额）：增量模式先查本地，按「周期 × 交易日」逐日判定，完整的日不发请求；
#      只有「无数据」或「不完整」的日子进入下载，并打印每个不完整日的原因
#   7. 截断自愈：服务端只返回最新 1000 根；单次返回 ≥1000 根即丢弃响应、窗口一分为二重拉（递归）
#   8. 兄弟周期补日历：另一周期本地已有的「完整」交易日若不在日线里（日线缺行的真实交易日），也纳入本次
#      日历 → 「5m 有而 1m 缺」可由增量自动补齐
#   9. 完整性检测：--check 以「成交量对账」为主判据，兼容半天停牌、熔断提前收市、盘中临停；
#      尊重 --period / --start / --end
#  10. 批量隔离：单只/单周期失败只记录并跳到下一项（退出码 2）；防封熔断/日配额用尽/不可重试错误才整批中止
#  11. 运行清单：kline/minute_download_manifest.json 记录每股每周期 ok/skipped/partial/failed/aborted/interrupted
#
# 增量判定口径（按交易日，zzshare 与 tdx 共用；--force 时跳过本判定）:
#   本地某交易日视为「完整 → 不下载」当且仅当满足其一：
#     ① 该日记录在 verified_days.json（本脚本以「非截断响应」整体落盘、且已过当日的交易日）
#     ② 形态/对账判定通过：首根不晚于正常开盘（1m 09:31 / 5m 09:35）且 无盘中缺口 且
#        有日线 vol>0 → 分钟量之和/日线量 在 [0.80, 1.20]；无日线对照 → 末根为 15:00
#   以下情形视为不完整 → 重拉并打印原因：当日未收盘、首根晚于正常开盘（旧版窗口头部截断的签名，也可能是
#   停牌一小时晚开——重拉一次后由 ① 放行）、盘中缺口、量比越界、无数据。
#   注意：比 --check 更保守——--check 把「量对账通过的半天停牌/临停」视为特殊完整日，而增量判定仍会重拉它们
#   一次（之后由 ① 放行）。verified_days.json 缺失/损坏时退化为 ②，删除它总是安全的。
#
# 防封/防限流:
#   ① 节流：任何两次请求间隔 ≥ 1/qps，带 +0~60% 随机抖动
#   ② 退避：单请求失败指数退避重试（2s→4s→8s…封顶 60s，每请求最多 5 次）
#   ③ 熔断冷却：连续 4 次失败 → 冷却 60s
#   ④ 中止保护：单次运行内第 2 次触发冷却 → 中止整个运行（退出码 2，进度已 checkpoint）
#   ⑤ zzshare 专属：ApiRateLimitError → 等待 Retry-After/60s 并计入连击；日配额用尽/不可重试错误直接中止
#   另：全程单连接串行；股间/周期间随机间隔
#
# 用法示例:
#   cd backend
#   python -m scripts.download_minute_bars --symbols sh600519                       # 全史增量（1m+5m，2010-01-05 起）
#   python -m scripts.download_minute_bars --symbols sh600519 --start 2025-09-01 --end 2025-09-12   # 指定日期段
#   python -m scripts.download_minute_bars --symbols 600519,000001,300750            # 多只（裸代码自动补前缀）
#   python -m scripts.download_minute_bars --symbols-file watchlist.txt              # 清单文件
#   python -m scripts.download_minute_bars --symbols-file watchlist.txt --check --period 1m   # 多只完整性检查
#   python -m scripts.download_minute_bars --symbols sh600519 --source tdx           # tdx 兜底（仅约 100 交易日）
#   python -m scripts.download_minute_bars --symbols sh600519 --force --qps 0.5      # 全量重拉/降速
#
# zzshare 实测事实（probe_zzshare_minute_depth.py + 实跑）:
#   - 1min/5min 历史最早到 2010-01-04（2009-12-31 按日查询为空，坐实起点）
#   - 区间模式（start_time/end_time）可用；无 offset 参数
#   - 单次查询日期跨度不得超过 60 个自然日（ApiParameterError，实跑撞到）；本地窗口上限取 50 留余量
#   - 单次最多返回 1000 根，超出时保留「最新」1000 根、最早的根被丢弃。
#     实测：5min 2018-03-08~04-20 返回 1000 根，首根 03-21 10:15 = 末根 04-20 15:00 往前数第 1000 根，坐实「头部截断」。
#     成因：日线缺行使窗口内交易日被少算。处置：返回 ≥1000 根视为截断签名，丢弃响应、窗口一分为二重拉
#   - 日配额：每个 endpoint 配置 Token 后 7000 次/日，无 Token 配额更小；北京时间 00:00 重置（ApiRateLimitError "Daily SDK quota exceeded"）
#     全史 1m ≈ 975 窗口/只、5m ≈ 195 窗口/只 → 约 6 只/日（1m+5m）；配额用尽时整批中止，次日重跑同一命令续传
#   - end 标注：1min 首 09:31/末 15:00，全天 240 根；5min 首 09:35/末 15:00，48 根；不含竞价 bar
#   - vol 单位「股」（实测与本地日线 vol 完全相等，同口径）；amount「元」
#   - trade_time 形如 202509120931（偶有带秒的边缘怪值，入库截断到分钟）
#   - 2010-01-04 边缘日数据不规则（怪时间戳），--start 默认 2010-01-05 规避
#
# 语义与约定:
#   - 合并策略：datetime_str 唯一、新值覆盖旧值；区间外的本地历史保留不删
#             注意：merge 不触碰旧行，单位/口径修正后必须 --force 重拉已下载区间
#   - 增量边界：有日线参考时按「区间内 vol>0 且 本地不完整 的交易日」决定下载范围，并并入兄弟周期的日线外完整日；
#             无日线时退化为「本地形态不完整日」+「本地最早日」；日线未覆盖/缺行的日子不会被主动发现 → 先刷新日线
#   - 窗口切分：按日线日历，每窗口 ≤ 4 个交易日（1m）/ 20 个交易日（5m）且 ≤ 50 自然日；
#             相邻窗口尽量首尾相接（使夹在中间的「日线缺行」日子也进入请求范围，受自然日上限约束）。
#             长期停牌（日线日历空洞）会在停牌两侧各产生小窗口——正确性优先，请求数略多属正常
#   - 本地 vol 统一存「股」（zzshare 与本地日线同口径）
#   - 根数偏少但成交量对账通过的日子（半天停牌/熔断/临停）在 --check 中属正常，不会要求 --force
# ==============================================================================

import asyncio
import argparse
import json
import sys
import time
from bisect import bisect_left, bisect_right
from collections import Counter, deque
from datetime import date, datetime, timedelta
from pathlib import Path
from random import uniform

import polars as pl

from config import DATA_ROOT

try:
    from config import ZZSHARE_SECRET_KEY          # zzshare Token（不再硬编码在本脚本）
except ImportError:
    ZZSHARE_SECRET_KEY = None                     # 缺失时仅下载功能不可用，--check 不受影响

KLINE_ROOT = DATA_ROOT / "kline"

PERIOD_MAP_ZZ = {"1m": "1min", "5m": "5min"}
SOURCES = ("zzshare", "tdx")
ZZ_FIRST_DAY = date(2010, 1, 5)      # zzshare 实测起点的次交易日（规避 2010-01-04 边缘怪值）
ZZ_CHUNK_BARS = 960                  # 分块窗口：1m=4 交易日(960 根)、5m=20 交易日(960 根)，<1000 上限
ZZ_MAX_SPAN_DAYS = 50                # 服务端约束「单次查询跨度 ≤60 自然日」；留余量取 50
ZZ_SERVER_MAX_BARS = 1000             # 服务端「只返回最新 N 根」上限；合法窗口最多 960 根，≥1000 即截断签名
NOMINAL_BARS_PER_DAY = {"1m": 240, "5m": 48}

DEFAULT_QPS_ZZ = 1.0
DEFAULT_QPS_TDX = 4.0
MAX_REQ_RETRIES = 5
BACKOFF_BASE = 2.0
BACKOFF_MAX = 60.0
FAIL_STREAK_COOLDOWN = 4
COOLDOWN_SECS = 60.0
MAX_COOLDOWNS = 1
VOL_RATIO_OK = (0.80, 1.20)
MANIFEST_FILE = KLINE_ROOT / "minute_download_manifest.json"

CANONICAL_SCHEMA = {
    "symbol": pl.Utf8,
    "trade_date": pl.Utf8,
    "time": pl.Utf8,
    "datetime_str": pl.Utf8,
    "open": pl.Float64,
    "high": pl.Float64,
    "low": pl.Float64,
    "close": pl.Float64,
    "vol": pl.Float64,
    "amount": pl.Float64,
}


# ------------------------------ 路径与本地状态 ------------------------------

def get_local_data_file(symbol: str, period_name: str) -> Path:
    return KLINE_ROOT / f"period={period_name}" / f"symbol={symbol}" / "data.parquet"


def get_earliest_date(symbol: str, period_name: str) -> str | None:
    """本地最早交易日（无日线参考时的断点续传起点）。"""
    file_path = get_local_data_file(symbol, period_name)
    if not file_path.exists():
        return None
    try:
        df = pl.read_parquet(file_path, columns=["trade_date"])
        return str(df["trade_date"].min())[:10] if df.height > 0 else None
    except Exception:
        return None


def _read_local_days(symbol: str, period_name: str) -> set[str]:
    """本地已有交易日集合（只读 trade_date 列；仅用于收尾报告）。"""
    file_path = get_local_data_file(symbol, period_name)
    if not file_path.exists():
        return set()
    try:
        df = pl.read_parquet(file_path, columns=["trade_date"])
        if df.height == 0:
            return set()
        return {str(x)[:10] for x in df["trade_date"].unique().to_list()}
    except Exception:
        return set()


def _verified_file(symbol: str, period_name: str) -> Path:
    return get_local_data_file(symbol, period_name).parent / "verified_days.json"


def _load_verified(symbol: str, period_name: str) -> set[str]:
    """本脚本以「非截断响应」整体落盘的已过当日集合；文件缺失/损坏返回空集（退化为形态判定，安全）。"""
    fp = _verified_file(symbol, period_name)
    if not fp.exists():
        return set()
    try:
        return {str(x)[:10] for x in json.loads(fp.read_text(encoding="utf-8"))}
    except Exception:
        return set()


def _save_verified(symbol: str, period_name: str, days: set[str]) -> None:
    fp = _verified_file(symbol, period_name)
    fp.parent.mkdir(parents=True, exist_ok=True)
    fp.write_text(json.dumps(sorted(days), ensure_ascii=False), encoding="utf-8")


def _normalize(df: pl.DataFrame) -> pl.DataFrame:
    return df.select([pl.col(c).cast(t) for c, t in CANONICAL_SCHEMA.items()])


_REF_DAILY_CACHE: dict[str, dict[str, float] | None] = {}


def _load_reference_daily(symbol: str) -> dict[str, float] | None:
    """该股票日线 {交易日: vol}（成交量对账与增量边界用；本地日线 vol 单位「股」）。
    借助 src.analysis.price_adjust.load_kline(adjust="none")；不可用时返回 None。"""
    if symbol in _REF_DAILY_CACHE:
        return _REF_DAILY_CACHE[symbol]
    daily = None
    try:
        from src.analysis.price_adjust import load_kline
        df = load_kline(symbol, adjust_type="none")
        if df.height > 0:
            daily = {
                str(t)[:10]: float(v or 0.0)
                for t, v in zip(df["trade_date"].to_list(), df["vol"].to_list())
            }
    except Exception:
        daily = None
    _REF_DAILY_CACHE[symbol] = daily
    return daily


# ------------------------------ 合并落盘 ------------------------------

def merge_to_file(symbol: str, period_name: str, new_df: pl.DataFrame) -> None:
    """幂等并入本地文件（datetime_str 唯一、新值覆盖旧值、区间外历史保留）。
    checkpoint 与最终落盘共用，重复调用无副作用（断点续传的安全性依赖于此）。
    注意：不触碰窗口外的旧行——单位/口径修正后必须 --force 重拉已下载区间。"""
    file_path = get_local_data_file(symbol, period_name)
    file_path.parent.mkdir(parents=True, exist_ok=True)
    new_df = _normalize(new_df)
    if file_path.exists():
        try:
            old_df = _normalize(pl.read_parquet(file_path))
            merged = (
                pl.concat([old_df, new_df])
                .unique(subset=["datetime_str"], keep="last")
                .sort("datetime_str")
            )
        except Exception as e:
            print(f"[{symbol}][{period_name}] [WARN] 旧文件读取失败，以新数据重建（{e}）")
            merged = new_df.sort("datetime_str")
    else:
        merged = new_df.sort("datetime_str")
    merged.write_parquet(file_path)


# ------------------------------ 防封/防限流 ------------------------------

class AntiBanAbort(RuntimeError):
    """触发中止保护：停止整个运行（进度已 checkpoint，冷却/配额重置后重跑即续传）。"""


class AntiBan:
    """① 节流 + ② 退避 + ③ 熔断冷却 + ④ 中止保护。用法：请求前 await throttle()；成功 ok()；失败 await fail()。"""

    def __init__(self, qps: float):
        self.interval = 1.0 / max(qps, 0.1)
        self._last = 0.0
        self.consec_fail = 0
        self.cooldowns = 0

    async def throttle(self) -> None:
        now = time.monotonic()
        wait = (self._last + self.interval) - now
        if wait > 0:
            await asyncio.sleep(wait * uniform(1.0, 1.6))
        self._last = time.monotonic()

    def reset_timer(self) -> None:
        """限流等待后重置节流计时（避免紧接着再等一个 interval）。"""
        self._last = time.monotonic()

    def ok(self) -> None:
        self.consec_fail = 0

    async def fail(self, context: str, nonretry: bool = False) -> None:
        """nonretry=True（鉴权/参数等不可重试错误）→ 直接中止整个运行。"""
        if nonretry:
            raise AntiBanAbort(f"不可重试错误，中止运行：{context}")
        self.consec_fail += 1
        if self.consec_fail >= FAIL_STREAK_COOLDOWN:
            self.cooldowns += 1
            if self.cooldowns > MAX_COOLDOWNS:
                raise AntiBanAbort(
                    f"连续 {FAIL_STREAK_COOLDOWN} 次失败且已冷却 {self.cooldowns - 1} 次仍失败，"
                    f"疑似被封禁/服务异常，中止运行（最后上下文: {context}）。"
                    f"建议：等待 10~30 分钟后重跑（自动续传），或降低 --qps。"
                )
            print(f"[AntiBan] 连续失败 {self.consec_fail} 次（{context}），"
                  f"进入 {COOLDOWN_SECS:.0f}s 冷却（第 {self.cooldowns} 次）…")
            await asyncio.sleep(COOLDOWN_SECS * uniform(1.0, 1.3))
            self.consec_fail = 0
        else:
            backoff = min(BACKOFF_BASE * (2 ** (self.consec_fail - 1)), BACKOFF_MAX)
            print(f"[AntiBan] 请求失败（{context}），退避 {backoff:.0f}s 后重试…")
            await asyncio.sleep(backoff * uniform(0.8, 1.2))
        self._last = time.monotonic()


def _zz_classify(e: Exception) -> tuple[str, float | None]:
    """zzshare 异常分类：(kind, retry_after)。kind ∈ {ratelimit, quota, nonretry, retry}。"""
    name = type(e).__name__
    if name == "ApiRateLimitError":
        if "quota" in str(e).lower():
            return "quota", None             # 日配额用尽：重置前所有请求必失败 → 中止整批，不重试
        ra = getattr(e, "retry_after", None) or getattr(e, "retry_after_seconds", None)
        return "ratelimit", (float(ra) if ra else None)
    if name == "ApiParameterError":
        msg = str(e)
        # 「跨度不得超过 60 个自然日」：窗口划分问题，按窗口失败处理（退避后放弃该窗口，不中止整批）
        if "跨度" in msg or "自然日" in msg:
            return "retry", None
        return "nonretry", None             # 真正的参数错误（代码/格式错）直接中止
    if name in ("ApiAuthError", "ApiBusinessError", "ApiResponseError"):
        return "nonretry", None
    if name == "ApiHTTPError":
        sc = getattr(e, "status_code", None)
        if isinstance(sc, int) and 400 <= sc < 500 and sc != 429:
            return "nonretry", None
        return "retry", None
    if isinstance(e, (TypeError, AttributeError, KeyError)):
        return "nonretry", None
    return "retry", None


# ------------------------------ zzshare 数据源 ------------------------------

def _to_zz_code(symbol: str) -> str:
    """sh600519 → 600519.SH（bj → .BJ）"""
    return f"{symbol[2:]}.{symbol[:2].upper()}"


def _from_zz_code(ts_code: str) -> str:
    """600519.SH → sh600519"""
    head, _, tail = ts_code.partition(".")
    return f"{tail.lower()}{head}"


def _zz_rows_to_df(ts_code: str, df) -> pl.DataFrame:
    """zzshare 返回 → CANONICAL_SCHEMA。trade_time 截断到分钟去重；vol「股」原样入库（与本地日线同口径）。"""
    sym = _from_zz_code(ts_code)
    rows = []
    for t, o, h, l, c, v, a in zip(
        df["trade_time"], df["open"], df["high"], df["low"], df["close"], df["vol"], df["amount"]
    ):
        s = str(t).strip()
        if s.endswith(".0"):
            s = s[:-2]
        # 形如 202509120931 / 20250912093105 / 2025-09-12 09:31:00 → 去非数字取前 12 位，即截断到分钟
        digits = "".join(ch for ch in s if ch.isdigit())[:12]
        if len(digits) < 12:
            digits = (digits + "0000")[:12]
        y, mo, d, hh, mm = int(digits[0:4]), int(digits[4:6]), int(digits[6:8]), int(digits[8:10]), int(digits[10:12])
        trade_date = f"{y:04d}-{mo:02d}-{d:02d}"
        time_s = f"{hh:02d}:{mm:02d}"
        rows.append((sym, trade_date, time_s, f"{trade_date} {time_s}:00",
                     float(o), float(h), float(l), float(c), float(v), float(a)))
    if not rows:
        return pl.DataFrame(schema=list(CANONICAL_SCHEMA.items()))
    out = pl.DataFrame(rows, schema=list(CANONICAL_SCHEMA.items()), orient="row")
    return out.unique(subset=["datetime_str"], keep="last").sort("datetime_str")


def _cal_span(days_per_chunk: int) -> int:
    """无交易日历时的窗口自然日跨度：T 个交易日最多占 T + 2⌊T/5⌋ 个自然日，且 ≤ ZZ_MAX_SPAN_DAYS。"""
    return min(days_per_chunk + 2 * (days_per_chunk // 5), ZZ_MAX_SPAN_DAYS)


def _build_windows(target_days: list[date] | None, cand: list[date],
                   days_per_chunk: int, start_date: date, end_date: date,
                   max_span_days: int = ZZ_MAX_SPAN_DAYS - 1) -> list[tuple[date, date]]:
    """窗口切分，同时满足两条服务端约束：
      ① 每窗口 ≤ days_per_chunk 个交易日（按 cand 计数；cand 为空时由自然日跨度兜底）→ ≤ ZZ_CHUNK_BARS 根
      ② 每窗口 ≤ max_span_days + 1 个自然日（「单次查询跨度 ≤60 自然日」）
    窗口取整天 [00:00:00, 23:59:59]；无需重叠（幂等 merge 去重）。
    相邻窗口尽量首尾相接：夹在两个日线日之间的「日线缺行」日子（实为交易日）也会进入请求范围，
    否则 1m 窗口（紧贴 4 个日线日）会漏掉这些日子，而 5m 大窗口却能带下来，造成「5m 有而 1m 缺」。
    长期停牌（日线日历空洞）会在停牌两侧各产生小窗口——正确性优先，请求数略多属正常。"""
    if target_days is None:
        # 无日线参考且无本地数据：按自然日切满整个区间
        cal_span = _cal_span(days_per_chunk)
        windows: list[tuple[date, date]] = []
        cur = start_date
        while cur <= end_date:
            windows.append((cur, min(cur + timedelta(days=cal_span - 1), end_date)))
            cur = windows[-1][1] + timedelta(days=1)
        return windows

    windows = []
    prev_end: date | None = None
    i = 0
    while i < len(target_days):
        first = last = target_days[i]
        j = i + 1
        while j < len(target_days):
            nxt = target_days[j]
            if (nxt - first).days > max_span_days:
                break
            # 窗口 [first, nxt] 内的交易日数（含已覆盖、无需下载的日子）不得超过 days_per_chunk
            if bisect_right(cand, nxt) - bisect_left(cand, first) > days_per_chunk:
                break
            last = nxt
            j += 1
        w_start = first
        if prev_end is not None and prev_end < first - timedelta(days=1):
            # 与上一窗口首尾相接，同时不突破自然日上限（last - max_span_days ≤ first 恒成立）
            w_start = max(prev_end + timedelta(days=1), last - timedelta(days=max_span_days))
        windows.append((w_start, last))
        prev_end = last
        i = j
    return windows


def _split_range(w0: date, w1: date) -> tuple[tuple[date, date], tuple[date, date]] | None:
    """窗口按自然日中点一分为二；单日不可再分返回 None（单日 1m 最多 240 根，不可能触发截断）。"""
    if w0 >= w1:
        return None
    mid = w0 + (w1 - w0) // 2
    return (w0, mid), (mid + timedelta(days=1), w1)


# ------------------------------ 本地逐日统计（增量判定与 --check 共用） ------------------------------

def _session_idx_expr() -> pl.Expr:
    """bar 标注时间 → 会话分钟序号（end 标注口径：09:31→1 … 11:30→120，13:01→121 … 15:00→240）。"""
    hhmm = (pl.col("time").str.slice(0, 2).cast(pl.Int32) * 60
            + pl.col("time").str.slice(3, 2).cast(pl.Int32))
    return pl.when(hhmm <= 690).then(hhmm - 570).otherwise(120 + hhmm - 780)


def _expected_first(period_name: str, label_shift: int) -> str:
    """正常开盘日的首根标注时间：end 标注 1m=09:31 / 5m=09:35；start 标注均为 09:30。"""
    return "09:30" if label_shift == 0 else ("09:31" if period_name == "1m" else "09:35")


def _period_day_stats(symbol: str, period_name: str) -> tuple[dict[str, dict] | None, int]:
    """每交易日统计 {day: {n, mv, i0, i1, t0, t1}} + 标注约定（1=end 标注, 0=start 标注）。
    文件缺失返回 (None, 1)；文件为空返回 ({}, 1)。"""
    file_path = get_local_data_file(symbol, period_name)
    if not file_path.exists():
        return None, 1
    try:
        df = pl.read_parquet(file_path, columns=["trade_date", "time", "vol"])
    except Exception:
        return None, 1
    if df.height == 0:
        return {}, 1
    mode_t0 = Counter(df.group_by("trade_date").agg(pl.col("time").min())["time"].to_list()).most_common(1)[0][0]
    label_shift = 0 if mode_t0 == "09:30" else 1
    g = (df.with_columns((_session_idx_expr() - label_shift).alias("idx"))
         .group_by("trade_date")
         .agg([pl.len().alias("n"), pl.col("vol").sum().alias("mv"),
               pl.col("idx").min().alias("i0"), pl.col("idx").max().alias("i1"),
               pl.col("time").min().alias("t0"), pl.col("time").max().alias("t1")]))
    stats: dict[str, dict] = {}
    for r in g.iter_rows(named=True):
        stats[str(r["trade_date"])[:10]] = {
            "n": int(r["n"]), "mv": float(r["mv"] or 0.0),
            "i0": int(r["i0"]), "i1": int(r["i1"]),
            "t0": r["t0"], "t1": r["t1"],
        }
    return stats, label_shift


def _day_counts(symbol: str, period_name: str) -> dict[str, int] | None:
    stats, _ = _period_day_stats(symbol, period_name)
    return None if stats is None else {d: s["n"] for d, s in stats.items()}


def _preview(items: list[str], limit: int = 10) -> str:
    s = ", ".join(items[:limit])
    return f"{s} …（共 {len(items)} 项）" if len(items) > limit else s


def _unit_correct(ratio: float) -> tuple[float, bool]:
    if ratio > 50:
        return ratio / 100, True
    if ratio < 0.02:
        return ratio * 100, True
    return ratio, False


def _day_complete(d: str, st: dict, period_name: str, expected_first: str,
                  dv: float | None, today: str) -> tuple[bool, str]:
    """单日「形态/对账」完整性判定（增量跳过用；比 --check 保守）。返回 (是否完整, 不完整原因)。
    当日已收盘（末根 15:00）视为定稿，不再因「当天」而重拉。"""
    if st["n"] == 0:
        return False, "无数据"
    if d > today:
        return False, "未来日期"
    if d == today and st["t1"] < "15:00":
        return False, f"当日未收盘（末根{st['t1']}）"
    if st["t0"] > expected_first:
        return False, f"首根{st['t0']}晚于{expected_first}"
    pmin = 1 if period_name == "1m" else 5
    interior = (st["i1"] - st["i0"]) // pmin + 1 - st["n"]
    if interior > 0:
        return False, f"盘中缺口{interior}根"
    if dv is None or dv <= 0:
        ok = st["t1"] >= "15:00"
        return ok, ("" if ok else f"无日线对照且末根{st['t1']}")
    ratio, _ = _unit_correct(st["mv"] / dv)
    ok = VOL_RATIO_OK[0] <= ratio <= VOL_RATIO_OK[1]
    return ok, "" if ok else f"量比{ratio:.2f}"


def _complete_local_days(symbol: str, period_name: str, daily: dict[str, float] | None
                         ) -> tuple[set[str], set[str], set[str], dict[str, str]]:
    """本地「可跳过下载」的交易日集合。返回 (complete_days, local_days, verified_days, incomplete{日: 原因})。
    complete = verified ∩ local  ∪  {d ∈ local : _day_complete(...)}"""
    stats, label_shift = _period_day_stats(symbol, period_name)
    local_days: set[str] = set(stats) if stats else set()
    verified = _load_verified(symbol, period_name) & local_days
    if not stats:
        return set(), set(), set(), {}
    expected_first = _expected_first(period_name, label_shift)
    today = date.today().isoformat()
    complete: set[str] = set()
    incomplete: dict[str, str] = {}
    for d, st in stats.items():
        if d in verified:
            complete.add(d)
            continue
        ok, reason = _day_complete(d, st, period_name, expected_first, daily.get(d) if daily else None, today)
        if ok:
            complete.add(d)
        else:
            incomplete[d] = reason
    return complete, local_days, verified, incomplete


async def download_zzshare(
    api,
    symbol: str,
    period_name: str,
    start_date: date,
    end_date: date,
    force_update: bool,
    antiban: AntiBan,
) -> dict:
    """zzshare 分块区间下载：增量模式只拉「无数据或不完整」的交易日；每个窗口完成即落盘。
    返回统计 {windows, downloaded, empty, given_up, split[, skipped]}，供 run_download 判定 ok/skipped/partial。"""
    ts_code = _to_zz_code(symbol)
    freq = PERIOD_MAP_ZZ[period_name]
    per_day = NOMINAL_BARS_PER_DAY[period_name]
    days_per_chunk = ZZ_CHUNK_BARS // per_day          # 1m: 4 个交易日；5m: 20 个交易日
    tag = f"[{symbol}][{period_name}][zzshare]"
    print(f"{tag} 目标区间 {start_date} ~ {end_date}（{'全量重拉' if force_update else '增量补全'}）")

    daily = _load_reference_daily(symbol)
    ref_days = None if daily is None else {d for d, v in daily.items() if v > 0}   # --force 也用日线日历切窗
    complete_days, local_days, verified, incomplete = _complete_local_days(symbol, period_name, None if force_update else daily)
    print(f"{tag} 本地 {len(local_days)} 天：可跳过（完整）{len(complete_days)} 天"
          f"（其中非截断窗口整体落盘 {len(verified & local_days)} 天，其余按量对账/形态判定）")
    if incomplete and not force_update:
        print(f"{tag} 本地判为不完整 {len(incomplete)} 天（将重拉）："
              f"{_preview([f'{d}({r})' for d, r in sorted(incomplete.items())])}")

    skipped_stats = {"skipped": True, "windows": 0, "downloaded": 0, "empty": 0, "given_up": 0, "split": 0}
    cand: list[date] = []                 # 区间内全部有成交的交易日（约束窗口内交易日数）
    target_days: list[date] | None
    max_span_days = ZZ_MAX_SPAN_DAYS - 1
    if ref_days:
        s_start, s_end = start_date.isoformat(), end_date.isoformat()
        in_range = {d for d in ref_days if s_start <= d <= s_end}
        # 兄弟周期本地有、日线没有的「完整」交易日（日线缺行的真实交易日）一并纳入日历 → 跨周期差异自愈
        sibling = "5m" if period_name == "1m" else "1m"
        extra = {d for d in _complete_local_days(symbol, sibling, daily)[0] if s_start <= d <= s_end} - in_range
        if extra:
            print(f"{tag} 兄弟周期 {sibling} 另有 {len(extra)} 个日线外完整交易日，纳入本次日历：{_preview(sorted(extra))}")
        cand = [datetime.strptime(d, "%Y-%m-%d").date() for d in sorted(in_range | extra)]
        missing = cand if force_update else [d for d in cand if d.isoformat() not in complete_days]
        if cand and not missing:
            print(f"{tag} 区间内 {len(cand)} 个交易日已全部覆盖且完整，跳过下载（0 次请求）。")
            return skipped_stats
        target_days = missing
        first_ref = min(in_range) if in_range else None
        if first_ref is None:
            print(f"{tag} [WARN] 日线参考在区间内无 vol>0 交易日（上市晚于区间/日线缺失），仅按兄弟周期日历下载")
        elif start_date.isoformat() < first_ref:
            fr = datetime.strptime(first_ref, "%Y-%m-%d").date()
            print(f"{tag} [WARN] 日线参考仅覆盖自 {first_ref}，{start_date} ~ {fr - timedelta(days=1)}"
                  f"（{(fr - start_date).days} 个自然日）不会发起请求；早期分钟历史需先把日线补到该区间，再重跑增量")
    else:
        earliest = get_earliest_date(symbol, period_name)
        if earliest and not force_update:
            le = datetime.strptime(earliest, "%Y-%m-%d").date()
            if start_date < le:
                start_date = le
                print(f"{tag} 无日线参考，按本地最早日 {le} 断点续传")
        target_days = None
        if local_days and not force_update:
            # 无日线参考：只能发现「本地有行但形态不完整」的日子；整日缺口无法发现（无日历）
            inc = sorted(d for d in local_days if d not in complete_days)
            if not inc:
                print(f"{tag} 无日线参考；本地 {len(local_days)} 天形态均完整，跳过下载"
                      f"（无日线无法发现整日缺口；全量核对请用 --force）。")
                return skipped_stats
            target_days = [datetime.strptime(d, "%Y-%m-%d").date() for d in inc]
            max_span_days = _cal_span(days_per_chunk) - 1
            print(f"{tag} 无日线参考；本地 {len(local_days)} 天中 {len(inc)} 天形态不完整，按日重拉")
    s_start, s_end = start_date.isoformat(), end_date.isoformat()

    windows = _build_windows(target_days, cand, days_per_chunk, start_date, end_date, max_span_days)
    print(f"{tag} 待下载交易日 {len(target_days) if target_days is not None else '（无日线参考，按窗口）'} 个，"
          f"分 {len(windows)} 个窗口（每窗口 ≤{days_per_chunk} 个交易日 / ≤{max_span_days + 1} 自然日）")

    # —— 逐窗口下载：队列 + 截断拆分 ——
    # 服务端只返回最新 1000 根：日线缺行使窗口内交易日被少算时，实际根数 >1000 → 最早的根被丢弃。
    # 处置：返回 ≥ZZ_SERVER_MAX_BARS 根即视为截断签名 → 丢弃本次响应、窗口一分为二重拉（递归直到不再截断）。
    # 非截断响应中已过当日的交易日记入 verified_days.json，之后增量直接跳过。
    covered: set[str] = set(local_days)
    n_dl = n_empty = n_giveup = n_split = 0
    verified_dirty = False
    today = date.today().isoformat()
    queue: deque[tuple[date, date]] = deque(windows)
    n_total, n_done = len(queue), 0
    try:
        while queue:
            w0, w1 = queue.popleft()
            n_done += 1
            await antiban.throttle()
            retries = 0
            df = None
            while True:
                try:
                    df = api.stk_mins(ts_code=ts_code, freq=freq,
                                      start_time=f"{w0.isoformat()} 00:00:00",
                                      end_time=f"{w1.isoformat()} 23:59:59")
                    antiban.ok()
                    break
                except Exception as e:
                    kind, ra = _zz_classify(e)
                    if kind == "quota":
                        raise AntiBanAbort(
                            f"zzshare 日配额用尽：{e}\n"
                            f"  进度已 checkpoint，北京时间 00:00 配额重置后重跑同一命令自动续传。"
                            f"参考：全史 1m ≈ 975 窗口/只、5m ≈ 195 窗口/只；7000 次/日 ≈ 6 只/日（1m+5m）。"
                        )
                    retries += 1
                    if kind == "nonretry":
                        raise AntiBanAbort(f"zzshare 不可重试错误：{type(e).__name__}: {e}")
                    if retries > MAX_REQ_RETRIES:
                        break
                    if kind == "ratelimit":
                        wait = ra or 60.0
                        print(f"{tag} [限流] 等待 {wait:.0f}s 后重试…")
                        await asyncio.sleep(wait)
                        antiban.reset_timer()
                        await antiban.fail(f"{tag} 窗口 {w0}~{w1} 限流")   # 计入连击：持续 429 → 冷却 → 仍失败则中止
                        continue
                    await antiban.fail(f"{tag} 窗口 {w0}~{w1}: {type(e).__name__}: {e}")
            if df is None:                                   # 连续失败放弃（不是「无数据」）
                n_giveup += 1
                print(f"{tag} [WARN] 窗口 {n_done}/{n_total} {w0}~{w1}：连续失败 {MAX_REQ_RETRIES} 次，放弃（重跑可续传）")
                continue
            if len(df) >= ZZ_SERVER_MAX_BARS:
                # 截断签名：合法窗口最多 ZZ_CHUNK_BARS=960 根，≥1000 说明窗口内含日线外的交易日、头部被服务端丢弃
                parts = _split_range(w0, w1)
                if parts:
                    n_split += 1
                    n_done -= 1
                    n_total += 1
                    print(f"{tag} [截断] 窗口 {w0}~{w1} 返回 {len(df)} 根（窗口内含日线外的交易日），一分为二重拉")
                    queue.extendleft(reversed(parts))
                    continue
                print(f"{tag} [WARN] 单日窗口 {w0}~{w1} 返回 {len(df)} 根，超出单日理论上限，按原样落盘")
            out = _zz_rows_to_df(ts_code, df)
            out = out.filter((pl.col("trade_date") >= w0.isoformat()) & (pl.col("trade_date") <= w1.isoformat()))
            if out.height == 0:
                n_empty += 1
                print(f"{tag} 窗口 {n_done}/{n_total} {w0}~{w1}：无数据")
                continue
            merge_to_file(symbol, period_name, out)
            new_days = set(out["trade_date"].unique().to_list())
            covered |= new_days
            n_dl += 1
            if len(df) < ZZ_SERVER_MAX_BARS:                # 非截断响应：已过当日的交易日整体落盘 → 记入 verified
                settled = {d for d in new_days if d < today} - verified
                if settled:
                    verified |= settled
                    verified_dirty = True
            print(f"{tag} 窗口 {n_done}/{n_total} {w0}~{w1}：{out.height} 根，已落盘（本地共 {len(covered)} 天）")
    finally:
        if verified_dirty:
            _save_verified(symbol, period_name, verified & covered)

    # —— 收尾报告 ——
    stats = {"windows": n_total, "downloaded": n_dl, "empty": n_empty, "given_up": n_giveup, "split": n_split}
    in_range = sorted(d for d in covered if s_start <= d <= s_end)
    if not in_range:
        print(f"{tag} [WARN] 区间内无数据落盘（服务器端可能无该区间历史）")
    else:
        print(f"{tag} 完成：区间覆盖 {in_range[0]} ~ {in_range[-1]}（区间内 {len(in_range)} 天，本地共 {len(covered)} 天）"
              f"；窗口 {n_total}：落盘 {n_dl}、无数据 {n_empty}、放弃 {n_giveup}、拆分重拉 {n_split}")
    return stats


# ------------------------------ tdx 数据源（兜底） ------------------------------

def _bar_date(b) -> date:
    return date(b.year, b.month, b.day)


def _bar_row(symbol: str, b) -> dict:
    return {
        "symbol": symbol,
        "trade_date": f"{b.year:04d}-{b.month:02d}-{b.day:02d}",
        "time": f"{b.hour:02d}:{b.minute:02d}",
        "datetime_str": f"{b.year:04d}-{b.month:02d}-{b.day:02d} {b.hour:02d}:{b.minute:02d}:00",
        "open": float(b.open), "high": float(b.high), "low": float(b.low), "close": float(b.close),
        "vol": float(b.vol), "amount": float(b.amount),
    }


async def download_tdx(
    td,
    symbol: str,
    period_name: str,
    start_date: date,
    end_date: date,
    force_update: bool,
    antiban: AntiBan,
) -> None:
    """通达信翻页下载（自最新向历史翻页，到达 boundary 即停；boundary = 最早的无数据/不完整日）。
    tdx 的全量重拉语义 = 翻页到 start_date，因此 force 时丢弃日线参考与完整性判定。"""
    from pytdxdata import KlinePeriod
    period_enum = KlinePeriod.MIN_1 if period_name == "1m" else KlinePeriod.MIN_5
    PAGE_SIZE = 800
    FLUSH_EVERY_PAGES = 10
    MAX_PAGES = 600
    tag = f"[{symbol}][{period_name}][tdx]"
    print(f"{tag} 目标区间 {start_date} ~ {end_date}（{'全量重拉' if force_update else '增量补全'}）")

    daily = _load_reference_daily(symbol)
    ref_days = None if (force_update or daily is None) else {d for d, v in daily.items() if v > 0}
    complete_days, local_days, _, _ = _complete_local_days(symbol, period_name, None if force_update else daily)
    print(f"{tag} 本地 {len(local_days)} 天：可跳过（完整）{len(complete_days)} 天")
    boundary = start_date
    if not force_update:
        if ref_days:
            s_start, s_end = start_date.isoformat(), end_date.isoformat()
            in_range = {d for d in ref_days if s_start <= d <= s_end}
            sibling = "5m" if period_name == "1m" else "1m"
            extra = {d for d in _complete_local_days(symbol, sibling, daily)[0] if s_start <= d <= s_end} - in_range
            cand = sorted(in_range | extra)
            uncovered = [d for d in cand if d not in complete_days]
            if cand and not uncovered:
                print(f"{tag} 区间内 {len(cand)} 个交易日已全部覆盖且完整，跳过下载（0 次请求）。")
                return
            if uncovered:
                boundary = datetime.strptime(uncovered[0], "%Y-%m-%d").date()
                print(f"{tag} 缺失/不完整 {len(uncovered)} 天，翻页至 {boundary}")
        else:
            earliest = get_earliest_date(symbol, period_name)
            if earliest:
                le = datetime.strptime(earliest, "%Y-%m-%d").date()
                if start_date <= le:
                    boundary = max(start_date, le)
                    print(f"{tag} 无日线参考，按本地最早日 {le} 断点续传")

    page_start, buffered, pages, page_retries, empty_first = 0, [], 0, 0, 0
    aborted = False
    try:
        while True:
            await antiban.throttle()
            try:
                bars = await td.get_bars(symbol, period_enum, start=page_start, count=PAGE_SIZE)
                antiban.ok()
                page_retries = 0
            except Exception as e:
                page_retries += 1
                if page_retries > MAX_REQ_RETRIES:
                    print(f"{tag} [WARN] 同一页连续失败 {MAX_REQ_RETRIES} 次，放弃该周期（重跑可续传）")
                    aborted = True
                    break
                await antiban.fail(f"{tag} page_start={page_start}: {e}")
                continue
            if not bars:
                if page_start == 0 and empty_first < 2:
                    empty_first += 1
                    print(f"{tag} [WARN] 首屏返回为空，疑似限流/断连，退避后重试")
                    await antiban.fail(f"{tag} 首屏空返回")
                    continue
                break
            pages += 1
            page_old = min(_bar_date(b) for b in bars)
            buffered.extend(_bar_row(symbol, b) for b in bars
                            if start_date <= _bar_date(b) <= end_date)
            if pages % FLUSH_EVERY_PAGES == 0 and buffered:
                merge_to_file(symbol, period_name, pl.DataFrame(buffered, schema=list(CANONICAL_SCHEMA.items())))
                buffered = []
            if pages % 20 == 0:
                print(f"{tag} 已翻页 {pages} 页，到达 {page_old}")
            if page_old <= boundary:
                break
            if pages >= MAX_PAGES:
                print(f"{tag} [WARN] 达到翻页安全上限 {MAX_PAGES}，停止")
                break
            page_start += PAGE_SIZE
    finally:
        if buffered:
            merge_to_file(symbol, period_name, pl.DataFrame(buffered, schema=list(CANONICAL_SCHEMA.items())))

    if aborted:
        return
    if pages == 0:
        print(f"{tag} 未获取到新数据")
        return
    days = _read_local_days(symbol, period_name)
    s_start, s_end = start_date.isoformat(), end_date.isoformat()
    in_range = sorted(d for d in days if s_start <= d <= s_end)
    if not in_range:
        print(f"{tag} [WARN] 区间内无数据落盘")
        return
    print(f"{tag} 完成：翻页 {pages} 次，区间覆盖 {in_range[0]} ~ {in_range[-1]}（区间内 {len(in_range)} 天）")
    if in_range[0] > s_start:
        print(f"{tag} [WARN] 最早仅到 {in_range[0]}（{period_name} 服务器端历史深度有限，属正常现象）")


# ------------------------------ 完整性检查 ------------------------------

def _check_period(symbol: str, period_name: str, daily: dict[str, float] | None,
                  start_date: date | None = None, end_date: date | None = None) -> bool:
    """单周期完整性检查：成交量对账为主判据，根数形态为无日线时的保守回退。
    给定 start/end 时只检查该区间（文件其余部分不参与判定）。"""
    tag = f"[{symbol}][{period_name}]"
    pmin = 1 if period_name == "1m" else 5
    stats, label_shift = _period_day_stats(symbol, period_name)
    if stats is None:
        print(f"{tag} 文件缺失 → 判定：不完整")
        return False
    if start_date is not None and end_date is not None:
        s_start, s_end = start_date.isoformat(), end_date.isoformat()
        stats = {d: s for d, s in stats.items() if s_start <= d <= s_end}
        if not stats:
            print(f"{tag} 区间 {s_start} ~ {s_end} 内无本地分钟数据 → 判定：不完整")
            return False
    if not stats:
        print(f"{tag} 文件为空 → 判定：不完整")
        return False
    days = sorted(stats)
    expected_first = _expected_first(period_name, label_shift)
    ok = True
    print(f"{tag} 区间 {days[0]} ~ {days[-1]}，{len(days)} 天，共 {sum(s['n'] for s in stats.values())} 根"
          f"（参考满日根数 {NOMINAL_BARS_PER_DAY[period_name]}）")

    incomplete: list[str] = []
    special_ok: list[str] = []
    warns: list[str] = []
    for d in days:
        st = stats[d]
        n, mv = st["n"], st["mv"]
        span_bars = (st["i1"] - st["i0"]) // pmin + 1
        interior = span_bars - n
        truncated = st["t1"] < "15:00"
        head_late = st["t0"] > expected_first
        dv = daily.get(d) if daily else None
        if dv is not None:
            if dv <= 0:
                if n > 0:
                    warns.append(f"{d}(停牌日却有 {n} 根)")
                continue
            if n == 0:
                incomplete.append(f"{d}(无数据)")
                continue
            ratio, corrected = _unit_correct(mv / dv)
            if corrected:
                warns.append(f"{d}(成交量单位已自动折算)")
            if VOL_RATIO_OK[0] <= ratio <= VOL_RATIO_OK[1]:
                if interior > 0 and (truncated or head_late):
                    special_ok.append(f"{d}(盘中暂停/提前收市,首根{st['t0']},末根{st['t1']})")
                elif interior > 0:
                    special_ok.append(f"{d}(盘中临停/熔断暂停)")
                elif truncated or head_late:
                    special_ok.append(f"{d}(半天停牌/提前收市,首根{st['t0']},末根{st['t1']})")
                continue
            reason = f"{d}(量比{ratio:.2f}"
            if interior > 0:
                reason += f",盘中缺口{interior}根"
            if truncated:
                reason += f",截至于{st['t1']}"
            elif head_late:
                reason += f",首根{st['t0']}晚于{expected_first}"     # 常见于「窗口头部被截断」或复牌晚开
            incomplete.append(reason + ")")
        else:
            if interior > 0:
                incomplete.append(f"{d}(盘中缺口{interior}根,无日线对照)")
            elif truncated:
                warns.append(f"{d}(截断于{st['t1']},无日线无法区分停牌/缺失)")
            elif head_late:
                warns.append(f"{d}(首根{st['t0']}晚于{expected_first},无日线无法区分停牌/缺失)")

    if daily:
        ref_days = {d for d, v in daily.items() if v > 0}
        lo, hi = days[0], days[-1]
        missing = sorted(d for d in ref_days if lo <= d <= hi and d not in stats)
        if missing:
            ok = False
            print(f"{tag} 缺失交易日 {len(missing)} 天：{_preview(missing)}")
        else:
            print(f"{tag} 区间内交易日无缺失（对比日线，停牌日已排除）")
        not_in_daily = sorted(d for d in days if d not in daily)
        if not_in_daily:
            warns.append(f"分钟有而日线无 {len(not_in_daily)} 天（日线缺行，多为停牌/复牌边缘日）："
                         f"{_preview(not_in_daily)}")
        yesterday = date.today().isoformat()
        tail_hi = min(end_date.isoformat(), yesterday) if end_date is not None else yesterday
        tail = sorted(d for d in ref_days if hi < d <= tail_hi)
        if tail:
            warns.append(f"尾部未覆盖至最新（{tail[0]} 起共 {len(tail)} 个交易日，如需补齐请重跑增量）")
    else:
        print(f"{tag} 无日线参考，按根数形态保守判定（停牌/熔断日可能被误判为截断）")

    print(f"{tag} 正常 {len(days) - len(special_ok) - len(incomplete)} 天；"
          f"特殊但完整（半天停牌/熔断/临停，量对账通过）{len(special_ok)} 天")
    if special_ok:
        print(f"{tag}   特殊完整日示例：{_preview(special_ok)}")
    if incomplete:
        ok = False
        print(f"{tag} 判定不完整 {len(incomplete)} 天（疑似缺失，增量重跑可自动修复；仍不行则 --force）：")
        print(f"{tag}   {_preview(incomplete)}")
    for w in warns:
        print(f"{tag} [提示] {w}")
    print(f"{tag} 判定：{'完整' if ok else '不完整'}")
    return ok


def _cross_check(symbol: str) -> bool:
    d1 = _day_counts(symbol, "1m")
    d5 = _day_counts(symbol, "5m")
    if not d1 or not d5:
        print(f"[{symbol}] 跨周期对比跳过（存在缺失/空文件的周期）")
        return True
    s1, s5 = set(d1), set(d5)
    lo, hi = max(min(s1), min(s5)), min(max(s1), max(s5))
    only5 = sorted(d for d in s5 if lo <= d <= hi and d not in s1)
    only1 = sorted(d for d in s1 if lo <= d <= hi and d not in s5)
    ok = True
    if only5:
        ok = False
        print(f"[{symbol}] 5m 有而 1m 缺的交易日 {len(only5)} 天：{_preview(only5)}")
    if only1:
        ok = False
        print(f"[{symbol}] 1m 有而 5m 缺的交易日 {len(only1)} 天：{_preview(only1)}")
    if ok:
        print(f"[{symbol}] 1m/5m 跨周期交易日一致")
    return ok


def run_check(symbols: list[str], periods: tuple[str, ...],
              start_date: date | None = None, end_date: date | None = None) -> bool:
    """多股完整性检查：只检查指定周期（及可选日期段）；1m/5m 都在时附带跨周期对比。"""
    all_ok = True
    for sym in symbols:
        print(f"\n===== {sym} 完整性检查 =====")
        daily = _load_reference_daily(sym)
        if daily is None:
            print(f"[{sym}] [WARN] 日线不可用，退化为根数形态判定（建议在 backend 环境下运行）")
        else:
            rd = sorted(d for d, v in daily.items() if v > 0)
            if rd:
                gap = (f"；请求起点 {start_date} 早于日线起点，{start_date} ~ "
                       f"{date.fromisoformat(rd[0]) - timedelta(days=1)} 的分钟未请求（需先补日线）"
                       if start_date is not None and start_date.isoformat() < rd[0] else "")
                print(f"[{sym}] 日线参考（vol>0）：{rd[0]} ~ {rd[-1]}，{len(rd)} 个交易日{gap}")
        for p in periods:
            all_ok &= _check_period(sym, p, daily, start_date, end_date)
        if set(periods) == {"1m", "5m"}:
            all_ok &= _cross_check(sym)
    return all_ok


# ------------------------------ CLI ------------------------------

def _parse_symbols(raw: str) -> list[str]:
    """'sh600519, 000001, 600519.SH' → ['sh600519', 'sz000001', 'sh600519']；裸代码自动补前缀。"""
    out: list[str] = []
    for s in raw.split(","):
        s = s.strip().lower()
        if not s:
            continue
        if "." in s:                                   # 600519.sh → sh600519
            head, _, tail = s.partition(".")
            s = f"{tail}{head}"
        if not s.startswith(("sh", "sz", "bj")):
            if s.startswith(("4", "8")):
                s = f"bj{s}"
            elif s.startswith(("6", "9")):
                s = f"sh{s}"
            else:
                s = f"sz{s}"
        if s not in out:
            out.append(s)
    return out


def _read_symbols_file(path: str) -> list[str]:
    """清单文件：每行一个代码（也接受逗号分隔），支持 # 注释与空行。"""
    out: list[str] = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            for s in _parse_symbols(line):
                if s not in out:
                    out.append(s)
    return out


def _parse_periods(raw: str) -> list[str]:
    out = []
    for p in raw.split(","):
        p = p.strip()
        if not p:
            continue
        if p not in PERIOD_MAP_ZZ:
            raise SystemExit(f"不支持的下载周期 {p}（原生仅支持 1m/5m；派生周期由 K 线切换时合成）")
        if p not in out:
            out.append(p)
    if not out:
        raise SystemExit("--period 至少指定一个周期（1m/5m）")
    return out


def _build_zz_api() -> tuple[object, bool]:
    """构造 zzshare 客户端。Token 来自 config.ZZSHARE_SECRET_KEY；未配置/为空时按「无 Token」构造——
    照常可下载，只是配额更小（配额用尽整批中止，次日重跑同一命令续传）。
    按 SDK 版本自适应构造参数（旧版不支持 timeout/retries 时降级）；SDK 内部重试关闭（max_retries=0），
    重试/退避统一由 AntiBan 管理。返回 (api, has_token)。"""
    try:
        from zzshare.client import DataApi
    except ImportError:
        raise SystemExit("缺少依赖：请先 pip install zzshare pandas")
    token = (ZZSHARE_SECRET_KEY or "").strip() or None
    if not token:
        print("[WARN] 未配置 config.ZZSHARE_SECRET_KEY：按无 Token 模式下载，配额较小（用量大时建议配置）")
    candidates = []
    if token:
        candidates.append(dict(token=token, timeout=(5, 30), max_retries=0, backoff_factor=1, max_backoff=15))
    candidates.append(dict(token=token))          # 无 Token 时等价于 DataApi(token=None)
    for kwargs in candidates:
        try:
            return DataApi(**kwargs), bool(token)
        except TypeError:
            continue
    raise SystemExit("zzshare DataApi 构造失败：请检查 zzshare 版本/安装")


async def run_download(
    symbols: list[str],
    periods: list[str],
    source: str,
    start_date: date,
    end_date: date,
    force: bool,
    qps: float,
) -> int:
    """批量下载：按股票/周期隔离异常，失败只记录并继续；AntiBanAbort（防封熔断/日配额用尽/不可重试）整批中止。
    Ctrl+C：被中断的项记为 interrupted，进度已 checkpoint（每个窗口落盘），重跑同一命令自动续传。
    结束时写 manifest。退出码：0 全部成功 / 2 部分失败或中止。"""
    antiban = AntiBan(qps)
    manifest: dict = {
        "source": source,
        "periods": periods,
        "start": start_date.isoformat(),
        "end": end_date.isoformat(),
        "force": force,
        "qps": qps,
        "started_at": datetime.now().isoformat(timespec="seconds"),
        "symbols": {},
    }
    failures: list[str] = []
    partials: list[str] = []
    completed = 0
    current: tuple[str, str] | None = None     # 正在处理的 (symbol, period)，中断时用于记录
    interrupted = False

    def _record(sym: str, p: str, status: str, **extra) -> None:
        manifest["symbols"].setdefault(sym, {})[p] = {"status": status, **extra}

    def _status(stats: dict | None) -> str:
        if not stats:
            return "ok"
        if stats.get("skipped"):
            return "skipped"
        return "partial" if stats.get("given_up") else "ok"

    try:
        if source == "zzshare":
            api, has_token = _build_zz_api()
            manifest["zzshare_token"] = "configured" if has_token else "none"

            for sym in symbols:
                for p in periods:
                    current = (sym, p)
                    try:
                        stats = await download_zzshare(api, sym, p, start_date, end_date, force, antiban)
                        completed += 1
                        st = _status(stats)
                        _record(sym, p, st, **(stats or {}))
                        if st == "partial":
                            partials.append(f"{sym}/{p}: {stats['given_up']} 个窗口放弃（重跑可续传）")
                    except AntiBanAbort:
                        raise
                    except Exception as e:
                        err = f"{type(e).__name__}: {e}"
                        failures.append(f"{sym}/{p}: {err}")
                        _record(sym, p, "failed", error=err)
                        print(f"[{sym}][{p}] [ERROR] 本项失败，跳到下一项：{err}")
                    current = None
                    await asyncio.sleep(uniform(0.3, 0.8))
                await asyncio.sleep(uniform(1.0, 2.5))
        else:
            from pytdxdata import TdxData
            async with TdxData() as td:
                for sym in symbols:
                    for p in periods:
                        current = (sym, p)
                        try:
                            await download_tdx(td, sym, p, start_date, end_date, force, antiban)
                            completed += 1
                            _record(sym, p, "ok")
                        except AntiBanAbort:
                            raise
                        except Exception as e:
                            err = f"{type(e).__name__}: {e}"
                            failures.append(f"{sym}/{p}: {err}")
                            _record(sym, p, "failed", error=err)
                            print(f"[{sym}][{p}] [ERROR] 本项失败，跳到下一项：{err}")
                        current = None
                        await asyncio.sleep(uniform(0.3, 0.8))
                    await asyncio.sleep(uniform(1.0, 2.5))
    except AntiBanAbort as e:
        print(f"\n[ABORT] {e}")
        failures.append(f"[ABORT] {e}")
        manifest["aborted"] = str(e)
        if current:
            _record(current[0], current[1], "aborted")
    except asyncio.CancelledError:
        # Ctrl+C：记录被中断的项后原样抛出；finally 仍会写 manifest（此处不得 await）
        interrupted = True
        if current:
            _record(current[0], current[1], "interrupted")
        raise
    finally:
        manifest["finished_at"] = datetime.now().isoformat(timespec="seconds")
        manifest["completed"] = completed
        manifest["failures"] = failures
        manifest["partials"] = partials
        MANIFEST_FILE.parent.mkdir(parents=True, exist_ok=True)
        MANIFEST_FILE.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        print("\n===== 批量汇总 =====")
        print(f"完成 {completed} 项；失败 {len(failures)} 项；部分完成 {len(partials)} 项；manifest → {MANIFEST_FILE}")
        for f_ in failures:
            print(f"  ✗ {f_}")
        for p_ in partials:
            print(f"  ~ {p_}")
        if interrupted:
            print("[INTERRUPTED] 用户中断（Ctrl+C）。每个窗口已落盘，重跑同一命令自动续传。")
    return 2 if failures else 0


async def main() -> int:
    parser = argparse.ArgumentParser(description="分钟线下载/校验工具（zzshare 默认，tdx 兜底；支持多只股票/清单文件）")
    parser.add_argument("--symbols", type=str, default=None,
                        help="逗号分隔的股票代码，如 sh600519,sz000001（裸代码自动补前缀）")
    parser.add_argument("--symbols-file", type=str, default=None,
                        help="股票清单文件：每行一个代码，支持 # 注释与空行（与 --symbols 合并去重）")
    parser.add_argument("--source", type=str, default="zzshare", choices=SOURCES,
                        help="数据源：zzshare（默认，历史到 2010）| tdx（仅约 100 交易日）")
    parser.add_argument("--period", type=str, default="1m,5m",
                        help="下载周期，逗号分隔，仅支持 1m/5m，默认两者")
    parser.add_argument("--start", type=str, default=None,
                        help="日期段起始 YYYY-MM-DD（默认：zzshare=2010-01-05，tdx=2024-01-01）")
    parser.add_argument("--end", type=str, default=None,
                        help="日期段结束 YYYY-MM-DD（默认今天；注意是日期段）")
    parser.add_argument("--force", action="store_true",
                        help="全量重拉整个日期段（增量模式只拉无数据/不完整的日子，完整日不发请求）")
    parser.add_argument("--qps", type=float, default=None,
                        help="对行情服务器的持续请求频率上限（默认：zzshare=1.0，tdx=4.0）")
    parser.add_argument("--check", action="store_true",
                        help="只做指定周期（及 --start/--end 区间）的完整性检查（不下载），有问题退出码 1")
    args = parser.parse_args()

    if not args.symbols and not args.symbols_file:
        raise SystemExit("必须提供 --symbols 或 --symbols-file 至少一个")
    symbols = _parse_symbols(args.symbols) if args.symbols else []
    if args.symbols_file:
        for s in _read_symbols_file(args.symbols_file):
            if s not in symbols:
                symbols.append(s)
    if not symbols:
        raise SystemExit("未解析到任何股票代码")
    periods = _parse_periods(args.period)

    try:
        start_default = ZZ_FIRST_DAY if args.source == "zzshare" else date(2024, 1, 1)
        start_date = datetime.strptime(args.start, "%Y-%m-%d").date() if args.start else start_default
        end_str = args.end or date.today().isoformat()
        end_date = datetime.strptime(end_str, "%Y-%m-%d").date()
    except ValueError:
        raise SystemExit("--start/--end 需为 YYYY-MM-DD 格式")
    if end_date < start_date:
        raise SystemExit(f"--end({end_str}) 早于 --start({args.start or start_default})，请检查日期段")
    if args.source == "zzshare" and start_date < ZZ_FIRST_DAY:
        print(f"[WARN] --start 早于 zzshare 实测起点 {ZZ_FIRST_DAY}，更早区间将无数据（可正常忽略）")

    print(f"数据源 {args.source} | 股票 {len(symbols)} 只 | 周期 {'/'.join(periods)} | "
          f"区间 {start_date} ~ {end_date} | {'全量重拉' if args.force else '增量补全（逐日判定，完整日不发请求）'}")

    if args.check:
        return 0 if run_check(symbols, tuple(periods), start_date, end_date) else 1

    qps_default = DEFAULT_QPS_ZZ if args.source == "zzshare" else DEFAULT_QPS_TDX
    qps = max(0.1, min(args.qps if args.qps is not None else qps_default, 20.0))
    return await run_download(symbols, periods, args.source, start_date, end_date, args.force, qps)


if __name__ == "__main__":
    try:
        sys.exit(asyncio.run(main()) or 0)
    except KeyboardInterrupt:
        sys.exit(130)   # Ctrl+C：汇总与 [INTERRUPTED] 已在 run_download 的 finally 中打印，此处静默退出
