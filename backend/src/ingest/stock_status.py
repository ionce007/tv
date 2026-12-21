# -*- coding: utf-8 -*-
# ==============================================================================
# 文件名: stock_status.py
# 路径: backend/src/ingest/stock_status.py
# 功能说明:
# BaoStock 两类参考数据（均为「证据」，不是行情本身）：
# ① 状态矩阵：对每个交易日调用 query_all_stock(day) → 该日全部证券 code / tradeStatus(1 正常交易 0 停牌) / code_name，
# 落 kline/calendar/status/date=YYYY-MM-DD/data.parquet（一天一文件；文件存在即跳过 → 断点续传）。
# 用途：下载决策（最新交易日「存在且正常交易」才需要尾部更新）+ 完整性判定（正常交易日无行 = 缺失）。
# BaoStock 返回空（非交易日 / 当日数据未就绪）→ 不写文件，下次运行再查。
# ② 上市信息：query_stock_basic()（1 次请求全市场：ipoDate/outDate/type/status）→ stock_basic_baostock.parquet
# 用途：头部完整性（首行应 ≤ 上市日）、退市股不再要求尾部
# 会话：bs.login()/logout()，查询失败自动重登重试；登录后长时间无操作会超时，由重试覆盖
#
# 进度输出（本次新增）：
#   - collect_status：逐日进度条（写/跳过/空/失败 四类计数 + 当前日期 + ETA），每秒最多刷新一次
#   - rebuild_status_index：读文件阶段用进度条，合并阶段用心跳
#   - 两者互斥：进度条用 \r 原地刷新，期间不能有其它 print
# ==============================================================================
from __future__ import annotations

import asyncio
import json
import time
from datetime import datetime, timedelta
import threading

import polars as pl

from src.ingest.antiban import AntiBan, AntiBanAbort, run_blocking
from src.ingest.common import (
    STATUS_DIR, STATUS_INDEX_FILE, STATUS_INDEX_META, STOCK_BASIC_FILE, preview, write_json
)
from src.ingest.progress import Heartbeat, Progress

STATUS_SCHEMA = {"trade_date": pl.Utf8, "symbol": pl.Utf8, "code_name": pl.Utf8, "status": pl.Int8}
BASIC_SCHEMA = {"symbol": pl.Utf8, "name": pl.Utf8, "ipo_date": pl.Utf8, "out_date": pl.Utf8, "type": pl.Int8, "status": pl.Int8}

_STOP = threading.Event()      # 置位后：重试休眠立即中断，不再发起新查询

def request_stop() -> None:
    _STOP.set()

class BaoStockSession:
    """同步会话；query() 失败自动重登重试，返回 polars DataFrame（查询成功但无数据 → 空 DataFrame）"""

    def __init__(self):
        try:
            import baostock as bs
        except ImportError:
            raise SystemExit("缺少依赖：pip install baostock")
        self.bs = bs
        self._logged_in = False

    def login(self) -> None:
        lg = self.bs.login()
        if getattr(lg, "error_code", "1") != "0":
            raise RuntimeError(f"BaoStock 登录失败：{getattr(lg, 'error_msg', lg)}")
        self._logged_in = True

    def logout(self) -> None:
        try:
            if self._logged_in:
                self.bs.logout()
        finally:
            self._logged_in = False

    def query(self, fn, *args, retries: int = 3, **kw) -> pl.DataFrame:
        last: Exception | None = None
        for attempt in range(retries + 1):
            try:
                if not self._logged_in:
                    self.login()
                rs = fn(*args, **kw)
                code = str(getattr(rs, "error_code", "0"))
                if code != "0":
                    raise RuntimeError(f"BaoStock {getattr(rs, 'error_msg', '')} (code={code})")
                pdf = rs.get_data()
                return pl.from_pandas(pdf) if pdf is not None else pl.DataFrame()
            except Exception as e:  # 含「登录超时/网络断开」→ 重登后重试
                last = e
                self._logged_in = False
                try:
                    self.bs.logout()
                except Exception:
                    pass
                if attempt < retries:
                    if _STOP.wait(1.5 * (attempt + 1)):      # 可被 Ctrl+C 打断的 sleep
                        raise RuntimeError("用户中断，放弃重试") from last

        raise RuntimeError(f"BaoStock 查询失败：{last}")


async def bs_query(session: BaoStockSession, antiban: AntiBan, fn, *args, **kw) -> pl.DataFrame:
    """节流 + 线程执行 + 失败计入 AntiBan（连续失败 → 冷却/中止）"""
    await antiban.throttle()
    try:
        df = await run_blocking(session.query, fn, *args, **kw)
        antiban.ok()
        return df
    except AntiBanAbort:
        raise
    except Exception as e:
        await antiban.fail(f"BaoStock {getattr(fn, '__name__', fn)}: {e}")
        raise


