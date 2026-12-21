# -*- coding: utf-8 -*-
# ==============================================================================
# 文件名: common.py
# 路径: backend/src/ingest/common.py
# 功能说明（头注释按各常量重写；如有遗漏的说明请补回）:
#   路径与常量：DATA_ROOT / KLINE_ROOT（config 提供；缺省 DATA_ROOT/kline）、结算/就绪时刻、OHLCV schema
#   日线     kline/period-day/symbol=xxx/data.parquet + meta.json（DAY_PERIOD）
#   后复权   kline/period-day_hfq/symbol=xxx/data.parquet + meta.json（HFQ_PERIOD，TDX Adjust.HFQ）
#   交易日历 kline/calendar/（不落盘：trade_calendar.py 按需从 BaoStock 读取；目录仅承载 status 子目录）
#   状态日   kline/calendar/status/day=YYYY-MM-DD/data.parquet   trade_date, symbol, code_name, status
#   状态索引 kline/calendar/status_index.parquet + status_index.meta.json
#   上市信息 kline/calendar/stock_basic_baostock.parquet   symbol, name, ipo_date, out_date, type, status
#   全市场基础信息 basic_info.parquet（basic_info.py 写）
#   下载清单 kline/daily_download_manifest.json
#   通用工具：parse_symbol(s) / read_symbols_file / to_bs_code / to_em_code / is_index
#             local_dir / local_file / meta_file；normalize / read_strict / read_local / write_local
#             load_meta / save_meta / read_many_parquet / write_json
#             now_iso / is_settled / as_of / as_of_trading_day / bs_ready_day / preview
#   pandas>=2 兼容垫片：恢复 DataFrame.append / Series.append（baostock 0.8.8 调用链仍在使用）
# ==============================================================================
from __future__ import annotations

import json
import os
from datetime import datetime, time
from pathlib import Path

import polars as pl

# --- pandas>=2 兼容垫片：恢复 DataFrame.append / Series.append（baostock 0.8.8 调用链仍在使用）----
# 必须在模块顶层（import 时即生效、进程级）：download_all.py 首批 import 就是本模块，
# status / full / incremental / check 任何路径下都先于 baostock 调用生效。
import pandas as _pd

if not hasattr(_pd.DataFrame, "append"):
    def _df_append(self, other, ignore_index=False, verify_integrity=False, sort=False):
        return _pd.concat([self, other], ignore_index=ignore_index, sort=sort)
    _pd.DataFrame.append = _df_append  # type: ignore[attr-defined]
if not hasattr(_pd.Series, "append"):
    def _series_append(self, to_append, ignore_index=False, **_kw):
        objs = [self] + (list(to_append) if isinstance(to_append, list) else [to_append])
        return _pd.concat(objs, ignore_index=ignore_index)
    _pd.Series.append = _series_append  # type: ignore[attr-defined]

try:
    from config import DATA_ROOT, KLINE_ROOT          # 正式 config 同时提供 DATA_ROOT / KLINE_ROOT
except ImportError:
    from config import DATA_ROOT                     # 否则只给 DATA_ROOT
    KLINE_ROOT = Path(DATA_ROOT) / "kline"

DATA_ROOT = Path(DATA_ROOT)
KLINE_ROOT = Path(KLINE_ROOT)

DAY_PERIOD = "day"
HFQ_PERIOD = "day_hfq"                                # 后复权（TDX Adjust.HFQ）
CALENDAR_DIR = KLINE_ROOT / "calendar"
STATUS_DIR = CALENDAR_DIR / "status"
STATUS_INDEX_FILE = CALENDAR_DIR / "status_index.parquet"
STATUS_INDEX_META = CALENDAR_DIR / "status_index.meta.json"
STOCK_BASIC_FILE = CALENDAR_DIR / "stock_basic_baostock.parquet"
BASIC_INFO_FILE = DATA_ROOT / "basic_info.parquet"
MANIFEST_FILE = KLINE_ROOT / "daily_download_manifest.json"

SETTLE_TIME = time(16, 0)      # 日线结算时刻：当日 ≥16:00 视为已收盘定稿，才纳入 as-of
BS_READY_TIME = time(18, 0)    # BaoStock 状态就绪时刻（实测 17:30~18:00 后才有当日状态，取 18:00）

OHLCV_SCHEMA = {
    "symbol": pl.Utf8, "trade_date": pl.Utf8,
    "open": pl.Float64, "high": pl.Float64, "low": pl.Float64, "close": pl.Float64,
    "vol": pl.Float64, "amount": pl.Float64,
}


# ============== 代码解析 / 清单 ==============

def parse_symbol(s: str) -> str | None:
    """统一为 sh600519 / sz000001 / bjxxxxxx；支持 '600519.SH' / 'sh600519' / '600519'；解析不出返回 None"""
    s = (s or "").strip().lower()
    if not s:
        return None
    if "." in s:
        a, _, b = s.partition(".")
        s = a + b if a in ("sh", "sz", "bj") else b + a
    if not s.startswith(("sh", "sz", "bj")):
        if s.startswith(("4", "8")) or s.startswith("92"):
            s = "bj" + s
        elif s.startswith(("6", "9")):
            s = "sh" + s
        elif s.startswith(("0", "3", "2")):
            s = "sz" + s
        else:
            return None
    return s if len(s) == 8 and s[2:].isdigit() else None


def parse_symbols(raw: str) -> list[str]:
    out: list[str] = []
    for s in raw.replace("；", ";").split(",;"):
        p = parse_symbol(s)
        if p and p not in out:
            out.append(p)
    return out


def read_symbols_file(path: str | Path) -> list[str]:
    out: list[str] = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        for s in parse_symbols(line):
            if s not in out:
                out.append(s)
    return out


