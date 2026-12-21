# -*- coding: utf-8 -*-
# ==============================================================================
# 文件名: bulk.py
# 路径: backend/src/ingest/bulk.py
# 功能说明:
# 日线下载 / 完整性检查（pytdxdata）。不复权日线由本模块直接处理；后复权由 history_hfq 以
# adjust=Adjust.HFQ、period=day_hfq 复用本模块的全量 / 补缺 / 尾部函数。
# 证据链：交易日历+ 状态矩阵（BaoStock query_all_stock：存在/停牌）+ 上市/退市日（query_stock_basic）
#   —— 全部是本地文件；没有状态矩阵时按「日历 + 上市日」粗判（停牌日无法区分 → 计入疑似，不判失败）
# 判定口径（check_daily）：
#   缺失 = 状态「正常交易」的交易日无行（头部 = 首行之前，尾部 = 末行之后，中部 = 之间）→ 不完整
#   异常 = OHLC 关系 / 非正价 / 缺值 / 重复日期 / 非交易日有行 / 均价(amount/vol)越出当日高低 → 不完整
#   疑似 = 状态矩阵未覆盖的日历交易日无行（无法区分停牌/缺失）→ 只提示
#   尾部 = 状态矩阵覆盖之后的日历交易日（未验证）→ 进入尾部下载；停牌/退市股不要求尾部
#   全量口径 = meta.full_done 且 fetch_mode=range（full_done_range）。旧翻页版的 full_done 不算：
#   其最早只到 ~2023-08（800 根/页翻页从第 2 页起拿不到数据，静默"完成"），incremental 会自动重抓
# 下载策略：
#   全量（mode=full / --force / 无「区间完成」标记 / 旧翻页版）：get_bars(start_date=上市日，缺省 1990-12-19；
#   不传 end_date → 库内语义 = 取该日之后全部 K 线)，pytdxdata 库内自动分页取齐（concurrency=4 限流）。
#   ※ 不用 start 偏移翻页：文档写「start = 从最早开始的索引」，库 CLI 又说「0 = 最新」，实测 start>=800 起返回空页，
#     翻页在第 1 页后静默结束，本地只剩最新 800 根（≈3.3 年）。count=2400 的更旧版本只到 ~2016-11/12 同理。
#   丢页防护：库内分页失败会「留空」不报错（无 strict 参数）。落盘前用交易日历找连续缺失 ≥ 60 个交易日的区间
#   + 上市日到首行之间的头部，逐段 start_date/end_date 复核补拉（最多 2 轮）；复核仍无返回的多为长期停牌 → 只 WARN。
#   完成后写 meta full_done + fetch_mode=range，再跑即跳过。
#   增量：中部缺口 → get_bars(start_date,end_date) 按区间补拉（库内「贴最新倒推 / 历史中段二分」）；
#   仍为空 → BaoStock 当日 K 线兜底（需 --with-bs 给 session；meta 记 baostock_filled）
#   尾部 → 批量 get_bars(start_date=as_of 回溯)（增量语义，与 start 偏移无关），最后几根覆盖（回刷盘中未定稿 bar）
#   跳过：完整且已到最新定稿交易日 → 0 次请求；full 模式下已完成（range）的直接跳过，尾部落后的转尾部批量
#   频率：单请求节流 --qps-tdx；增量批量 60 只/次、并发 4（复权走 MAC 通道池上限 4）；库内分页/二分的内部请求
#   不受本脚本节流，qps 按内部并发 4 折算（默认 4 qps ≈ 实际 ≤16 req/s 瞬时，仍远低于封禁阈值）
# ==============================================================================
from __future__ import annotations

import asyncio
from datetime import date, datetime, time, timedelta
import polars as pl
from pytdxdata.models import Adjust, KlinePeriod
from src.ingest.antiban import AntiBan, AntiBanAbort, MAX_REQ_RETRIES
from src.ingest.common import (DAY_PERIOD, OHLCV_SCHEMA, BASIC_INFO_FILE, is_index, is_settled, load_meta, now_iso, preview, read_local, save_meta, to_bs_code, write_local)
from src.ingest.stock_status import StatusIndex

PAGE_BARS = 800 # TDX 单页上限（传 start_date 时库内自行分页，此值仅作 count 占位）
INC_MARGIN = 5 # 增量尾部多回溯根数：覆盖盘中下载的当日未定稿 bar
BATCH_SIZE = 60 # 增量批量：每次请求的标的数
BATCH_CONCURRENCY = 4 # 复权走 MAC 通道（mac_pool_cap=4），不复权同样保守
HOLE_RUN = 60 # 连续缺失 ≥ 60 个交易日的区间才复核补拉（更短的可能是停牌；库内一页丢 ≤ 800 根）
HOLE_ROUNDS = 2 # 复核轮数
INDEX_SYMBOLS = ("sh000001", "sz399001", "sz399006", "sh000300", "sh000905", "sh000852")
VWAP_TOL = 0.001 # 均价 = amount/vol 允许越出 [low, high] 的相对容差
ADJ_NAME = {None: "none", Adjust.NONE: "none", Adjust.QFQ: "qfq", Adjust.HFQ: "hfq"}
MAX_BARS = 10_000  # 1990-12-19 至今 ≈ 8800 根；库日线日期二分上界同为 10_000。达到即按截断处理，不标记完成

