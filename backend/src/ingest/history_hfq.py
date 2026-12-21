# -*- coding: utf-8 -*-
# ==============================================================================
# 文件名: history_hfq.py
# 路径: backend/src/ingest/history_hfq.py
# 功能说明:
#   后复权日线下载 / 完整性检查。源：pytdxdata get_bars(adjust=Adjust.HFQ)（通达信服务端复权，MAC 通道）
#   落盘 kline/period=day_hfq/symbol=xxx/data.parquet（与原始日线同 schema；vol/amount 为服务端返回值，
#   通达信复权只调价格、量额不变——检查中以原始日线量对账确认）+ meta.json
#   复用 bulk 的翻页 / 补缺 / 尾部函数（period=day_hfq, adjust=HFQ）：
#     全量：翻页到上市日，每页落盘 + meta（断点续传）；--force 重翻
#     增量：后复权对历史日期稳定（新除权事件只改其后的 (a,b)），因此只补「原始日线有、后复权无」的区间 + 尾部
#   完整性检查（以原始日线为对照，验证因子链自洽）：
#     覆盖   原始日线每个交易日都应有后复权行（缺失 → 不完整）；后复权有而日线无 → 提示「日线可能缺行」
#     仿射   同一天 hfq 与 raw 应满足 hfq = a·raw + b（送转为乘法、现金分红为加法，合并仍是仿射），
#           (a,b) 只在除权日变化 → 用前后两个「无事件邻日」拟合 (a,b) 预测当天开高低收，残差 > max(0.03, 1%×价) → 异常
#           （除权日窗口、一字板、价格大幅跳出的日子不可判定 → 只计数）
#     跳变/事件数 仅统计 (a,b) 变化点个数（≈除权除息次数）供人工核对
#     量     hfq vol vs 日线 vol 相差 >2% → 提示（源内口径差异，不判失败）；价格 ≤ 0 → 提示
#     全程与原始价相同 → 提示「从未除权 或 服务端未执行复权」
# ==============================================================================
from __future__ import annotations

import polars as pl
from pytdxdata.models import Adjust

from src.ingest import bulk
from src.ingest.antiban import AntiBan, AntiBanAbort
from src.ingest.common import DAY_PERIOD, HFQ_PERIOD, is_index, load_meta, now_iso, preview, read_local, save_meta, write_local

VOL_TOL = 0.02
FIT_MIN_RANGE = 0.01             # 当日 raw 开高低收极差 ≥ 1% 均价 才做 (a,b) 拟合
A_REL_TOL, B_ABS_TOL = 0.02, 0.03
RESID_FLOOR, RESID_REL = 0.03, 0.01


def _fit(xs: list[float], ys: list[float]) -> tuple[float, float, float, float] | None:
    """最小二乘仿射拟合 → (a, b, raw 均价, raw 极差)；极差太小（一字板）不可辨识返回 None。"""
    mx, my = sum(xs) / 4.0, sum(ys) / 4.0
    r = max(xs) - min(xs)
    if r < FIT_MIN_RANGE * mx:
        return None
    sxx = sum((x - mx) ** 2 for x in xs)
    if sxx <= 0:
        return None
    a = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    return a, my - a * mx, mx, r


