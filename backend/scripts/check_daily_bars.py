# ==============================================================================
# 文件名: check_daily_bars.py
# 路径: backend/scripts/check_daily_bars.py
# 功能说明:
#   日 K 线「完整性检查」工具（只读：不下载、不修改任何数据）。对指定股票的本地日线做四层检查：
#     ① 行级自洽：价格缺值/非正、OHLC 关系（low ≤ open,close ≤ high）、负值、量额不一致、重复日期
#     ② 交易日对齐：以基准股（默认 sh600000 ∪ sz000001，取 vol>0 的交易日并集）为日历，
#        找出「基准有交易、本地无行」的日子，并按证据分类：
#          - 确定缺失：该日分钟数据存在（分钟有而日线无）→ 日线缺行
#          - 停牌：zzshare 停牌记录命中（需 --suspend-ref）
#          - 疑似缺失或停牌：无分钟证据（、无停牌记录）→ 需人工判定/补数据源
#     ③ 与分钟数据对账：1m/5m vol 之和 vs 日线 vol（量比 0.80~1.20 通过；单位自动折算并提示）；
#        可选 --price-check 比对日线开/高/低/收与分钟首/极值/末
#     ④ 涨跌超限：主板 10%、创业板 2020-08-24 起 20%、科创板 20%、北交所 30%，+0.6% 容差；
#        前 5 个交易日不查（新股无涨跌幅限制期）。未复权价在除权除息日会误报 → 可用 --adjust qfq 消除
#
# 判定口径:
#   完整   = 行级异常 0 且 确定缺失 0 且 疑似缺失/停牌 0（停牌记录命中的日子不算问题）
#   注意：③④ 只报告、不参与判定——它们无法区分是日线错还是分钟/口径错
#
# 用法示例:
#   cd backend
#   python -m scripts.check_daily_bars --symbols sz300053                      # 全范围（本地最早日 ~ 昨天）
#   python -m scripts.check_daily_bars --symbols sz300005,sh600110 --start 2016-01-01 --full
#   python -m scripts.check_daily_bars --symbols-file watchlist.txt --skip-minute --json daily_report.json
#   python -m scripts.check_daily_bars --symbols sz300053 --suspend-ref       # 用 zzshare 停牌记录区分停牌/缺失
#   python -m scripts.check_daily_bars --symbols sz300053 --adjust qfq --price-check
#   退出码：0 全部完整 / 1 有问题或不完整
#
# 已知局限:
#   - 无分钟证据、无停牌记录的「无行日」无法区分真停牌与缺数据——本工具负责精确列出来，不臆断
#   - 基准股自身缺行时该日对检查不可见（建议基准选数据质量最好的两只大盘股/指数）
#   - 沪市 2018-08-20 前收盘价为最后一分钟均价，与分钟末根 close 可能不同，--price-check 会误报
#   - 基准覆盖范围之外（之前/之后）的日子不判定；尾部未更新以基准最新日为准提示
#   - --suspend-ref 为试验性：依赖 zzshare 是否提供 suspend_d 及 Token 权限，不可用时自动跳过
# ==============================================================================

import argparse
import json
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

import polars as pl

from config import DATA_ROOT

KLINE_ROOT = DATA_ROOT / "kline"
DEFAULT_REF_SYMBOLS = "sh600000,sz000001"
PERIODS_OK = ("1m", "5m")
VOL_RATIO_OK = (0.80, 1.20)
PRICE_ABS_TOL = 0.011          # 价格最小变动 0.01，超过 1 个 tick 视为不一致
LIMIT_TOL = 0.006              # 涨跌停价按 0.01 取整，低价股可能超出限制约 0.5%
NEW_LISTING_SKIP_ROWS = 5      # 新股前 5 个交易日无涨跌幅限制（创业板/科创板），不做超限检查


def get_local_minute_file(symbol: str, period_name: str) -> Path:
    return KLINE_ROOT / f"period={period_name}" / f"symbol={symbol}" / "data.parquet"


def _col(df: pl.DataFrame, *names: str) -> str | None:
    """按名称（大小写不敏感）取列名；不存在返回 None。"""
    lower = {c.lower(): c for c in df.columns}
    for n in names:
        if n.lower() in lower:
            return lower[n.lower()]
    return None