PAGE_STD = 800        # 标准通道单页上限（库 KLINE_PAGE）
PAGE_MAC = 700        # MAC 通道（复权）单请求上限（库 _BULK_MAX_COUNT）
PAGE_MIN = 100        # 小片续取：标准通道 count<100 会返回空响应（库内 min_page 同值）
MAX_BARS = 12_800     # 16 页 × 800 ≈ 52 年；超过按截断处理，不标记完成


def full_done_range(meta: dict) -> bool:
    """全量完成标记：full_done 且 fetch_mode=paged（一次 count=MAX_BARS，库内分页取齐）。
    旧翻页版的 full_done 不算 —— 其最早只到 ~2023-08，会被当作未完成自动重抓。"""
    return bool(meta.get("full_done")) and meta.get("fetch_mode") == "paged"


def _is_zero_fill(e: Exception) -> bool:
    """服务端对超界偏移回「全零 bar」，库解码时在 datetime(0,0,0) 处抛 ValueError。"""
    return isinstance(e, ValueError) and "year must be" in str(e)


def _history_to_df(bars, sym: str) -> pl.DataFrame:
    """翻页结果 → 按日期排序、同日去重（页边界重叠 / 盘中未定稿 bar 以先取到的为准）。"""
    return _bars_to_df(bars, sym).sort("trade_date").unique(subset=["trade_date"], keep="first", maintain_order=True)


def _page_direction(adjust: Adjust | None, first: list, as_of: str | None) -> bool:
    """True = desc（offset 0 最新，向前翻到上市日；标准/EX 通道）；False = asc（offset 0 最早，向后翻；MAC 复权通道）。
    首页末根贴着 as_of 则按 desc 校正（库内同样实测而非静态假设）。"""
    if first and as_of and _bar_date(first[-1]) >= as_of:
        return True
    return adjust is None


async def _fetch_page(td, antiban: AntiBan, tag: str, sym: str, adjust: Adjust | None, offset: int, count: int) -> list | None:
    """取一页：get_bars(start=offset, count=count)——单页请求，不触发库内分页调度。
    [] = 空 / 超界全零（到头）；None = 连续失败放弃。"""
    retries = 0
    while True:
        await antiban.throttle()
        try:
            bars = await td.get_bars(sym, KlinePeriod.DAY, start=offset, count=count, adjust=adjust)
            antiban.ok()
            return list(bars or [])
        except AntiBanAbort:
            raise
        except Exception as e:
            if _is_zero_fill(e):
                antiban.ok()  # 服务端有应答，只是超界：不算请求失败
                return []
            retries += 1
            await antiban.fail(f"{tag} offset {offset}: {type(e).__name__}: {e}")
            if retries > MAX_REQ_RETRIES:
                print(f"{tag} [WARN] offset {offset} 连续失败 {MAX_REQ_RETRIES} 次，放弃本次请求（重跑续传）")
                return None


