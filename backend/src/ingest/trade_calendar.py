# src/ingest/trade_calendar.py
"""
交易日历获取。

接口特征（已实测 zzshare）：
- 入口：zzshare.pro_api().trade_days。该属性由 __getattr__ 动态派发，
  类级别取不到，inspect.signature(DataApi.trade_days) 会失败，属正常现象。
- 参数：day_start / day_end，格式 YYYY-MM-DD。
- 返回：list[str]，元素形如 '2024-01-02'，仅含交易日，升序。

缓存与离线回退（日线下载不应因日历接口不可达而失败）：
- 本地缓存 STATUS_DIR/trading_days.json（纯列表，原子写）+ 进程内缓存（按「今天」失效）。
- 不联网的条件（任一）：请求区间已被缓存覆盖；或缓存够新 —— 最近交易日 ≥ 此刻源端可能已收录的
  最晚交易日（16 点前为昨天、之后为今天）、或今天 16 点后已刷新过，且文件年龄 ≤ _MAX_AGE_DAYS 天。
  周末 / 盘前 / 节后首个进程都不会因此反复联网。
- 不够新 -> 联网全量刷新（CAL_START ~ 今天）并覆盖写；联网 / 校验失败时若本地有缓存则回退并 WARN
  （最近交易日可能偏旧，下载照常进行），无缓存才抛 RuntimeError。refresh=True 不读缓存、失败不回退。
- 每个进程每天最多发起一次联网尝试（无论成败），网络故障时不会反复重试拖慢下载。
"""
from __future__ import annotations

import json
import os
import time
from datetime import date, datetime, timedelta
from pathlib import Path

from src.ingest.common import STATUS_DIR

CAL_START = "1990-12-19"  # 上交所首个交易日
_CACHE_FILE = Path(STATUS_DIR) / "trading_days.json"
_MAX_AGE_DAYS = 7         # 缓存文件最大年龄（天）：超过则联网刷新（防休市 / 源端停更）
_REFRESH_AFTER_HOUR = 16  # 当日此小时后源端才可能收录今天（收盘后；保守取 16 点）
_MEMO: dict = {"day": None, "days": []}  # 进程内缓存：{"day": 就绪当天, "days": 交易日升序列表}


def _to_iso(value) -> str | None:
    """把日期表示统一成 YYYY-MM-DD。"""
    if value is None:
        return None
    if isinstance(value, date):  # date 及其子类 datetime
        return value.isoformat()[:10]
    s = str(value).strip()
    if not s:
        return None
    if len(s) == 8 and s.isdigit():  # 19901219
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    return s[:10]


def _extract_days(payload) -> list[str]:
    """取出交易日列表。兼容 list[str]（实测形态）与 DataFrame / list[dict]。"""
    if payload is None:
        return []

    # pandas / polars DataFrame
    if hasattr(payload, "columns") and hasattr(payload, "to_dicts"):
        cols = {str(c).lower(): c for c in payload.columns}
        date_key = next((cols[k] for k in ("cal_date", "trade_date", "tradedate", "date") if k in cols), None)
        open_key = next((cols[k] for k in ("is_open", "is_trading_day", "isopen", "open") if k in cols), None)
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
            d = next((_to_iso(lower[k]) for k in ("cal_date", "trade_date", "tradedate", "date") if k in lower), None)
            if not d:
                continue
            flag = next((lower[k] for k in ("is_open", "is_trading_day", "isopen", "open") if k in lower), None)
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
        except Exception as exc:  # 网络抖动、限流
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
    # 仅校验历史区间：end == today 时，今天可能尚未收盘或本身是非交易日，
    # 不能把「最后一个交易日 < 今天」当作数据缺失。
    if end < today and days[-1] < end:
        raise ValueError(f"交易日历终点 {days[-1]} 早于请求终点 {end}")
    years = max((date.fromisoformat(days[-1]) - date.fromisoformat(days[0])).days / 365.25, 1e-6)
    if (density := len(days) / years) < 200:  # 正常约 242 天/年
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


def _cutoff(now: datetime) -> str:
    """此刻源端「可能已收录」的最晚交易日：16 点前为昨天、之后为今天。"""
    d = now.date() if now.hour >= _REFRESH_AFTER_HOUR else now.date() - timedelta(days=1)
    return d.isoformat()