def _preview(items: list[str], full: bool = False, limit: int = 10) -> str:
    if not items:
        return ""
    if full or len(items) <= limit:
        return ", ".join(items)
    return f"{', '.join(items[:limit])} …（共 {len(items)} 项）"


def _unit_correct(ratio: float) -> tuple[float, bool]:
    if ratio > 50:
        return ratio / 100, True
    if ratio < 0.02:
        return ratio * 100, True
    return ratio, False


def _price_limit(symbol: str, d: str) -> float:
    """板块涨跌幅限制（ST ±5% 无法识别，但 ST 日不会触发 10% 的误报）。"""
    code = symbol[2:]
    if symbol.startswith("bj"):
        return 0.30
    if code.startswith("688"):
        return 0.20
    if code.startswith("30"):
        return 0.20 if d >= "2020-08-24" else 0.10
    return 0.10


def _limit_flags(symbol: str, dates: list[str], closes: list) -> list[str]:
    """按前收盘计算涨跌幅，超出板块限制+容差即标记；前 NEW_LISTING_SKIP_ROWS 行不查。"""
    flags: list[str] = []
    for i in range(NEW_LISTING_SKIP_ROWS, len(dates)):
        pc, c = closes[i - 1], closes[i]
        if pc is None or c is None or pc <= 0:
            continue
        ret = c / pc - 1.0
        if abs(ret) > _price_limit(symbol, dates[i]) + LIMIT_TOL:
            flags.append(f"{dates[i]}({ret:+.1%})")
    return flags


# ------------------------------ 日线加载 ------------------------------

_DAILY_CACHE: dict[tuple[str, str], pl.DataFrame | None] = {}


def _load_daily(symbol: str, adjust: str = "none") -> pl.DataFrame | None:
    """本地日线（经 src.analysis.price_adjust.load_kline），trade_date 统一为 'YYYY-MM-DD' 并排序；不可用返回 None。"""
    key = (symbol, adjust)
    if key in _DAILY_CACHE:
        return _DAILY_CACHE[key]
    df = None
    try:
        from src.analysis.price_adjust import load_kline
        raw = load_kline(symbol, adjust_type=adjust)
        dcol = _col(raw, "trade_date", "date") if raw is not None else None
        if dcol is not None and raw.height > 0:
            if dcol != "trade_date":
                raw = raw.rename({dcol: "trade_date"})
            df = (
                raw.with_columns(pl.col("trade_date").cast(pl.Utf8).str.slice(0, 10))
                .sort("trade_date")
            )
    except Exception as e:
        print(f"[{symbol}] [WARN] 日线不可用（{type(e).__name__}: {e}）")
        df = None
    _DAILY_CACHE[key] = df
    return df


def _ref_trading_days(ref_symbols: list[str], cutoff: str) -> list[str] | None:
    """基准交易日并集：各基准日线中 vol>0 的日子（≤ cutoff）。全部不可用返回 None。"""
    days: set[str] = set()
    for ref in ref_symbols:
        df = _load_daily(ref, "none")
        vcol = _col(df, "vol") if df is not None else None
        if df is None or vcol is None:
            print(f"[基准 {ref}] [WARN] 日线不可用，跳过该基准")
            continue
        days |= {d for d, v in zip(df["trade_date"].to_list(), df[vcol].to_list())
                 if v and v > 0 and d <= cutoff}
    return sorted(days) if days else None


# ------------------------------ 分钟聚合 ------------------------------

def _minute_daily_agg(symbol: str, period_name: str, with_prices: bool) -> dict[str, tuple] | None:
    """分钟数据按日聚合：{day: (分钟 vol 之和, 首 open, 最高, 最低, 末 close)}；文件缺失返回 None。"""
    fp = get_local_minute_file(symbol, period_name)
    if not fp.exists():
        return None
    cols = ["trade_date", "vol"] + (["time", "open", "high", "low", "close"] if with_prices else [])
    try:
        m = pl.read_parquet(fp, columns=cols)
    except Exception as e:
        print(f"[{symbol}][{period_name}] [WARN] 分钟文件读取失败（{e}），跳过该周期对账")
        return None
    if m.height == 0:
        return {}
    if with_prices:
        m = m.sort(["trade_date", "time"])
    aggs = [pl.col("vol").sum().alias("mv")]
    if with_prices:
        aggs += [pl.col("open").first().alias("mo"), pl.col("high").max().alias("mh"),
                 pl.col("low").min().alias("ml"), pl.col("close").last().alias("mc")]
    g = m.group_by("trade_date", maintain_order=with_prices).agg(aggs)
    out: dict[str, tuple] = {}
    for r in g.iter_rows(named=True):
        out[str(r["trade_date"])[:10]] = (
            float(r["mv"] or 0.0), r.get("mo"), r.get("mh"), r.get("ml"), r.get("mc")
        )
    return out