async def fetch_history(td, antiban: AntiBan, tag: str, sym: str, adjust: Adjust | None,
                       list_date: str | None, as_of: str | None) -> dict:
    """显式偏移逐页取齐全部历史（一次一页）。只有上一页是满页才申请下一整页，到上市日 / 最新交易日即停。
    短页或全零页之后改用 PAGE_MIN 小片续取到空为止（短页不代表结束；全零页可能是尾页被零填充）。
    返回 {"bars", "pages"(请求数), "complete", "direction", "truncated", "error"}。"""
    page = PAGE_MAC if adjust else PAGE_STD
    stop_date = as_of or date.today().isoformat()
    res = {"bars": [], "pages": 1, "complete": False, "direction": "desc", "truncated": False, "error": None}
    first = await _fetch_page(td, antiban, tag, sym, adjust, 0, page)
    if first is None:
        res["error"] = "请求放弃（重跑续传）"
        return res
    if not first:
        res["complete"] = True  # 无数据：退市 / 服务端无此标的
        return res
    desc = _page_direction(adjust, first, as_of)
    res["direction"] = "desc" if desc else "asc"
    out = list(first)
    d0, d1 = _bar_date(first[0]), _bar_date(first[-1])
    if (desc and list_date and d0 <= list_date) or (not desc and d1 >= stop_date):
        res.update(bars=out, complete=True)  # 不足一页的新股
        return res
    off, step = page, page
    for _ in range(200):  # 请求数硬上限（正常 ≤ 16 页）
        bars = await _fetch_page(td, antiban, tag, sym, adjust, off, step)
        res["pages"] += 1
        if bars is None:
            res.update(bars=out, error="请求放弃（重跑续传）")
            return res
        if not bars:
            if step == page:
                step = PAGE_MIN  # 满页后直接空 / 全零：尾页可能被零填充 → 小片复核
                continue
            res.update(bars=out, complete=True)
            return res
        out.extend(bars)
        d0, d1 = _bar_date(bars[0]), _bar_date(bars[-1])
        if desc and list_date and d0 <= list_date:
            res.update(bars=[b for b in out if _bar_date(b) >= list_date], complete=True)
            return res
        if not desc and d1 >= stop_date:
            res.update(bars=out, complete=True)
            return res
        off += len(bars)
        if len(bars) < step:
            step = PAGE_MIN  # 短页 → 小片续取确认
        if len(out) >= MAX_BARS:
            print(f"{tag} [WARN] 翻页达上限 {MAX_BARS} 根仍未见尾，按截断处理（不标记完成）")
            res.update(bars=out, truncated=True)
            return res
    res.update(bars=out, error="请求数达上限")
    return res


def load_stock_symbols() -> list[str]:
    if not BASIC_INFO_FILE.exists():
        return []
    return sorted(pl.read_parquet(BASIC_INFO_FILE, columns=["symbol"])["symbol"].drop_nulls().to_list())


def _bar_date(b) -> str:
    """SecurityBar 日期：兼容 datetime / trading_date(date 或 YYYYMMDD) / year-month-day 三种形态。"""
    for attr in ("datetime", "trading_date", "date"):
        v = getattr(b, attr, None)
        if v is None:
            continue
        if isinstance(v, datetime):
            return v.date().isoformat()
        if isinstance(v, date):
            return v.isoformat()
        s = str(v)
        if s.isdigit() and len(s) == 8:
            return f"{s[:4]}-{s[4:6]}-{s[6:]}"
        return s[:10]
    return f"{b.year:04d}-{b.month:02d}-{b.day:02d}"


def _bars_to_df(bars, sym: str) -> pl.DataFrame:
    rows = [(getattr(b, "symbol", None) or sym, _bar_date(b), float(b.open), float(b.high), float(b.low), float(b.close), float(b.vol or 0.0), float(b.amount or 0.0)) for b in bars]
    return pl.DataFrame(rows, schema=list(OHLCV_SCHEMA.items()), orient="row")


def _ranges(days: list[str], trading_days: list[str]) -> list[tuple[str, str]]:
    """升序日期列表 → 按交易日历相邻合并为区间"""
    idx = {d: i for i, d in enumerate(trading_days)}
    out: list[tuple[str, str]] = []
    for d in days:
        if out and idx.get(d, -99) == idx.get(out[-1][1], -1) + 1:
            out[-1] = (out[-1][0], d)
        else:
            out.append((d, d))
    return out

# ------------------------------ 单次请求（含重试） ------------------------------
async def _get_bars(td, antiban: AntiBan, tag: str, symbols, count: int, start: int = 0, start_date: datetime | None = None, end_date: datetime | None = None, concurrency: int | None = None, adjust: Adjust | None = None) -> list | None:
    """统一请求入口。symbols 一律传列表（裸 str 会被当作序列逐字符迭代 → 页页全零 / 空）。
    None = 连续失败放弃（不是无数据）。给 start_date 时不传 start/count（互斥，日期优先）。"""
    retries = 0
    while True:
        await antiban.throttle()
        try:
            kw: dict = {"adjust": adjust}
            if start_date is not None:
                kw["start_date"] = start_date
                if end_date is not None:
                    kw["end_date"] = end_date
            else:
                kw.update(start=start, count=count)
            if concurrency is not None:
                kw["concurrency"] = concurrency
            bars = await td.get_bars(symbols, KlinePeriod.DAY, **kw)
            antiban.ok()
            return list(bars or [])
        except AntiBanAbort:
            raise
        except Exception as e:
            if _is_zero_fill(e):
                antiban.ok()  # 服务端有应答，只是超界全零：不算请求失败
                print(f"{tag} [WARN] 库抛出全零 bar（超界页）：{e}")
                return []
            retries += 1
            await antiban.fail(f"{tag} {type(e).__name__}: {e}")  # 可能抛 AntiBanAbort → 整批中止
            if retries > MAX_REQ_RETRIES:
                print(f"{tag} [WARN] 连续失败 {MAX_REQ_RETRIES} 次，放弃本次请求（重跑续传）")
                return None