def to_bs_code(sym: str) -> str:
    """sh600519 -> 'sh.600519'（BaoStock 代码格式）"""
    return f"{sym[:2]}.{sym[2:]}"


def to_em_code(sym: str) -> str:
    """sh600519 -> '600519'（东方财富口径的裸代码）"""
    return sym[2:]


def is_index(sym: str) -> bool:
    return sym.startswith("sh000") or sym.startswith("sz399") or sym.startswith("bj899")


# ============== 路径 ==============

def local_dir(period: str, sym: str) -> Path:
    return KLINE_ROOT / f"period={period}" / f"symbol={sym}"


def local_file(period: str, sym: str) -> Path:
    # 后复权与日线同目录，文件名带 _hfq 后缀（对齐既有全市场数据布局）
    if period == HFQ_PERIOD:
        return local_dir(DAY_PERIOD, sym) / "data_hfq.parquet"
        # return local_dir(period, sym) / "data.parquet"
    return local_dir(period, sym) / "data.parquet"


def meta_file(period: str, sym: str) -> Path:
    if period == HFQ_PERIOD:
        return local_dir(DAY_PERIOD, sym) / "meta_hfq.json"
    return local_dir(period, sym) / "meta.json"


# ============== 数据 ==============

def normalize(df: pl.DataFrame, sym: str | None = None) -> pl.DataFrame:
    """按 OHLCV_SCHEMA 补齐/转换列：缺 symbol 且给了 sym 则填常量，其他缺失列填 null。"""
    cols = []
    for c, t in OHLCV_SCHEMA.items():
        if c in df.columns:
            cols.append(pl.col(c).cast(t))
        elif c == "symbol" and sym:
            cols.append(pl.lit(sym).cast(t).alias(c))
        else:
            cols.append(pl.lit(None).cast(t).alias(c))
    return df.select(cols)


def read_strict(period: str, sym: str) -> pl.DataFrame:
    fp = local_file(period, sym)
    df = pl.read_parquet(fp)
    return normalize(df, sym)


def read_local(period: str, sym: str, columns: list[str] | None = None) -> pl.DataFrame | None:
    """读本地 parquet 并规范化；文件不存在返回 None；columns 只保留存在的列；有 trade_date 则升序。"""
    fp = local_file(period, sym)
    if not fp.exists():
        return None
    try:
        df = read_strict(period, sym)
    except Exception as e:
        raise RuntimeError(f"[{sym}][{period}] 读取/规范化失败：{e}") from e
    if columns:
        df = df.select([c for c in columns if c in df.columns])
    return df.sort("trade_date") if "trade_date" in df.columns else df


def write_local(period: str, sym: str, new_df: pl.DataFrame, merge: bool = True) -> int:
    """写入本地 parquet（merge：与旧数据按 trade_date 去重、新值优先），返回行数。"""
    fp = local_file(period, sym)
    fp.parent.mkdir(parents=True, exist_ok=True)
    old = read_strict(period, sym) if merge and fp.exists() else None
    new_df = normalize(new_df, sym)
    if merge and fp.exists():
        old = read_strict(period, sym)
        df = pl.concat(old, new_df, how="vertical") if old.height else new_df
    else:
        df = new_df
    df = df.unique(subset=["trade_date"], keep="last").sort("trade_date")
    tmp = fp.with_name(fp.name + ".tmp")
    df.write_parquet(tmp)
    os.replace(tmp, fp)
    return df.height


def load_meta(period: str, sym: str) -> dict:
    fp = meta_file(period, sym)
    if not fp.exists():
        return {}
    try:
        return json.loads(fp.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_meta(period: str, sym: str, patch: dict) -> None:
    fp = meta_file(period, sym)
    fp.parent.mkdir(parents=True, exist_ok=True)
    meta = load_meta(period, sym)
    meta.update(patch)
    tmp = fp.with_name(fp.name + ".tmp")
    tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, fp)


def read_many_parquet(paths: list[Path], columns: list[str] | None = None) -> pl.DataFrame:
    paths = [Path(p) for p in paths if Path(p).exists()]
    if not paths:
        return pl.DataFrame()
    dfs = [pl.read_parquet(p, columns=columns) for p in paths]
    return pl.concat(dfs, how="diagonal") if len(dfs) > 1 else dfs[0]


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    os.replace(tmp, path)


# ============== 时间 ==============

def now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def is_settled(day: str, now: datetime | None = None) -> bool:
    """day 是否已收盘定稿：早于今天，或为今天且已过 SETTLE_TIME。"""
    now = now or datetime.now()
    today = now.date().isoformat()
    return day < today or (day == today and now.time() >= SETTLE_TIME)


def as_of(trading_days: list[str], t: time, now: datetime | None = None) -> str | None:
    """≤今天且已过时刻 t 的最近一个交易日（trading_days 升序，由近及远遍历）；没有则 None。"""
    now = now or datetime.now()
    today = now.date().isoformat()
    for d in reversed(trading_days):
        if d > today:
            continue
        if d < today or now.time() >= t:
            return d
    return None


def as_of_trading_day(trading_days: list[str], now: datetime | None = None) -> str | None:
    """最近一个已结算的交易日（SETTLE_TIME 16:00 口径）"""
    return as_of(trading_days, SETTLE_TIME, now)


def bs_ready_day(trading_days: list[str], now: datetime | None = None) -> str | None:
    """BaoStock 状态已就绪的最近交易日（BS_READY_TIME 18:00 口径）"""
    return as_of(trading_days, BS_READY_TIME, now)


def preview(items: list, limit: int = 10) -> str:
    items = [str(x) for x in items]
    s = ", ".join(items[:limit])
    return f"{s} ...(共 {len(items)} 项)" if len(items) > limit else s