# ------------------------------ 停牌参考（试验性） ------------------------------

def _fetch_suspend_days(symbol: str, s: str, e: str) -> set[str] | None:
    """zzshare suspend_d（全天停牌日集合）；接口/权限不可用返回 None。复用分钟脚本的 Token 与客户端。"""
    try:
        from scripts.download_minute_bars import _build_zz_api, _to_zz_code
    except Exception as ex:
        print(f"[{symbol}] [WARN] 无法加载 zzshare 客户端（{ex}），跳过停牌参考")
        return None
    try:
        api = _build_zz_api()
        df = api.suspend_d(ts_code=_to_zz_code(symbol), suspend_type="S", start_date=s, end_date=e)
    except Exception as ex:
        print(f"[{symbol}] [WARN] zzshare suspend_d 不可用（{type(ex).__name__}: {ex}），跳过停牌参考")
        return None
    if df is None or len(df) == 0:
        return set()
    dcol = _col(df, "suspend_date", "trade_date")
    if dcol is None:
        print(f"[{symbol}] [WARN] suspend_d 返回无日期列 {list(df.columns)}，跳过停牌参考")
        return None
    tcol = _col(df, "suspend_timing")
    tim = df[tcol].to_list() if tcol else [None] * len(df)
    out: set[str] = set()
    for d, t in zip([str(x)[:10] for x in df[dcol].to_list()], tim):
        t = str(t or "")
        if not t or (t.startswith("09:30") and t.endswith("15:00")):   # 只认全天停牌；盘中停牌日应有日线行
            out.add(d)
    return out


# ------------------------------ 各项检查 ------------------------------

def _sanity(df: pl.DataFrame) -> dict[str, list[str]]:
    """行级自洽：返回各类异常的日期列表。"""
    res = {"null_px": [], "ohlc_bad": [], "nonpos_px": [], "neg_val": [], "vol_amt_bad": []}
    o, h, l, c = (_col(df, n) for n in ("open", "high", "low", "close"))
    v, a = _col(df, "vol"), _col(df, "amount")
    if all(x is not None for x in (o, h, l, c)):
        res["null_px"] = df.filter(
            pl.col(o).is_null() | pl.col(h).is_null() | pl.col(l).is_null() | pl.col(c).is_null()
        )["trade_date"].to_list()
        res["ohlc_bad"] = df.filter(
            ((pl.col(h) < pl.col(l)) | (pl.col(o) > pl.col(h)) | (pl.col(o) < pl.col(l))
             | (pl.col(c) > pl.col(h)) | (pl.col(c) < pl.col(l))).fill_null(False)
        )["trade_date"].to_list()
        res["nonpos_px"] = df.filter(
            ((pl.col(o) <= 0) | (pl.col(h) <= 0) | (pl.col(l) <= 0) | (pl.col(c) <= 0)).fill_null(False)
        )["trade_date"].to_list()
    if v is not None:
        neg = pl.col(v) < 0
        if a is not None:
            neg = neg | (pl.col(a) < 0)
            has_amt = float(df[a].cast(pl.Float64).fill_null(0.0).sum() or 0.0) > 0   # amount 列全 0 → 数据源不提供，不检查
            if has_amt:
                res["vol_amt_bad"] = df.filter(
                    (((pl.col(v) > 0) & (pl.col(a) <= 0)) | ((pl.col(v) <= 0) & (pl.col(a) > 0))).fill_null(False)
                )["trade_date"].to_list()
        res["neg_val"] = df.filter(neg.fill_null(False))["trade_date"].to_list()
    return res