def _cache_is_fresh(cached: list[str]) -> bool:
    """本地缓存是否够新（见模块头「缓存与离线回退」）。取不到文件时间 / 日期非法均视为不够新。"""
    if not cached:
        return False
    try:
        last = date.fromisoformat(cached[-1])
        mtime = datetime.fromtimestamp(_CACHE_FILE.stat().st_mtime)
        now = datetime.now()
    except Exception:
        return False
    if (now - mtime).total_seconds() > _MAX_AGE_DAYS * 86400:
        return False
    if last.isoformat() >= _cutoff(now):
        return True
    return mtime.date() == now.date() and mtime.hour >= _REFRESH_AFTER_HOUR  # 今天 16 点后已刷新过


def _gap_days(last: str, today: str) -> int | str:
    """最近交易日距 today 的自然日数（日期非法返回 '?'，仅用于 WARN 文案）。"""
    try:
        return (date.fromisoformat(today) - date.fromisoformat(last)).days
    except ValueError:
        return "?"


def load_trading_days(
    day_start: str = CAL_START,
    day_end: str | None = None,
    *,
    refresh: bool = False,
) -> list[str]:
    """返回 [day_start, day_end] 内的交易日（YYYY-MM-DD，升序）。

    来源优先级：进程内缓存（同一天内） -> 本地缓存文件（够新） -> 联网全量刷新并写文件。
    联网 / 校验失败时若本地有缓存则回退并 WARN（最近交易日可能偏旧），无缓存才抛 RuntimeError；
    refresh=True 跳过缓存强制联网、失败不回退。每个进程每天最多发起一次联网尝试。
    """
    today = date.today().isoformat()
    day_start = _to_iso(day_start) or CAL_START
    day_end = _to_iso(day_end) or today

    if not refresh and _MEMO["day"] == today and _MEMO["days"]:
        return [d for d in _MEMO["days"] if day_start <= d <= day_end]

    cached = [] if refresh else _load_cache()
    if not refresh and _cache_is_fresh(cached):
        days, source = cached, "本地缓存（够新，不联网）"
    elif not refresh and cached and cached[0] <= day_start and cached[-1] >= day_end:
        # 请求的是历史区间且缓存已覆盖：本次直接切片；缓存不够新，不记入进程缓存
        return [d for d in cached if day_start <= d <= day_end]
    else:
        target_end = max(day_end, today)
        try:
            days = _fetch_days(CAL_START, target_end)
            _validate(days, CAL_START, target_end)
        except Exception as exc:
            if refresh or not cached:
                raise
            print(f"[WARN] 交易日历联网刷新失败（{exc}），回退到本地缓存：最近交易日 {cached[-1]}"
                  f"（距今 {_gap_days(cached[-1], today)} 天，{_CACHE_FILE}）；下载继续，"
                  f"联网恢复后请跑 calendar 步刷新", flush=True)
            days, source = cached, "本地缓存（联网失败回退）"
        else:
            try:
                _save_cache(days)
            except Exception as exc:
                print(f"[WARN] 交易日历缓存写入失败（不影响使用）：{exc}", flush=True)
            source = "联网刷新"
    print(f"[INFO] 交易日历来自{source}：{len(days)} 个交易日，{days[0]} ~ {days[-1]}", flush=True)
    if not refresh:
        _MEMO["day"], _MEMO["days"] = today, days
    return [d for d in days if day_start <= d <= day_end]


def run_calendar_smoke(day_start: str = CAL_START, day_end: str | None = None, **kwargs) -> int:
    """兼容旧入口：scripts/download_all.py 的 calendar 模式调用此函数。
    默认 refresh=True 强制联网（冒烟的目的是验证接口，读缓存会「假通过」），传 refresh=False 可关闭。"""
    refresh = bool(kwargs.pop("refresh", True))
    try:
        days = load_trading_days(day_start, day_end, refresh=refresh)
    except Exception as exc:
        print(f"[ERR] 交易日历接口不可用：{exc}")
        return 2
    natural_days = (date.fromisoformat(days[-1]) - date.fromisoformat(days[0])).days + 1
    print(f"[OK] 交易日历接口可用：{len(days)} 个交易日，"
          f"覆盖 {days[0]} ~ {days[-1]}（自然日 {natural_days} 天）")
    print(f"[OK] 缓存文件：{_CACHE_FILE}")
    return 0


if __name__ == "__main__":
    days = load_trading_days()
    print(f"交易日：{len(days)} 个")
    print(f"区间：{days[0]} ~ {days[-1]}")
    print(f"缓存：{_CACHE_FILE}")