# ------------------------------ 上市/退市信息 ------------------------------
async def refresh_stock_basic(session: BaoStockSession, antiban: AntiBan, max_age_hours: float = 20.0) -> int:
    if STOCK_BASIC_FILE.exists() and (time.time() - STOCK_BASIC_FILE.stat().st_mtime) < max_age_hours * 3600:
        return pl.read_parquet(STOCK_BASIC_FILE, columns=["symbol"]).height
    df = await bs_query(session, antiban, session.bs.query_stock_basic)
    if df.height == 0:
        print("[stock_basic] BaoStock 返回空，保留旧文件")
        return 0
    rows = []
    for code, name, ipo, out, typ, st in zip(df["code"].to_list(), df["code_name"].to_list(), df["ipoDate"].to_list(),
                                             df["outDate"].to_list(), df["type"].to_list(), df["status"].to_list()):
        rows.append({"symbol": str(code).replace(".", "").lower(), "name": str(name), "ipo_date": str(ipo)[:10] or None,
                     "out_date": str(out)[:10] if str(out).strip() else None, "type": int(typ), "status": int(st)})
    out = pl.DataFrame(rows, schema=list(BASIC_SCHEMA.items())).unique(subset=["symbol"], keep="last").sort("symbol")
    STOCK_BASIC_FILE.parent.mkdir(parents=True, exist_ok=True)
    out.write_parquet(STOCK_BASIC_FILE)
    stocks = out.filter(pl.col("type") == 1)
    print(f"[stock_basic] {out.height} 条（股票 {stocks.height}，其中在市 {stocks.filter(pl.col('status') == 1).height}）→ {STOCK_BASIC_FILE}")
    return out.height


def load_stock_basic() -> dict[str, dict]:
    """{symbol: {name, ipo_date, out_date, type, status}}"""
    if not STOCK_BASIC_FILE.exists():
        return {}
    df = pl.read_parquet(STOCK_BASIC_FILE)
    return {r["symbol"]: r for r in df.to_dicts()}


# ------------------------------ 状态矩阵 ------------------------------
def status_file(day: str):
    return STATUS_DIR / f"date={day}" / "data.parquet"


def done_status_days() -> list[str]:
    if not STATUS_DIR.exists():
        return []
    return sorted(p.parent.name[5:] for p in STATUS_DIR.glob("date=*/data.parquet"))


async def collect_status(days: list[str], antiban: AntiBan, session: BaoStockSession, force: bool = False) -> dict:
    """逐交易日调用 query_all_stock；文件已存在则跳过（断点续传）。返回统计。

    进度条说明：
      - 四个 continue 分支都必须 tick，否则已缓存日占比高时进度条会长期停在低位
      - tick 的时间节流由 Progress 内部控制（默认 1 秒最多刷新一次）
      - 异常（含 AntiBanAbort / Ctrl-C）时先收尾进度条再抛出，便于定位中断位置
    """
    stats = {"done": 0, "skipped": 0, "empty": 0, "failed": 0, "empty_days": [], "failed_days": []}
    prog = Progress(total=len(days), label="status")

    def suffix(d: str) -> str:
        """进度条右侧的实时计数， tick 时 stats 已更新完毕"""
        return (f"写{stats['done']} 跳{stats['skipped']} "
                f"空{stats['empty']} 败{stats['failed']} | {d}")

    try:
        for d in days:
            fp = status_file(d)
            if fp.exists() and not force:
                stats["skipped"] += 1
                prog.tick(suffix(d))
                continue

            df = None
            for _ in range(2):
                try:
                    df = await bs_query(session, antiban, session.bs.query_all_stock, day=d)
                    break
                except AntiBanAbort:
                    raise
                except Exception:
                    continue

            if df is None:
                stats["failed"] += 1
                stats["failed_days"].append(d)
                prog.tick(suffix(d))
                continue

            if df.height == 0:
                stats["empty"] += 1
                stats["empty_days"].append(d)  # 非交易日或 BaoStock 当日未就绪
                prog.tick(suffix(d))
                continue

            out = pl.DataFrame({
                "trade_date": [d] * df.height,
                "symbol": [str(c).replace(".", "").lower() for c in df["code"].to_list()],
                "code_name": [str(n) for n in df["code_name"].to_list()],
                "status": [int(str(s)) if str(s).strip() in ("0", "1") else 0 for s in df["tradeStatus"].to_list()],
            }, schema=list(STATUS_SCHEMA.items())).unique(subset=["symbol"], keep="last")

            fp.parent.mkdir(parents=True, exist_ok=True)
            tmp = fp.with_name("data.tmp")
            out.write_parquet(tmp)
            tmp.replace(fp)

            stats["done"] += 1
            prog.tick(suffix(d))
    except BaseException as exc:
        _STOP.set()              # ← 新增：通知重试线程立即退出
        prog.done(f"中断：{exc.__class__.__name__}: {exc}")
        raise


    prog.done(f"写 {stats['done']}，跳过 {stats['skipped']}，空 {stats['empty']}，失败 {stats['failed']}")

    if stats["empty_days"]:
        print(f"[status] 返回空的交易日 {len(stats['empty_days'])}：{preview(stats['empty_days'])}（数据未就绪则下次自动再查）")
    if stats["failed_days"]:
        print(f"[status] 查询失败 {len(stats['failed_days'])}：{preview(stats['failed_days'])}")

    if stats["done"]:
        rebuild_status_index()

    return stats