def _streaks(days: list[str], ref_index: dict[str, int] | None) -> list[str]:
    """把日历上连续的日期合并为 'A~B(n天)'（优先按基准日历相邻，否则按工作日相邻）。输入需已排序。"""
    if not days:
        return []
    out: list[str] = []
    start = prev = days[0]
    cnt = 1
    for d in days[1:]:
        if ref_index and prev in ref_index and d in ref_index:
            adjacent = ref_index[d] == ref_index[prev] + 1
        else:
            p = date.fromisoformat(prev)
            step = 3 if p.weekday() == 4 else 2 if p.weekday() == 5 else 1   # 周五→下周一、周六→周一
            adjacent = date.fromisoformat(d).toordinal() == p.toordinal() + step
        if adjacent:
            cnt += 1
        else:
            out.append(start if cnt == 1 else f"{start}~{prev}({cnt}天)")
            start, cnt = d, 1
        prev = d
    out.append(start if cnt == 1 else f"{start}~{prev}({cnt}天)")
    return out


def _check_symbol(symbol: str, args, periods: list[str], ref_days: list[str] | None, cutoff: str) -> tuple[bool, dict]:
    tag = f"[{symbol}]"
    df = _load_daily(symbol, "none")
    if df is None or df.height == 0:
        print(f"{tag} 日线不可用或为空 → 判定：不完整（无法检查）")
        return False, {"status": "unavailable"}

    e_s = args.end or cutoff
    all_dates = df["trade_date"].to_list()
    lo_s = args.start or all_dates[0]
    vol_c, amt_c, close_c = _col(df, "vol"), _col(df, "amount"), _col(df, "close")
    o_c, h_c, l_c = _col(df, "open"), _col(df, "high"), _col(df, "low")

    # —— ④ 涨跌超限：在范围过滤前用全序列计算（首行有前收）；--adjust 时用复权 close 消除除权误报 ——
    limit_flags: list[str] = []
    if close_c is None:
        print(f"{tag} [WARN] 日线无 close 列，跳过涨跌超限检查")
    else:
        closes = df[close_c].to_list()
        if args.adjust != "none":
            adj = _load_daily(symbol, args.adjust)
            if adj is not None and _col(adj, "close") is not None:
                amap = dict(zip(adj["trade_date"].to_list(), adj[_col(adj, "close")].to_list()))
                closes = [amap.get(d) for d in all_dates]
                print(f"{tag} 涨跌超限检查使用 {args.adjust} 复权价")
            else:
                print(f"{tag} [WARN] 复权口径 {args.adjust} 不可用，涨跌超限检查用未复权价（除权日会误报）")
        limit_flags = [f for f in _limit_flags(symbol, all_dates, closes) if lo_s <= f[:10] <= e_s]

    in_rng = df.filter((pl.col("trade_date") >= lo_s) & (pl.col("trade_date") <= e_s))
    dates = in_rng["trade_date"].to_list()
    if not dates:
        print(f"{tag} 区间 {lo_s} ~ {e_s} 内无数据 → 判定：不完整")
        return False, {"status": "empty_in_range"}
    dset = set(dates)
    n_dup = len(dates) - in_rng["trade_date"].n_unique()
    n_susp_rows = in_rng.filter((pl.col(vol_c) <= 0).fill_null(False)).height if vol_c else 0
    print(f"{tag} 区间 {dates[0]} ~ {dates[-1]}，{len(dates)} 行（vol=0 行 {n_susp_rows}；重复日期 {n_dup}）")

    # —— ① 行级自洽 ——
    sd = _sanity(in_rng)
    dup_days = (in_rng.group_by("trade_date").len().filter(pl.col("len") > 1)["trade_date"].to_list()
                if n_dup else [])
    row_problems = sum(len(x) for x in sd.values()) + n_dup
    print(f"{tag} 行级自洽：价格缺值 {len(sd['null_px'])}、OHLC 关系异常 {len(sd['ohlc_bad'])}、"
          f"非正价格 {len(sd['nonpos_px'])}、负值 {len(sd['neg_val'])}、量额不一致 {len(sd['vol_amt_bad'])}、重复日期 {n_dup}")
    for key, label in (("null_px", "价格缺值"), ("ohlc_bad", "OHLC 关系异常"), ("nonpos_px", "非正价格"),
                       ("neg_val", "负值"), ("vol_amt_bad", "量额不一致")):
        if sd[key]:
            print(f"{tag}   {label}：{_preview(sd[key], args.full)}")
    if dup_days:
        print(f"{tag}   重复日期：{_preview(dup_days, args.full)}")
    if limit_flags:
        print(f"{tag} 涨跌超限 {len(limit_flags)} 天（超出板块限制+容差；未复权口径下除权除息日会误报）："
              f"{_preview(limit_flags, args.full)}")
    else:
        print(f"{tag} 涨跌超限 0 天")

    # —— ② 交易日对齐（基准日历）——
    ref_index = {d: i for i, d in enumerate(ref_days)} if ref_days else None
    susp_days = _fetch_suspend_days(symbol, lo_s, e_s) if (args.suspend_ref and ref_days) else None
    if susp_days is not None:
        print(f"{tag} 停牌参考：zzshare suspend_d 返回 {len(susp_days)} 个全天停牌日")
    certain: set[str] = set()
    susp_known: list[str] = []
    suspect: list[str] = []
    if ref_days:
        ref_lo, ref_hi = ref_days[0], ref_days[-1]
        cal_lo, cal_hi = args.start or ref_lo, min(e_s, ref_hi)
        if args.start is None and cal_lo < dates[0]:
            n_head = sum(1 for d in ref_days if cal_lo <= d < dates[0])
            print(f"{tag} 头部：本地最早 {dates[0]}，基准覆盖自 {cal_lo}，此前 {n_head} 个交易日无本地数据"
                  f"（上市前属正常，否则为缺失）")
            cal_lo = dates[0]
        if e_s > ref_hi:
            print(f"{tag} [提示] 基准最新 {ref_hi}，之后的日子不判定")
        no_row = [d for d in ref_days if cal_lo <= d <= cal_hi and d not in dset]
        print(f"{tag} 对比基准（{ref_lo} ~ {ref_hi}，{len(ref_days)} 个交易日）：无行交易日 {len(no_row)} 天")
        not_in_ref = sorted(dset - set(ref_days))
        if not_in_ref:
            print(f"{tag} [提示] 本地有行而基准无 {len(not_in_ref)} 天：{_preview(not_in_ref, args.full)}"
                  f"（基准缺行或异常日）")
    else:
        no_row = []
        print(f"{tag} 无基准日线 → 跳过交易日对齐检查（--ref-symbols 指定大盘股/指数作为交易日历）")

    # —— ③ 与分钟数据对账 ——
    vol_map = dict(zip(dates, in_rng[vol_c].to_list())) if vol_c else {}
    px_map: dict[str, tuple] = {}
    if args.price_check and all(x is not None for x in (o_c, h_c, l_c, close_c)):
        px_map = {d: (o, h, l, c) for d, o, h, l, c in zip(
            dates, in_rng[o_c].to_list(), in_rng[h_c].to_list(), in_rng[l_c].to_list(), in_rng[close_c].to_list())}
    if args.skip_minute:
        print(f"{tag} 跳过分钟对账（--skip-minute）")
    else:
        for p in periods:
            agg = _minute_daily_agg(symbol, p, args.price_check)
            if agg is None:
                print(f"{tag} [{p}] 分钟文件缺失 → 跳过该周期对账")
                continue
            m_days = set(agg)
            w_lo = args.start or (min(min(m_days), dates[0]) if m_days else dates[0])
            only_m = sorted(d for d in m_days if w_lo <= d <= e_s and d not in dset)
            certain |= set(only_m)
            daily_only = sorted(d for d in dates if d not in m_days and (vol_map.get(d) or 0) > 0)
            mism, unit_c, pmis = [], [], []
            for d in sorted(dset & m_days):
                mv, mo, mh, ml, mc = agg[d]
                dv = vol_map.get(d)
                if dv is not None:
                    if dv > 0 and mv > 0:
                        ratio, corr = _unit_correct(mv / dv)
                        if corr:
                            unit_c.append(d)
                        if not (VOL_RATIO_OK[0] <= ratio <= VOL_RATIO_OK[1]):
                            mism.append(f"{d}(量比{ratio:.2f})")
                    elif dv <= 0 and mv > 0:
                        mism.append(f"{d}(日线vol=0,分钟有成交)")
                    elif dv > 0 and mv <= 0:
                        mism.append(f"{d}(日线有成交,分钟无)")
                if d in px_map:
                    bad = [n for n, (x, y) in zip(("开", "高", "低", "收"), zip(px_map[d], (mo, mh, ml, mc)))
                           if x is not None and y is not None and abs(float(x) - float(y)) > PRICE_ABS_TOL]
                    if bad:
                        pmis.append(f"{d}({'/'.join(bad)})")
            line = f"{tag} [{p}] 分钟 {len(m_days)} 天；分钟有而日线无 {len(only_m)} 天"
            print(line + (f"：{_preview(only_m, args.full)}" if only_m else ""))
            if unit_c:
                print(f"{tag} [{p}] [提示] 成交量单位已自动折算 {len(unit_c)} 天：{_preview(unit_c, args.full)}")
            if mism:
                print(f"{tag} [{p}] 量对账不一致 {len(mism)} 天：{_preview(mism, args.full)}")
            if daily_only:
                print(f"{tag} [{p}] 日线有成交而分钟无 {len(daily_only)} 天（分钟缺失，见分钟 --check）："
                      f"{_preview(daily_only, args.full)}")
            if pmis:
                print(f"{tag} [{p}] 价格不一致 {len(pmis)} 天（沪市 2018-08-20 前收盘价为最后一分钟均价等口径差异属正常）："
                      f"{_preview(pmis, args.full)}")

    # —— 分类与判定 ——
    certain_l = sorted(certain)
    if ref_days:
        susp_known = [d for d in no_row if susp_days is not None and d in susp_days]
        suspect = [d for d in no_row if d not in certain and not (susp_days is not None and d in susp_days)]
        if certain_l:
            print(f"{tag}   确定缺失（分钟有数据而日线无行）{len(certain_l)} 天：{_preview(certain_l, args.full)}")
        if susp_known:
            print(f"{tag}   停牌（有 zzshare 停牌记录）{len(susp_known)} 天："
                  f"{_preview(_streaks(susp_known, ref_index), args.full)}")
        if suspect:
            hint = "无停牌记录、" if susp_days is not None else ""
            print(f"{tag}   疑似缺失或停牌（{hint}无分钟证据）{len(suspect)} 天："
                  f"{_preview(_streaks(suspect, ref_index), args.full)}")
        tail = [d for d in no_row if d > dates[-1]]
        if tail:
            print(f"{tag} [提示] 尾部未更新：本地最新 {dates[-1]}，基准最新 {ref_days[-1]}，"
                  f"差 {len(tail)} 个交易日（重跑日线下载可补）")
    elif certain_l:
        print(f"{tag}   确定缺失（分钟有数据而日线无行）{len(certain_l)} 天：{_preview(certain_l, args.full)}")

    problems = row_problems + len(certain_l) + len(suspect)
    ok = problems == 0
    print(f"{tag} 判定：{'完整' if ok else '不完整'}（行级异常 {row_problems}；确定缺失 {len(certain_l)}；"
          f"疑似缺失/停牌 {len(suspect)}；停牌记录 {len(susp_known)}）")
    res = {
        "status": "ok" if ok else "incomplete", "rows": len(dates), "first": dates[0], "last": dates[-1],
        "suspension_rows": n_susp_rows, "dup_rows": n_dup, "row_anomalies": sd, "limit_flags": limit_flags,
        "no_row_days": len(no_row), "certain_missing": certain_l,
        "suspected_missing_or_suspension": suspect, "suspension_known": susp_known,
    }
    return ok, res