def check_hfq(sym: str) -> dict:
    raw = read_local(DAY_PERIOD, sym)
    hfq = read_local(HFQ_PERIOD, sym)
    res = {"symbol": sym, "rows": 0, "first": None, "last": None, "missing": [], "extra": 0, "affine_bad": [],
           "event_windows": 0, "untestable": 0, "events": 0, "same_as_raw": 0, "nonpos": 0, "vol_mismatch": 0,
           "gaps": [], "need_full": False, "need_tail": False, "tail_count": 0, "ok": False, "notes": []}
    if raw is None or raw.height == 0:
        res["notes"].append("原始日线缺失，先下载日线")
        return res
    if hfq is None or hfq.height == 0:
        res.update(need_full=True)
        return res
    raw_dates = raw["trade_date"].to_list()
    h_dates = hfq["trade_date"].to_list()
    res.update(rows=hfq.height, first=h_dates[0], last=h_dates[-1])
    hset = set(h_dates)
    missing = sorted(set(raw_dates) - hset)
    res["missing"] = missing
    res["extra"] = len(hset - set(raw_dates))
    if res["extra"]:
        res["notes"].append(f"后复权有而原始日线无 {res['extra']} 天 → 原始日线可能缺行")
    res["tail_count"] = sum(1 for d in raw_dates if d > h_dates[-1])
    if missing:
        idx = {d: i for i, d in enumerate(raw_dates)}
        for d in missing:
            if res["gaps"] and idx[d] == idx[res["gaps"][-1][1]] + 1:
                res["gaps"][-1] = (res["gaps"][-1][0], d)
            else:
                res["gaps"].append((d, d))
    res["need_full"] = not bulk.full_done_range(load_meta(HFQ_PERIOD, sym))   # 旧翻页版 full_done 不算（最早只到 ~2023-08）
    res["need_tail"] = res["tail_count"] > 0

    j = hfq.join(raw.select(["trade_date", "open", "high", "low", "close", "vol"]).rename(
        {"open": "ro", "high": "rh", "low": "rl", "close": "rc", "vol": "rv"}), on="trade_date", how="inner").sort("trade_date")
    if j.height:
        rows = j.select(["trade_date", "open", "high", "low", "close", "ro", "rh", "rl", "rc", "vol", "rv"]).iter_rows()
        recs = [(d, (o, h, l, c), (ro, rh, rl, rc), v, rv) for d, o, h, l, c, ro, rh, rl, rc, v, rv in rows]
        fits = [_fit(xs, ys) for _, xs, ys, _, _ in recs]
        res["same_as_raw"] = sum(1 for _, xs, ys, _, _ in recs if all(abs(x - y) < 1e-9 for x, y in zip(xs, ys)))
        res["nonpos"] = sum(1 for _, ys, _, _, _ in recs if min(ys) <= 0)
        res["vol_mismatch"] = sum(1 for _, _, _, v, rv in recs if rv and abs(v - rv) > max(rv * VOL_TOL, 200.0))
        n = len(recs)
        for t in range(1, n - 1):
            d, xs, ys = recs[t][0], recs[t][1], recs[t][2]
            mean_t = sum(xs) / 4.0
            b_tol = max(B_ABS_TOL, RESID_REL * mean_t)
            fp, fn, ft = fits[t - 1], fits[t + 1], fits[t]
            if ft is not None:                                   # 事件计数：(a,b) 相对前一日变化并保持
                fprev = fits[t - 1]
                if fprev is not None and (abs(ft[0] - fprev[0]) > A_REL_TOL * abs(ft[0]) + 1e-9 or abs(ft[1] - fprev[1]) > b_tol):
                    res["events"] += 1
            if fp is None or fn is None:
                res["untestable"] += 1
                continue
            if abs(fp[0] - fn[0]) > A_REL_TOL * abs(fn[0]) + 1e-9 or abs(fp[1] - fn[1]) > b_tol:
                res["event_windows"] += 1                        # 邻日之间有除权事件，当天无法判定
                continue
            mx_ref, r_ref = (fp[2] + fn[2]) / 2.0, max(fp[3], fn[3])
            if abs(mean_t - mx_ref) > 2 * r_ref:
                res["untestable"] += 1                           # 当天价格跳出邻日范围，拟合误差放大
                continue
            a, b = (fp[0] + fn[0]) / 2.0, (fp[1] + fn[1]) / 2.0
            tol = max(RESID_FLOOR, RESID_REL * mean_t)
            if any(abs(y - (a * x + b)) > tol for x, y in zip(xs, ys)):
                res["affine_bad"].append(d)
    if res["same_as_raw"] == j.height and j.height >= 100:
        res["notes"].append("后复权价与原始价全程相同：该股从未除权除息，或服务端未执行复权（核对 --adjust 参数/服务器）")
    if res["nonpos"]:
        res["notes"].append(f"后复权价 ≤ 0 共 {res['nonpos']} 行（服务端复权口径问题，仅提示）")
    if res["vol_mismatch"]:
        res["notes"].append(f"成交量与原始日线相差 >2% 共 {res['vol_mismatch']} 天（仅提示）")
    if res["events"]:
        res["notes"].append(f"(a,b) 变化点 {res['events']} 个（≈除权除息次数，可与 get_xdxr 核对）")
    res["ok"] = not missing and not res["affine_bad"]
    return res