def _is_zero_fill(e: Exception) -> bool:
    """服务端对超界偏移回「全零 bar」，库解码时在 datetime(0,0,0) 处抛 ValueError。"""
    return isinstance(e, ValueError) and "year must be" in str(e)


async def _get_bars_range(td, antiban: AntiBan, tag: str, sym: str, g0: str, g1: str, adjust: Adjust | None = None) -> list | None:
    """日期区间补拉（缺口 / 复核用；区间短，库内 1~2 页）。符号传列表。"""
    d0, d1 = date.fromisoformat(g0), date.fromisoformat(g1)
    for sd, ed in ((datetime.combine(d0, time.min), datetime.combine(d1, time(23, 59, 59))), (datetime.combine(d0, time.min), None)):
        try:
            return await _get_bars(td, antiban, tag, [sym], PAGE_BARS, start_date=sd, end_date=ed, adjust=adjust)
        except (TypeError, ValueError):
            continue
    return None


async def fetch_history(td, antiban: AntiBan, tag: str, sym: str, adjust: Adjust | None,
                       list_date: str | None, as_of: str | None) -> dict:
    """一次请求取齐全部历史：get_bars([sym], count=MAX_BARS)——与参考实现同一调用形态（序列 + count），
    库按 count 拆页并行取到 min(count, 全部历史)，超出历史的页「留空」不混入数据
    （探针实测：sh600000 count=10000 → 6452 根，1999-11-10 ~ 2026-12-18）。
    返回 {"bars", "pages"(=1), "complete", "truncated", "error"}。"""
    res = {"bars": [], "pages": 1, "complete": False, "truncated": False, "error": None}
    bars = await _get_bars(td, antiban, tag, [sym], MAX_BARS, concurrency=BATCH_CONCURRENCY, adjust=adjust)
    if bars is None:
        res["error"] = "请求放弃（重跑续传）"
    elif bars:
        res.update(bars=bars, complete=len(bars) < MAX_BARS, truncated=len(bars) >= MAX_BARS)
    else:
        print(f"{tag} 无返回：退市 / 服务端无此标的 / 分页全部失败")
    return res


def _history_to_df(bars, sym: str) -> pl.DataFrame:
    """按日期排序、同日去重（页边界重叠 / 盘中未定稿 bar 以先取到的为准）。"""
    return _bars_to_df(bars, sym).sort("trade_date").unique(subset=["trade_date"], keep="first", maintain_order=True)