# ------------------------------ CLI ------------------------------

def _parse_symbols(raw: str) -> list[str]:
    """'sh600519, 000001, 600519.SH' → ['sh600519', 'sz000001', 'sh600519']；裸代码自动补前缀。"""
    out: list[str] = []
    for s in raw.split(","):
        s = s.strip().lower()
        if not s:
            continue
        if "." in s:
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
        if p not in PERIODS_OK:
            raise SystemExit(f"不支持的分钟周期 {p}（仅 1m/5m）")
        if p not in out:
            out.append(p)
    return out or list(PERIODS_OK)


def main() -> int:
    parser = argparse.ArgumentParser(description="日 K 线完整性检查（只读；基准交易日历对齐 + 分钟对账 + 行级自洽）")
    parser.add_argument("--symbols", type=str, default=None, help="逗号分隔的股票代码（裸代码自动补前缀）")
    parser.add_argument("--symbols-file", type=str, default=None, help="股票清单文件：每行一个，支持 # 注释")
    parser.add_argument("--start", type=str, default=None, help="检查起始 YYYY-MM-DD（默认本地最早日）")
    parser.add_argument("--end", type=str, default=None, help="检查结束 YYYY-MM-DD（默认昨天）")
    parser.add_argument("--ref-symbols", type=str, default=DEFAULT_REF_SYMBOLS,
                        help="交易日基准（各基准 vol>0 日的并集），默认 sh600000,sz000001；传空串跳过对齐检查")
    parser.add_argument("--period", type=str, default="1m,5m", help="参与对账的分钟周期，逗号分隔")
    parser.add_argument("--skip-minute", action="store_true", help="跳过与分钟数据的对账")
    parser.add_argument("--price-check", action="store_true",
                        help="额外比对日线开/高/低/收与分钟首/极值/末（存在口径误报）")
    parser.add_argument("--adjust", type=str, default="none",
                        help="涨跌超限检查所用复权口径（传给 load_kline，如 none/qfq/hfq），默认 none")
    parser.add_argument("--suspend-ref", action="store_true",
                        help="试验性：用 zzshare suspend_d 停牌记录把无行日区分为停牌/疑似缺失")
    parser.add_argument("--full", action="store_true", help="列出全部异常项（默认每类最多 10 项）")
    parser.add_argument("--json", type=str, default=None, help="把结构化结果写入该 JSON 文件")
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
        if args.start:
            datetime.strptime(args.start, "%Y-%m-%d")
        if args.end:
            datetime.strptime(args.end, "%Y-%m-%d")
    except ValueError:
        raise SystemExit("--start/--end 需为 YYYY-MM-DD 格式")
    if args.start and args.end and args.end < args.start:
        raise SystemExit(f"--end({args.end}) 早于 --start({args.start})")
    cutoff = (date.today() - timedelta(days=1)).isoformat()

    ref_symbols = _parse_symbols(args.ref_symbols) if (args.ref_symbols or "").strip() else []
    ref_days = _ref_trading_days(ref_symbols, cutoff) if ref_symbols else None
    if ref_symbols and ref_days is None:
        print(f"[WARN] 基准 {ref_symbols} 日线均不可用 → 跳过交易日对齐检查")
    ref_desc = "无" if not ref_days else f"{','.join(ref_symbols)}（{ref_days[0]}~{ref_days[-1]}，{len(ref_days)} 天）"

    print(f"日线完整性检查 | 股票 {len(symbols)} 只 | 区间 {args.start or '本地最早'} ~ {args.end or cutoff} | "
          f"基准 {ref_desc} | 分钟对账 {'跳过' if args.skip_minute else '/'.join(periods)}")

    results: dict[str, dict] = {}
    all_ok = True
    for sym in symbols:
        print(f"\n===== {sym} =====")
        ok, res = _check_symbol(sym, args, periods, ref_days, cutoff)
        all_ok &= ok
        results[sym] = res

    print("\n===== 汇总 =====")
    for sym, r in results.items():
        verdict = "不可用" if r.get("status") == "unavailable" else ("完整" if r.get("status") == "ok" else "不完整")
        print(f"{sym:<10} | 行 {r.get('rows', 0):>5} | {r.get('first') or '-'} ~ {r.get('last') or '-'} | "
              f"确定缺失 {len(r.get('certain_missing', [])):>3} | 疑似/停牌 {len(r.get('suspected_missing_or_suspension', [])):>3} | "
              f"停牌记录 {len(r.get('suspension_known', [])):>3} | 判定 {verdict}")
    if args.json:
        Path(args.json).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json).write_text(json.dumps({
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "start": args.start, "end": args.end or cutoff, "ref_symbols": ref_symbols,
            "adjust": args.adjust, "periods": periods, "symbols": results,
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"JSON 报告 → {args.json}")
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