async def run_hfq(symbols: list[str], mode: str, force_symbols: list[str], td, antiban: AntiBan,
                  basic: dict, as_of: str, start_newest: bool = True) -> dict[str, dict]:
    force_set, want_full = set(force_symbols), mode == "full"
    todo = [s for s in symbols if not is_index(s)]
    print(f"[hfq] 后复权（pytdxdata adjust=HFQ）：{len(todo)} 只（指数不做复权）")
    out: dict[str, dict] = {}
    todo_full, todo_inc, planned = [], [], {}
    for sym in todo:
        try:
            chk = check_hfq(sym)
        except Exception as e:
            out[sym] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}
            continue
        planned[sym] = chk
        if want_full or sym in force_set or chk["need_full"]:
            todo_full.append(sym)
        elif chk["gaps"] or chk["need_tail"]:
            todo_inc.append(sym)
        else:
            out[sym] = {"status": "skipped", "rows": chk["rows"], "last": chk["last"], "ok": chk["ok"],
                        "affine_bad": len(chk["affine_bad"]), "notes": chk["notes"]}
    print(f"[hfq] 全量 {len(todo_full)}、补缺/尾部 {len(todo_inc)}、跳过 {sum(1 for v in out.values() if v.get('status') == 'skipped')}")
    for sym in todo_full:
        try:
            st = await bulk.download_full(td, sym, antiban, period=HFQ_PERIOD, adjust=Adjust.HFQ,
                                          force=(sym in force_set), list_date=(basic.get(sym) or {}).get("ipo_date"),
                                          start_newest=start_newest)
            after = check_hfq(sym) if st["full_done"] else planned.get(sym, {})
            out[sym] = {"status": "ok" if (st["full_done"] and after.get("ok")) else "partial", "mode": "full",
                        "pages": st["pages"], "bars": st["bars"], "rows": after.get("rows", 0),
                        "first": after.get("first"), "last": after.get("last"), "missing": len(after.get("missing", [])),
                        "affine_bad": len(after.get("affine_bad", [])), "events": after.get("events", 0), "notes": after.get("notes", [])}
            if st.get("skipped") and (planned[sym]["gaps"] or planned[sym]["need_tail"]):
                out.pop(sym, None)            # 让后面的 todo_inc 循环重新判定
                todo_inc.append(sym)
        except AntiBanAbort:
            raise
        except Exception as e:
            out[sym] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}
    filled: dict[str, int] = {}
    tail_items: list[tuple[str, int]] = []
    for sym in todo_inc:
        chk = planned[sym]
        n_bars = 0
        try:
            for g0, g1 in chk["gaps"]:
                bars = await bulk._get_bars_range(td, antiban, f"[{sym}][hfq]", sym, g0, g1, adjust=Adjust.HFQ)
                if bars:
                    df = bulk._bars_to_df(bars, sym).filter((pl.col("trade_date") >= g0) & (pl.col("trade_date") <= g1))
                    if df.height:
                        write_local(HFQ_PERIOD, sym, df)
                        n_bars += df.height
            filled[sym] = n_bars
            if chk["need_tail"]:
                tail_items.append((sym, chk["tail_count"]))
        except AntiBanAbort:
            raise
        except Exception as e:
            out[sym] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}
    if tail_items:
        try:
            res = await bulk.download_tail_batch(td, tail_items, antiban, as_of, period=HFQ_PERIOD, adjust=Adjust.HFQ)
        except AntiBanAbort:
            raise
        except Exception as e:
            res = {s: {"status": "failed", "error": f"{type(e).__name__}: {e}"} for s, _ in tail_items}
        for s, _ in tail_items:
            filled[s] = filled.get(s, 0) + res.get(s, {}).get("tail_bars", 0)
            if res.get(s, {}).get("status") == "partial":
                out.setdefault(s, res[s])
    for sym in todo_inc:
        if sym in out:
            continue
        try:
            after = check_hfq(sym)
            save_meta(HFQ_PERIOD, sym, {"source": "tdx", "adjust": "hfq", "updated_at": now_iso()})
            out[sym] = {"status": "ok" if after["ok"] else "partial", "mode": "incremental", "bars": filled.get(sym, 0),
                        "rows": after["rows"], "last": after["last"], "missing": len(after["missing"]),
                        "affine_bad": len(after["affine_bad"]), "notes": after["notes"]}
        except Exception as e:
            out[sym] = {"status": "failed", "error": f"{type(e).__name__}: {e}"}
    return out


def run_check(symbols: list[str], full_report: bool = False) -> tuple[bool, dict]:
    all_ok, results = True, {}
    for sym in symbols:
        if is_index(sym):
            continue
        chk = check_hfq(sym)
        results[sym] = chk
        all_ok &= chk["ok"]
        verdict = "完整" if chk["ok"] else "不完整"
        print(f"[{sym}] 后复权 {chk['rows']} 行 {chk.get('first') or '-'} ~ {chk.get('last') or '-'} | 缺失 {len(chk['missing'])}、尾部 {chk['tail_count']}"
              f"、仿射异常 {len(chk['affine_bad'])}、事件窗口 {chk['event_windows']}/不可判 {chk['untestable']}、变化点 {chk['events']}"
              f"、多余 {chk['extra']}、量不一致 {chk['vol_mismatch']} → {verdict}")
        items = [f"{d}(缺失)" for d in chk["missing"]] + [f"{d}(仿射)" for d in chk["affine_bad"]]
        if items:
            print(f"    {', '.join(map(str, items)) if full_report else preview(items)}")
        for n in chk["notes"]:
            print(f"    [提示] {n}")
    return all_ok, results