# ------------------------------ 完整性检查 ------------------------------
def check_daily(sym: str, trading_days: list[str], status: StatusIndex | None, basic: dict, as_of: str) -> dict:
    """见文件头判定口径。返回 need_full / need_tail / missing(中部缺口) / tail / head_missing / unknown / ok 等。"""
    idx_sym = is_index(sym)
    tset = set(trading_days)
    res = {"symbol": sym, "is_index": idx_sym, "rows": 0, "first": None, "last": None, "list_date": None, "missing": [], "head_missing": 0, "tail": [], "tail_verified": True, "unknown": 0, "suspended_rows": [], "anomalies": [], "off_calendar": [], "vwap_bad": [], "dup": 0, "need_full": False, "need_tail": False, "tail_count": 0, "provisional": False, "ok": False, "notes": []}
    meta = load_meta(DAY_PERIOD, sym)
    info = basic.get(sym) or {}
    list_date, out_date = info.get("ipo_date") or None, info.get("out_date") or None
    res["list_date"] = list_date
    end_day = min(as_of, out_date) if out_date else as_of  # 退市股：只要求到退市日
    df = read_local(DAY_PERIOD, sym)
    if df is None or df.height == 0:
        res.update(need_full=True, notes=["无本地数据"])
        if out_date and out_date < as_of:
            res.update(need_full=False, notes=["无本地数据且已退市"], ok=True)
        return res
    dates = df["trade_date"].to_list()
    first, last = dates[0], dates[-1]
    res.update(rows=df.height, first=first, last=last)
    o, h, l, c, v, a = (pl.col(x) for x in ("open", "high", "low", "close", "vol", "amount"))
    bad = df.filter(((h < l) | (o > h) | (o < l) | (c > h) | (c < l)).fill_null(False) | o.is_null() | h.is_null() | l.is_null() | c.is_null() | (o <= 0) | (h <= 0) | (l <= 0) | (c <= 0))
    res["anomalies"] = sorted(bad["trade_date"].to_list())[:200]
    res["dup"] = df.height - df["trade_date"].n_unique()
    res["vwap_bad"] = df.filter((v > 0) & ((a / v > h * (1 + VWAP_TOL)) | (a / v < l * (1 - VWAP_TOL))))["trade_date"].to_list()[:100]
    res["off_calendar"] = [d for d in dates if d not in tset][:50]
    dset = set(dates)
    if idx_sym:
        expected = [d for d in trading_days if d <= end_day]
        lo = first  # 指数：上市日未知，不判定头部
    elif status is not None and status.exists(sym):
        expected = [d for d in status.normal_days(sym) if d <= end_day]
        lo = list_date or expected[0] if expected else first
    else:
        expected = []
        lo = list_date or first
    cov_hi = status.coverage[1] if status and status.coverage[1] else None
    if expected:
        missing = [d for d in expected if d >= lo and d not in dset]
        res["head_missing"] = sum(1 for d in missing if d < first)
        res["missing"] = [d for d in missing if first <= d <= last]
        res["tail"] = [d for d in missing if d > last]
        beyond = [d for d in trading_days if (cov_hi or end_day) < d <= end_day and d not in dset]
        if beyond:
            res["tail"].extend(beyond)
            res["tail_verified"] = False  # 状态矩阵未覆盖的尾部：未验证是否停牌
    if not idx_sym and status is not None:
        cov_lo = status.coverage[0]
        res["unknown"] = sum(1 for d in trading_days if lo <= d < (cov_lo or lo) and d not in dset)
        res["suspended_rows"] = [d for d in dates if status.status_on(sym, d) == 0][:50]
    if res["tail"] and not idx_sym and status is not None:
        st = status.latest_status(sym, as_of)
        if st is not None and st[1] != 1:
            res["tail"] = [d for d in res["tail"] if d <= (cov_hi or "")]
            if not res["tail"]:
                res["notes"].append(f"最新状态 {st[0]} 停牌 → 不要求尾部")
    else:
        # 无状态证据：按日历与上市日粗判（停牌日无法区分 → 计入 unknown，不判失败）
        res["head_missing"] = sum(1 for d in trading_days if list_date and list_date <= d < first) if list_date else 0
        res["unknown"] = sum(1 for d in trading_days if lo <= d <= last and d not in dset)
        res["tail"] = [d for d in trading_days if last < d <= end_day]
        res["tail_verified"] = False
    res["tail_count"] = len(res["tail"])
    today = date.today().isoformat()
    res["provisional"] = (last == today and not is_settled(last)) or (last == as_of and meta.get("settled") != as_of)
    done = full_done_range(meta)
    res["need_full"] = not done and not (
        out_date and out_date < as_of and meta.get("full_done") is None and res["head_missing"] == 0 and res["unknown"] == 0)
    if done and res["head_missing"]:
        res["notes"].append(f"头部缺失 {res['head_missing']} 天，但已取到服务端最早（服务端更早数据缺失；--force 重抓或换源）")
    if meta.get("full_done") and not done:
        res["notes"].append(f"旧翻页版全量（最早 {first}），full / incremental 会自动全量重抓")
    res["need_tail"] = res["tail_count"] > 0 or res["provisional"]
    res["ok"] = (not res["anomalies"] and res["dup"] == 0 and not res["off_calendar"] and not res["vwap_bad"] and not res["missing"] and res["head_missing"] == 0 and res["tail_count"] == 0)
    return res

async def _refill_holes(td, antiban: AntiBan, tag: str, sym: str, df: pl.DataFrame, trading_days: list[str],
                       lower: str | None, as_of: str | None, adjust: Adjust | None) -> tuple[pl.DataFrame, int, int]:
    """库内分页失败会静默留空（不报错）。按交易日历找无行的交易日：
    lower（上市日）到首行之间的头部一律复核；连续缺失 ≥ HOLE_RUN 个交易日的区间复核（更短的可能是停牌）。
    逐段 get_bars(start_date,end_date) 补拉并合并，最多 HOLE_ROUNDS 轮。返回 (df, 补回根数, 复核后仍长的缺口段数)。"""
    def runs_now() -> tuple[list[tuple[str, str]], dict[str, int]]:
        have = set(df["trade_date"].to_list())
        lo = lower or df["trade_date"].min()
        until = max(df["trade_date"].max(), as_of) if as_of else df["trade_date"].max()
        idx = {d: i for i, d in enumerate(trading_days)}
        return _ranges([d for d in trading_days if lo <= d <= until and d not in have], trading_days), idx

    refilled = 0
    for _ in range(HOLE_ROUNDS):
        runs, idx = runs_now()
        first = df["trade_date"].min()
        todo = [(g0, g1) for g0, g1 in runs if g0 < first or idx[g1] - idx[g0] + 1 >= HOLE_RUN]
        if not todo:
            break
        got = False
        for g0, g1 in todo:
            bars = await _get_bars_range(td, antiban, f"{tag}[复核 {g0}~{g1}]", sym, g0, g1, adjust=adjust)
            if not bars:
                continue
            have = set(df["trade_date"].to_list())
            df2 = _bars_to_df(bars, sym).filter((pl.col("trade_date") >= g0) & (pl.col("trade_date") <= g1))
            n_new = df2.filter(~pl.col("trade_date").is_in(list(have))).height if df2.height else 0
            refilled += n_new
            if df2.height:
                df = pl.concat([df, df2]).unique(subset=["trade_date"], keep="last")
                got = got or n_new > 0
        if not got:
            break
    runs, idx = runs_now()
    holes_long = sum(1 for g0, g1 in runs if idx[g1] - idx[g0] + 1 >= HOLE_RUN)
    return df, refilled, holes_long


