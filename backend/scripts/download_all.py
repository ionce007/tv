# -*- coding: utf-8 -*-
# ==============================================================================
# 文件名: download_all.py
# 路径: backend/scripts/download_all.py
# 功能说明:
# 日线数据链路统一入口：
# basic      AxData stock_basic_info_exchange 全市场基础信息 → basic_info.parquet
#            （股票池来源；--symbols / --symbols-file 精确增补，本地无表或未命中时自动全市场兜底）
# calendar   交易日历冒烟：zzshare trade_days 强制联网一次并写 kline/calendar/trading_days.json
#            （之后各步只读本地缓存：够新不联网、不够新才刷新、联网失败回退缓存并 WARN —— 见 trade_calendar.py）
# status     BaoStock 上市信息 + 状态矩阵（逐交易日 query_all_stock，断点续传）—— 唯一必须连 BaoStock 的模式
# full       全市场全量：日线 + 后复权（pytdxdata Adjust.HFQ）各一次「上市日 → 至今」日期区间请求，库内分页取齐；
#            已完成（meta full_done + fetch_mode=range）即跳过，--symbols 指定的 = 强制全覆盖
# incremental 增量补缺：尾部 + 中部缺口 + 旧翻页版（最早只到 ~2023-08）自动全量；后复权随之更新；完整则 0 请求
# check      只读完整性检查（日线 + 后复权），有问题退出码 1
# 依赖口径：full / incremental / check 默认只读本地证据 —— 上市/退市日（stock_basic_baostock.parquet）、
#            状态矩阵（kline/calendar/status*）—— 不连 BaoStock，只有 TDX 不可达才失败。
#            --with-bs 才联网：刷新上市信息、补状态矩阵（BaoStock 18:00 后才有当日状态）、TDX 缺口用 BaoStock 当日 K 线兜底。
#            无状态矩阵（或覆盖止于 15 天前）时按「交易日历 + 上市日」判定：停牌日无法区分 → 计入疑似，不判失败。
# TdxData 每次运行使用临时缓存目录：库内「复权 K 线 TTL 1 天 / 日线当天」会把盘中未定稿的当日 bar 缓存到结算后，
# 跨运行复用缓存会让回刷拿不到定稿值；临时目录保留本次运行内的去重，运行结束即删除
# 退出码：0 全部成功 / 1 检查不完整 / 2 有失败或中止（AntiBanAbort 时进度已落盘，重跑同一命令续传）
# ==============================================================================
import argparse
import asyncio
import shutil
import sys
import tempfile
from collections import Counter
from datetime import date, datetime, timedelta
from src.ingest.antiban import AntiBan, AntiBanAbort
from src.ingest.common import (MANIFEST_FILE, STATUS_DIR, as_of_trading_day, bs_ready_day, now_iso, parse_symbols, read_symbols_file, write_json)
from src.ingest.trade_calendar import load_trading_days
from src.ingest.progress import Heartbeat
from src.ingest import basic_info as bi
from src.ingest import bulk, history_hfq, stock_status, trade_calendar

STATUS_START_DEFAULT = "1990-12-19" # 状态矩阵默认起点（与分钟线起点一致；--status-start 1990-01-01 可扩展）
RECENT_STATUS_DAYS = 45 # 增量/检查模式自动补最近多少个自然日的状态日
STATUS_STALE_DAYS = 15 # 本地状态矩阵覆盖止于 as-of 15 天前 → 不采用（陈旧矩阵会把整段尾部当成未验证缺口）


def _merge_symbols(args) -> list[str]:
    syms = parse_symbols(args.symbols) if args.symbols else []
    if args.symbols_file:
        for s in read_symbols_file(args.symbols_file):
            if s not in syms:
                syms.append(s)
    return syms


def _print_summary(key: str, part: dict) -> None:
    if part and "status" in next(iter(part.values()), {}):
        print(f"===== {key} 汇总 ===== {dict(Counter(v.get('status') for v in part.values()))}")


def _load_status_index_local(as_of: str):
    """只读本地状态矩阵（不联网）。缺失 / 不可读 / 覆盖止于 STATUS_STALE_DAYS 天前 → None，
    判定退回「交易日历 + 上市日」口径（停牌日计入疑似，不判失败）。"""
    if not STATUS_DIR.exists():
        return None
    try:
        status = stock_status.load_status_index()
    except Exception as e:
        print(f"[WARN] 本地状态矩阵不可用（{type(e).__name__}: {e}）→ 仅按交易日历与上市日判定")
        return None
    hi = getattr(status, "coverage", (None, None))[1] if status is not None else None
    if hi and as_of and (date.fromisoformat(as_of) - date.fromisoformat(str(hi)[:10])).days > STATUS_STALE_DAYS:
        print(f"[status] 本地状态矩阵止于 {hi}，距 as-of {as_of} 超过 {STATUS_STALE_DAYS} 天 → 不采用（运行 status 或加 --with-bs 补齐）")
        return None
    return status


