# src/ingest/trade_calendar.py
"""交易日历获取。
LEGACY: BaoStock 日历回退实现，正常链路勿引用，保留以备 zzshare 不可用时手动切换

接口特征（已实测 zzshare）：
  - 入口：zzshare.pro_api().trade_days。该属性由 __getattr__ 动态派发，
    类级别取不到，inspect.signature(DataApi.trade_days) 会失败，属正常现象。
  - 参数：day_start / day_end，格式 YYYY-MM-DD。
  - 返回：list[str]，元素形如 '2024-01-02'，仅含交易日，升序。
"""
from __future__ import annotations

import json
import os
import time
from datetime import date
from pathlib import Path

from src.ingest.common import STATUS_DIR

CAL_START = "1990-12-19"                      # 上交所首个交易日
_CACHE_FILE = Path(STATUS_DIR) / "trade_days.json"


def _to_iso(value) -> str | None:
    """把日期表示统一成 YYYY-MM-DD。"""
    if value is None:
        return None
    if isinstance(value, date):
        return value.isoformat()
    s = str(value).strip()
    if not s:
        return None
    if len(s) == 8 and s.isdigit():            # 19901219
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    return s[:10]


def _extract_days(payload) -> list[str]:
    """取出交易日列表。兼容 list[str]（实测形态）与 DataFrame / list[dict]。"""
    if payload is None:
        return []

    # pandas / polars DataFrame
    if hasattr(payload, "columns") and hasattr(payload, "to_dicts"):
        cols = {str(c).lower(): c for c in payload.columns}
        date_key = next((cols[k] for k in ("cal_date", "trade_date", "tradedate", "date")
                         if k in cols), None)
        open_key = next((cols[k] for k in ("is_open", "is_trading_day", "isopen", "open")
                         if k in cols), None)
        if date_key is None:
            return []
        out = []
        for row in payload.to_dicts():
            if open_key is not None:
                flag = str(row.get(open_key)).strip().lower()
                if flag not in {"1", "1.0", "true"}:
                    continue
            d = _to_iso(row.get(date_key))
            if d:
                out.append(d)
        return out

    # list[dict]
    if isinstance(payload, list) and payload and isinstance(payload[0], dict):
        out = []
        for row in payload:
            lower = {str(k).lower(): v for k, v in row.items()}
            d = next((_to_iso(lower[k]) for k in ("cal_date", "trade_date", "tradedate", "date")
                      if k in lower), None)
            if not d:
                continue
            flag = next((lower[k] for k in ("is_open", "is_trading_day", "isopen", "open")
                         if k in lower), None)
            if flag is not None and str(flag).strip().lower() not in {"1", "1.0", "true"}:
                continue
            out.append(d)
        return out

    # list[str]（实测形态）
    if isinstance(payload, (list, tuple)):
        return [d for d in (_to_iso(x) for x in payload) if d]

    d = _to_iso(payload)
    return [d] if d else []


def _build_api():
    """构造客户端。优先 zzshare，其次 zzstock（同名兼容接口）。"""
    token = os.environ.get("ZZSHARE_SECRET_KEY", "").strip() or None
    errors = []

    for mod_name in ("zzshare", "zzstock"):
        try:
            mod = __import__(mod_name)
        except ImportError as exc:
            errors.append(f"{mod_name}: {exc}")
            continue

        pro_api = getattr(mod, "pro_api", None)
        if not callable(pro_api):
            errors.append(f"{mod_name}: 缺少 pro_api")
            continue

        # token 可选：传参失败时降级为无参构造
        try:
            api = pro_api(token=token) if token else pro_api()
        except TypeError:
            api = pro_api()

        if callable(getattr(api, "trade_days", None)):
            return api, mod_name
        errors.append(f"{mod_name}: 实例上没有可调用的 trade_days")

    raise ImportError("未找到可用的交易日历接口；" + "；".join(errors))


def _call_days(api, day_start: str, day_end: str) -> list[str]:
    """按已确认的 day_start/day_end 调用；签名不同则自动降级重试。"""
    fn = api.trade_days
    try:
        return _extract_days(fn(day_start=day_start, day_end=day_end))
    except TypeError:
        pass
    for kwargs in (
        {"start_date": day_start.replace("-", ""), "end_date": day_end.replace("-", "")},
        {"start": day_start, "end": day_end},
        {},
    ):
        try:
            return _extract_days(fn(**kwargs))
        except TypeError:
            continue
    raise TypeError(f"trade_days 无法用已知参数组合调用：day_start={day_start}, day_end={day_end}")


def _fetch_days(day_start: str, day_end: str, retries: int = 2) -> list[str]:
    api, mod_name = _build_api()
    last_exc = None

    for attempt in range(retries + 1):
        try:
            t0 = time.perf_counter()
            days = _call_days(api, day_start, day_end)
            print(f"[INFO] {mod_name}.trade_days 返回 {len(days)} 个交易日"
                  f"（{day_start} ~ {day_end}），耗时 {time.perf_counter() - t0:.2f}s")
            return days
        except Exception as exc:               # 网络抖动、限流
            last_exc = exc
            if attempt < retries:
                time.sleep(1.5 * (attempt + 1))

    raise RuntimeError(f"交易日历获取失败（{mod_name}）：{last_exc}") from last_exc


def _validate(days: list[str], start: str, end: str) -> None:
    if not days:
        raise ValueError(f"交易日历返回为空：{start} ~ {end}")
    if days != sorted(days):
        raise ValueError("交易日历未按日期升序返回")
    if (dup := len(days) - len(set(days))):
        raise ValueError(f"交易日历存在 {dup} 个重复日期")

    today = date.today().isoformat()
    if days[0] > start:
        raise ValueError(f"交易日历起点 {days[0]} 晚于请求起点 {start}")
    if end <= today and days[-1] < end:
        raise ValueError(f"交易日历终点 {days[-1]} 早于请求终点 {end}")

    years = max((date.fromisoformat(days[-1]) - date.fromisoformat(days[0])).days / 365.25, 1e-6)
    if (density := len(days) / years) < 200:    # 正常约 242 天/年
        raise ValueError(f"交易日密度异常：{len(days)} 天 / {years:.1f} 年 = {density:.0f} 天/年")


def _load_cache() -> list[str]:
    try:
        data = json.loads(_CACHE_FILE.read_text("utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_cache(days: list[str]) -> None:
    _CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = _CACHE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(days, ensure_ascii=False), "utf-8")
    tmp.replace(_CACHE_FILE)


def load_trading_days(
    day_start: str = CAL_START,
    day_end: str | None = None,
    *,
    refresh: bool = False,
) -> list[str]:
    """返回 [day_start, day_end] 内的交易日（YYYY-MM-DD，升序）。

    首次调用拉取全量并写缓存；之后任意区间直接切片，不再发起网络请求。
    """
    today = date.today().isoformat()
    day_start = _to_iso(day_start) or CAL_START
    day_end = _to_iso(day_end) or today

    cached = [] if refresh else _load_cache()
    if cached and cached[0] <= day_start and cached[-1] >= day_end:
        return [d for d in cached if day_start <= d <= day_end]

    full = _fetch_days(CAL_START, max(day_end, today))
    _validate(full, CAL_START, max(day_end, today))
    _save_cache(full)

    return [d for d in full if day_start <= d <= day_end]


if __name__ == "__main__":
    days = load_trading_days()
    print(f"交易日：{len(days)} 个")
    print(f"区间：{days[0]} ~ {days[-1]}")
    print(f"缓存：{_CACHE_FILE}")