async def download_full(td, sym: str, antiban: AntiBan, *, period: str = DAY_PERIOD, adjust: Adjust | None = None,
                        force: bool = False, list_date: str | None = None, trading_days: list[str] | None = None,
                        as_of: str | None = None, start_newest: bool = True) -> dict:
    """全量：一次 count=MAX_BARS 请求（fetch_history），库内分页取齐「上市日 → 至今」。
    trading_days 给了才做丢页复核；history_hfq 不传（后复权以原始日线为对照，由 check_hfq 把关）。
    跳过：meta full_done 且 fetch_mode=paged（--force 重抓）。write_local 按 trade_date 合并、新值优先。
    start_newest：兼容 history_hfq.run_hfq 的旧调用，无作用。"""
    tag = f"[{sym}][{period}]"
    adj_name = ADJ_NAME.get(adjust, "none")
    meta = {} if force else load_meta(period, sym)
    if full_done_range(meta) and meta.get("source") == "tdx" and meta.get("adjust", "none") == adj_name:
        return {"status": "ok", "mode": "full", "pages": 0, "bars": 0, "full_done": True, "skipped": True,
                "adjust": adj_name, "note": "已完成（--force 重抓）"}
    st = {"status": "ok", "mode": "full", "pages": 0, "bars": 0, "full_done": False, "skipped": False,
          "adjust": adj_name, "hole_refilled": 0, "holes_long": 0}
    res = await fetch_history(td, antiban, tag, sym, adjust, list_date, as_of)
    if res["error"]:
        st.update(status="partial", error=res["error"])
        return st
    if not res["bars"]:
        st.update(status="failed", error=f"{list_date or '1990-12-19'} 起无返回（退市 / 服务端无数据 / 分页全部失败）")
        return st
    df = _history_to_df(res["bars"], sym)
    write_local(period, sym, df)
    if trading_days:
        try:
            df2, st["hole_refilled"], st["holes_long"] = await _refill_holes(td, antiban, tag, sym, df, trading_days, list_date, as_of, adjust)
            if st["hole_refilled"]:
                write_local(period, sym, df2)
        except AntiBanAbort:
            raise
        except Exception as e:
            print(f"{tag} [WARN] 丢页复核失败（{type(e).__name__}: {e}），已写入的全量数据不受影响")
    oldest, newest = df["trade_date"].min(), df["trade_date"].max()
    patch = {"source": "tdx", "adjust": adj_name, "oldest": oldest, "fetch_mode": "paged",
             "full_done": res["complete"], "updated_at": now_iso()}
    if is_settled(newest):
        patch["settled"] = newest  # 末根已定稿 → 下次 incremental 不再为它回刷
    save_meta(period, sym, patch)
    st.update(bars=df.height, full_done=res["complete"])
    if res["truncated"]:
        st.update(status="partial", error="truncated")
    if st["hole_refilled"]:
        print(f"{tag} [WARN] 库内丢页，按交易日历复核补回 {st['hole_refilled']} 根")
    if st["holes_long"]:
        print(f"{tag} [WARN] 仍有 {st['holes_long']} 段连续缺失 ≥ {HOLE_RUN} 个交易日且复核无返回（长期停牌 / 服务端无数据；check 按状态矩阵核对）")
    if list_date and oldest > list_date:
        print(f"{tag} [WARN] 最早 {oldest} 晚于上市日 {list_date}（服务端未保存更早数据）")
    print(f"{tag} 全量[{adj_name}]：{df.height} 根，{oldest} ~ {newest}（1 次请求，库内分页）")
    return st