async def ensure_status_days(trading_days: list[str], antiban: AntiBan, session: BaoStockSession,
                             start: str, end: str, cap: int = 10000) -> dict:
    """补齐 [start, end] 内缺文件的状态日（只补最近 cap 天）。"""
    missing = [d for d in trading_days if start <= d <= end and not status_file(d).exists()]
    if len(missing) > cap:
        print(f"[status] 待补 {len(missing)} 天超过上限 {cap}，本次只补最近 {cap} 天（其余下次运行续传）")
        missing = missing[-cap:]
    if not missing:
        return {"done": 0, "skipped": 0, "empty": 0, "failed": 0}
    print(f"[status] 待补 {len(missing)} 个交易日：{missing[0]} ~ {missing[-1]}")
    return await collect_status(missing, antiban, session)


# ------------------------------ 状态索引 ------------------------------
def rebuild_status_index() -> "StatusIndex":
    """合并全部日文件 → status_index.parquet（trade_date 为 Date 以省内存），并写 meta

    两阶段：读文件（进度条）→ 合并建索引（心跳），避免长时间无输出。
    """
    paths = sorted(STATUS_DIR.glob("date=*/data.parquet"))
    prog = Progress(total=len(paths), label="status索引")
    dfs = []
    try:
        for p in paths:
            dfs.append(
                pl.read_parquet(p, columns=["trade_date", "symbol", "status"]).with_columns(
                    pl.col("trade_date").cast(pl.Utf8).str.slice(0, 10).str.to_date().alias("trade_date"))
            )
            prog.tick(p.parent.name[5:])
    except BaseException as exc:
        prog.done(f"中断：{exc.__class__.__name__}: {exc}")
        raise
    prog.done(f"已读取 {len(dfs)} 个日文件")

    with Heartbeat("status索引 合并"):
        df = pl.concat(dfs, how="vertical") if dfs else pl.DataFrame(schema={"symbol": pl.Utf8, "trade_date": pl.Date, "status": pl.Int8})
        df.write_parquet(STATUS_INDEX_FILE)
        days = sorted(p.parent.name[5:] for p in paths)
        write_json(STATUS_INDEX_META, {"days": days, "built_at": datetime.now().isoformat(timespec="seconds")})

    print(f"[status索引] 完成：{df.height} 行，覆盖 {len(days)} 个交易日")
    return StatusIndex(df, days)


def load_status_index() -> "StatusIndex":
    """有缓存且天数一致 → 读索引；否则重建。无任何状态文件 → 空索引。"""
    days = done_status_days()
    if not days:
        return StatusIndex(pl.DataFrame(schema={"symbol": pl.Utf8, "trade_date": pl.Date, "status": pl.Int8}), [])
    meta = json.loads(STATUS_INDEX_META.read_text(encoding="utf-8")) if STATUS_INDEX_META.exists() else {}
    if STATUS_INDEX_FILE.exists() and meta.get("days") == days:
        return StatusIndex(pl.read_parquet(STATUS_INDEX_FILE), days)
    print(f"[status索引] 缓存失效（索引 {len(meta.get('days', []))} 天 / 实际 {len(days)} 天），重建中…")
    return rebuild_status_index()


class StatusIndex:
    """按 symbol 分区的状态矩阵：normal_days / status_on / latest_status / exists"""

    def __init__(self, df: pl.DataFrame, days: list[str]):
        self.days = days
        self.coverage = (days[0], days[-1]) if days else (None, None)
        self.parts: dict[str, pl.DataFrame] = {k[0]: v for k, v in df.partition_by("symbol", as_dict=True).items()}
        self._norm: dict[str, list[str]] = {}

    def exists(self, sym: str) -> bool:
        return sym in self.parts

    def normal_days(self, sym: str) -> list[str]:
        """该股「正常交易」的交易日（升序）。"""
        if sym not in self._norm:
            part = self.parts.get(sym)
            if part is None:
                return []
            s = part.filter(pl.col("status") == 1).sort("trade_date")["trade_date"]
            self._norm[sym] = [d.isoformat() for d in s.to_list()]
        return self._norm[sym]

    def status_on(self, sym: str, day: str) -> int | None:
        part = self.parts.get(sym)
        if part is None:
            return None
        r = part.filter(pl.col("trade_date").cast(pl.Utf8).str.slice(0, 10) == day)["status"]
        return int(r[0]) if r.len() else None

    def latest_status(self, sym: str, day: str) -> tuple[str, int] | None:
        """≤ day 的最近一个有记录日的状态（停牌 0 / 正常 1）。无记录返回 None。"""
        part = self.parts.get(sym)
        if part is None:
            return None
        r = part.filter(pl.col("trade_date").cast(pl.Utf8).str.slice(0, 10) <= day).sort("trade_date").tail(1)
        if r.height == 0:
            return None
        return r["trade_date"][0].isoformat(), int(r["status"][0])