async def _amain(args) -> int:
    mode = args.mode
    # ---- basic：股票基础信息（AxData stock_basic_info_exchange，官方交易所口径）----
    # symbols 为空 -> 一次请求全市场刷新；非空 -> 精确补拉（本地无表 / 未命中时自动全市场兜底）。
    if mode == "basic":
        return bi.run_basic(symbols=_merge_symbols(args))

    # ---- calendar：强制联网一次并覆盖写缓存（冒烟读缓存会「假通过」）----
    if mode == "calendar":
        return trade_calendar.run_calendar_smoke()

    # ---- 以下模式需要日历：本地缓存优先，不够新才联网，联网失败回退缓存并 WARN ----
    trading_days = load_trading_days()
    as_of = as_of_trading_day(trading_days)
    bs_ready = bs_ready_day(trading_days)
    print(f"交易日历 {trading_days[0]} ~ {trading_days[-1]}（{len(trading_days)} 个交易日）| as-of {as_of} | BaoStock 就绪日 {bs_ready}")

    antiban_bs = AntiBan(args.qps_bs)
    session = None

    async def get_session():
        nonlocal session
        if session is None:
            session = stock_status.BaoStockSession()
            await asyncio.to_thread(session.login)
        return session

    cache_dir = None
    try:
        # ---- status：唯一必须连 BaoStock 的模式 ----
        if mode == "status":
            sess = await get_session()
            await stock_status.refresh_stock_basic(sess, antiban_bs)
            days = [d for d in trading_days if args.status_start <= d <= (bs_ready or "")]
            st = await stock_status.collect_status(days, antiban_bs, sess, force=args.force)
            if st["done"] or not stock_status.done_status_days():
                stock_status.load_status_index()
            return 0 if not st["failed"] else 2

        need_daily, need_hfq = not args.hfq_only, not args.skip_hfq
        universe = bulk.load_stock_symbols()
        wanted = _merge_symbols(args)
        symbols = list(wanted) if wanted else list(universe) # 复制：避免 --with-indexes 污染强制列表
        if not symbols:
            raise SystemExit("basic_info.parquet 不存在：先运行 `python -m scripts.download_all basic`（或用 --symbols 指定）")
        if args.with_indexes:
            symbols += [s for s in bulk.INDEX_SYMBOLS if s not in symbols]
        if args.max_symbols:
            symbols = symbols[:args.max_symbols]
        print(f"模式 {mode} | 股票 {len(symbols)} 只（基础信息共 {len(universe)}）| 指定强制全覆盖 {len(wanted)}")

        # ---- 证据：默认只读本地（不连 BaoStock）；--with-bs 才联网刷新上市信息 / 补状态矩阵 ----
        basic = stock_status.load_stock_basic()
        status, ensure, refreshed = None, None, False
        if args.with_bs:
            sess = await get_session()
            if not basic or mode != "check":
                await stock_status.refresh_stock_basic(sess, antiban_bs)
                basic = stock_status.load_stock_basic()
                refreshed = True
            if need_daily:
                start = args.status_start if mode == "full" else (datetime.fromisoformat(bs_ready or as_of) - timedelta(days=RECENT_STATUS_DAYS)).isoformat()[:10]
                print(f"[status] 联网补状态矩阵 {start} ~ {bs_ready or as_of}（full 模式自 {STATUS_START_DEFAULT} 起约 3900 次请求、~40 分钟；--status-start 可缩短）")
                ensure = await stock_status.ensure_status_days(trading_days, antiban_bs, sess, start, bs_ready or as_of)
                status = stock_status.load_status_index()
        if need_daily and not args.with_bs:
            status = _load_status_index_local(as_of)
        if need_daily:
            if status is not None and getattr(status, "coverage", (None, None))[0]:
                print(f"状态矩阵：{status.coverage[0]} ~ {status.coverage[1]}（{len(status.days)} 天）" + (f"；本次补 {ensure['done']} 天" if ensure else "；本地只读（--with-bs 联网补齐）"))
            else:
                print("[status] 无可用状态矩阵 → 按「交易日历 + 上市日」判定（停牌日无法区分，计入疑似；精确判定请运行 status 或加 --with-bs）")
        print(f"上市/退市信息：{len(basic)} 只（{'联网刷新' if refreshed else '本地'}；缺的股票自 1990-12-19 起取，TDX 只返回上市后的行）")

        manifest = {"mode": mode, "generated_at": now_iso(), "as_of": as_of, "bs_ready": bs_ready, "symbols": len(symbols), "force_symbols": wanted,
                    "evidence": {"basic": len(basic), "status_days": len(getattr(status, "days", []) or []) if status is not None else 0, "with_bs": args.with_bs},
                    "daily": {}, "hfq": {}, "aborted": None}
        rc = 0
        if need_daily and mode == "check":
            with Heartbeat("check 完整性校验"):
                ok, results = bulk.run_check(symbols, trading_days, status, basic, as_of, args.full_report)
            rc = 0 if ok else 1
            manifest["daily"] = {s: {k: v for k, v in r.items() if k in ("ok", "rows", "first", "last", "head_missing", "unknown")} | {"missing": len(r.get("missing", [])), "tail": len(r.get("tail", []))} for s, r in results.items()}
            manifest["daily_all_ok"] = ok
        if need_hfq and mode == "check":
            ok, results = history_hfq.run_check(symbols, args.full_report)
            rc = rc or (0 if ok else 1)
            manifest["hfq"] = {s: {"ok": r["ok"], "rows": r["rows"], "missing": len(r["missing"]), "affine_bad": len(r["affine_bad"]), "events": r["events"]} for s, r in results.items()}
            manifest["hfq_all_ok"] = ok
        _print_summary("daily", manifest["daily"])
        _print_summary("hfq", manifest["hfq"])
        if mode == "check":
            write_json(MANIFEST_FILE, manifest)
            print(f"manifest → {MANIFEST_FILE}")
            return rc

        from pytdxdata import TdxData
        cache_dir = tempfile.mkdtemp(prefix="tdxcache_")
        antiban_tdx = AntiBan(args.qps_tdx)
        async with TdxData(cache_dir=cache_dir) as td:
            if need_daily:
                with Heartbeat(f"{mode} 日线下载"):
                    res = await bulk.run_daily(symbols, mode, wanted, td, antiban_tdx, trading_days, status, basic, as_of, session)
                manifest["daily"] = res
                if any(r.get("status") in ("failed", "partial") for r in res.values()):
                    rc = 2
            if need_hfq:
                res = await history_hfq.run_hfq(symbols, mode, wanted, td, antiban_tdx, basic, as_of)
                manifest["hfq"] = res
                if any(r.get("status") in ("failed", "partial") for r in res.values()):
                    rc = 2
        _print_summary("daily", manifest["daily"])
        _print_summary("hfq", manifest["hfq"])
        write_json(MANIFEST_FILE, manifest)
        print(f"manifest → {MANIFEST_FILE}")
        return rc
    except AntiBanAbort as e:
        print(f"\n[ABORT] {e}\n进度已 checkpoint，重跑同一命令自动续传。")
        return 2
    finally:
        if cache_dir:
            shutil.rmtree(cache_dir, ignore_errors=True)
        if session is not None:
            try:
                await asyncio.to_thread(session.logout)
            except Exception:
                pass


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description="日线（TDX）+ 后复权（TDX Adjust.HFQ）+ 基础信息（AxData）下载/检查；交易日历 / 状态矩阵（BaoStock）为辅助证据")
    p.add_argument("mode", nargs="?", default="incremental", choices=["basic", "calendar", "status", "full", "incremental", "check"])
    p.add_argument("--symbols", help="逗号分隔代码（裸代码自动补前缀）；basic = 精确增补这些股票；" "full 模式下 = 强制全覆盖这些股票")
    p.add_argument("--symbols-file", help="清单文件（每行一个，# 注释）")
    p.add_argument("--status-start", default=STATUS_START_DEFAULT, help="状态矩阵起点 YYYY-MM-DD，默认 1990-12-19")
    p.add_argument("--force", action="store_true", help="status：重抓已存在的状态日")
    p.add_argument("--with-indexes", action="store_true", help="附带下载主要指数日线（指数不做复权、不查状态）")
    p.add_argument("--skip-hfq", action="store_true", help="只处理原始日线")
    p.add_argument("--hfq-only", action="store_true", help="只处理后复权（需原始日线已存在）")
    p.add_argument("--with-bs", action="store_true", help="联网用 BaoStock 辅助：刷新上市信息、补状态矩阵、TDX 缺口用 BaoStock 当日 K 线兜底。默认不连，只读本地")
    p.add_argument("--qps-tdx", type=float, default=4.0, help="TDX 请求频率（原始日线与后复权共用；库内分页按并发 4 折算）")
    p.add_argument("--qps-bs", type=float, default=2.0, help="BaoStock 请求频率")
    p.add_argument("--max-symbols", type=int, default=0, help="只处理前 N 只（试跑）")
    p.add_argument("--full-report", action="store_true", help="check：列出全部问题项")
    args = p.parse_args(argv)
    try:
        return asyncio.run(_amain(args))
    except (KeyboardInterrupt, asyncio.CancelledError):
        # 单次 Ctrl+C 的正常出口。走到这里说明 _amain 的各层 finally 已执行完毕
        # （含 BaoStock logout），已写入的日文件全部有效，重跑同一命令即断点续传。
        # 兼收 CancelledError：3.11+ 仅在 task.uncancel()==0 时才转成 KeyboardInterrupt。
        stock_status.request_stop() # 通知仍在重试休眠中的工作线程立即退出
        print("\n[中断] 收到 Ctrl+C：已完成的部分均已落盘，重跑同一命令可从断点继续", flush=True)
        return 130 # 128+SIGINT，与真实错误码区分


if __name__ == "__main__":
    sys.exit(main())