async def fill_gap(td, sym: str, g0: str, g1: str, antiban: AntiBan, session=None) -> dict:
    """中部缺口：TDX 日期区间补拉；为空时 BaoStock 当日不复权 K 线兜底（只取 tradestatus=1 的日子；需 --with-bs 给 session）。"""
    tag = f"[{sym}][day]"
    st = {"bars": 0, "baostock_rows": 0, "unresolved": False}
    bars = await _get_bars_range(td, antiban, tag, sym, g0, g1)
    if bars:
        df = _bars_to_df(bars, sym).filter((pl.col("trade_date") >= g0) & (pl.col("trade_date") <= g1))
        if df.height:
            write_local(DAY_PERIOD, sym, df)
            st["bars"] = df.height
    if st["bars"] == 0:
        if session is None:
            st["unresolved"] = True
            return st
        try:
            from src.ingest.antiban import run_blocking
            await antiban.throttle()
            df = await run_blocking(session.query, session.bs.query_history_k_data_plus, to_bs_code(sym), "date,code,open,high,low,close,volume,amount,tradestatus", start_date=g0, end_date=g1, frequency="d", adjustflag="3")
            antiban.ok()
            df = df.filter(pl.col("tradestatus").cast(pl.Utf8) == "1") if df.height else df
            if df.height:
                rows = [(sym, str(d)[:10], float(o), float(h), float(l), float(c), float(v or 0), float(a or 0)) for d, o, h, l, c, v, a in zip(df["date"].to_list(), df["open"].to_list(), df["high"].to_list(), df["low"].to_list(), df["close"].to_list(), df["volume"].to_list(), df["amount"].to_list())]
                if rows:
                    write_local(DAY_PERIOD, sym, pl.DataFrame(rows, schema=list(OHLCV_SCHEMA.items()), orient="row"))
                    st["baostock_rows"] = len(rows)
                    save_meta(DAY_PERIOD, sym, {"baostock_filled": sorted(set(r[1] for r in rows))[-50:]})
        except AntiBanAbort:
            raise
        except Exception as e:
            print(f"{tag} [WARN] BaoStock 缺口兜底失败 {g0}~{g1}: {e}")
    st["unresolved"] = st["bars"] == 0 and st["baostock_rows"] == 0
    return st


async def download_tail_batch(td, items: list[tuple[str, int]], antiban: AntiBan, as_of: str, *, period: str = DAY_PERIOD, adjust: Adjust | None = None) -> dict[str, dict]:
    """批量尾部（增量语义 start_date = as_of 回溯「批内最大尾部交易日数」对应的自然日，取该日之后的全部 K 线）。
    与 start 偏移语义无关；直接覆盖合并，定稿后写 meta.settled。"""
    out: dict[str, dict] = {}
    adj_name = ADJ_NAME.get(adjust, "none")
    for i in range(0, len(items), BATCH_SIZE):
        batch = items[i:i + BATCH_SIZE]
        syms = [s for s, _ in batch]
        cal_days = int(max(c for _, c in batch) * 1.5) + 2 * INC_MARGIN + 10
        start_dt = datetime.combine(date.fromisoformat(as_of) - timedelta(days=cal_days), time.min)
        bars = await _get_bars(td, antiban, f"[batch {i // BATCH_SIZE}][{adj_name}]", syms, PAGE_BARS, start_date=start_dt, concurrency=BATCH_CONCURRENCY, adjust=adjust)
        if bars is None:
            for s in syms:
                out[s] = {"status": "partial", "error": "批量请求放弃"}
            continue
        got: dict[str, list] = {}
        for b in bars:
            got.setdefault(getattr(b, "symbol", None) or "", []).append(b)
        for s in syms:
            blist = got.get(s) or got.get(s[2:]) or []
            if not blist:
                out[s] = {"status": "ok", "tail_bars": 0, "note": "无返回（停牌/退市/服务端无数据）"}
                continue
            df = _bars_to_df(blist, s)
            write_local(period, s, df)
            last = df["trade_date"].max()
            patch = {"source": "tdx", "adjust": adj_name, "updated_at": now_iso()}
            if last == as_of and is_settled(as_of):
                patch["settled"] = as_of
            save_meta(period, s, patch)
            out[s] = {"status": "ok", "tail_bars": df.height, "last": last}
        await asyncio.sleep(0.3)
    return out


async def run_daily(symbols: list[str], mode: str, force_symbols: list[str], td, antiban: AntiBan, trading_days: list[str],
                    status: StatusIndex | None, basic: dict, as_of: str, session=None) -> dict[str, dict]:
    """下载总控：全量（force / 无「区间完成」标记 / 旧翻页版）→ 中部缺口 → 尾部批量；单只失败只记录不中止。
    full 模式下已完成全量（跳过）但尾部落后的，转交尾部批量，保证 full 之后数据到最新定稿交易日。"""
    force_set, want_full = set(force_symbols), mode == "full"
    out: dict[str, dict] = {}
    todo_full, todo_gaps, todo_tail, planned = [], [], [], {}
    for sym in symbols:
        try:
            chk = check_daily(sym, trading_days, status, basic, as_of)
        except Exception as e:
            out[sym] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}
            continue
        if want_full or sym in force_set or chk["need_full"]:
            todo_full.append(sym)
            planned[sym] = chk
        else:
            if chk["missing"]:
                todo_gaps.append((sym, _ranges(chk["missing"], trading_days)))
            if chk["need_tail"]:
                todo_tail.append((sym, chk["tail_count"]))
            if not chk["missing"] and not chk["need_tail"]:
                out[sym] = {"status": "skipped", "rows": chk["rows"], "last": chk["last"], "ok": chk["ok"], "unknown": chk["unknown"], "suspended_rows": len(chk["suspended_rows"]), "notes": chk["notes"]}
    print(f"[daily] 股票 {len(symbols)}：全量 {len(todo_full)}、缺口 {len(todo_gaps)}、尾部 {len(todo_tail)}、跳过 {sum(1 for v in out.values() if v.get('status') == 'skipped')}")
    for sym in todo_full:
        try:
            st = await download_full(td, sym, antiban, force=(sym in force_set), list_date=(basic.get(sym) or {}).get("ipo_date"), trading_days=trading_days, as_of=as_of)
            out[sym] = st
            if st.get("status") != "ok":
                print(f"[{sym}] {st.get('status')}：{st.get('error', '')}")

            if st.get("skipped") and planned[sym]["need_tail"]:
                todo_tail.append((sym, planned[sym]["tail_count"])) # 已完成全量但尾部落后 → 交给尾部批量
        except AntiBanAbort:
            raise
        except Exception as e:
            out[sym] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}
    for sym, gaps in todo_gaps:
        agg = {"status": "ok", "mode": "incremental", "gaps": len(gaps), "bars": 0, "baostock_rows": 0, "unresolved": []}
        try:
            for g0, g1 in gaps:
                r = await fill_gap(td, sym, g0, g1, antiban, session)
                agg["bars"] += r["bars"]
                agg["baostock_rows"] += r["baostock_rows"]
                if r["unresolved"]:
                    agg["unresolved"].append(f"{g0}~{g1}")
            if agg["unresolved"]:
                agg["status"] = "partial"
            out[sym] = agg
        except AntiBanAbort:
            raise
        except Exception as e:
            out[sym] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}
    if todo_tail:
        try:
            res = await download_tail_batch(td, todo_tail, antiban, as_of)
            for sym, r in res.items():
                if sym in out and out[sym].get("status") == "ok" and out[sym].get("mode") == "incremental":
                    out[sym]["tail_bars"] = r.get("tail_bars", 0)
                else:
                    out[sym] = r
        except AntiBanAbort:
            raise
        except Exception as e:
            for sym, _ in todo_tail:
                out.setdefault(sym, {"status": "failed", "error": f"{type(e).__name__}: {e}"})
    return out


def run_check(symbols: list[str], trading_days: list[str], status: StatusIndex | None, basic: dict, as_of: str, full_report: bool = False) -> tuple[bool, dict[str, dict]]:
    """只读检查；返回 (全部完整, 结果)。"""
    all_ok, results = True, {}
    for sym in symbols:
        try:
            chk = check_daily(sym, trading_days, status, basic, as_of)
        except Exception as e:
            chk = {"ok": False, "error": f"{type(e).__name__}: {e}", "rows": 0, "missing": [], "tail": [], "head_missing": 0, "unknown": 0, "anomalies": [], "off_calendar": [], "vwap_bad": [], "suspended_rows": [], "notes": [], "first": None, "last": None, "tail_verified": True, "list_date": None}
        results[sym] = chk
        all_ok &= chk["ok"]
        verdict = "完整" if chk["ok"] else "不完整"
        print(f"[{sym}] {chk['rows']} 行 {chk.get('first') or '-'} ~ {chk.get('last') or '-'}（上市 {chk.get('list_date') or '?'}）" f" | 头部缺失 {chk['head_missing']}、中部缺失 {len(chk['missing'])}、尾部 {len(chk['tail'])}" f"{'(未验证)' if not chk.get('tail_verified', True) else ''}、疑似 {chk['unknown']}、停牌日有行 {len(chk['suspended_rows'])}" f" | 异常 {len(chk['anomalies'])}、非交易日有行 {len(chk['off_calendar'])}、均价越界 {len(chk['vwap_bad'])} → {verdict}")
        items = ([f"{d}(缺失)" for d in chk["missing"]] + [f"{d}(尾部)" for d in chk["tail"]] + [f"{d}(异常)" for d in chk["anomalies"]] + [f"{d}(非交易日)" for d in chk["off_calendar"]] + [f"{d}(均价越界)" for d in chk["vwap_bad"]])
        if items:
            print(f" {', '.join(map(str, items)) if full_report else preview(items)}")
        for n in chk.get("notes", []):
            print(f" [提示] {n}")
        if chk.get("error"):
            print(f" [ERROR] {chk['error']}")
    return all_ok, results
