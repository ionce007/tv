# backend/src/analysis/cvd.py
import os        # ★ vpvr_hist 写回（os.replace 原子替换）
import threading # ★ vpvr_hist 写回锁（按 symbol）

import polars as pl
from pathlib import Path
from config import DATA_ROOT

TICKS_ROOT = DATA_ROOT / "ticks"
CVD_DIR = DATA_ROOT / "daily_cvd"

# ★ 新增：VPVR 日级筹码直方图预计算表（与 kline_controller.py 的 VPVR_HIST_DIR 同一路径）
VPVR_HIST_DIR = DATA_ROOT / "vpvr_hist"

# ★ 新增：vpvr_hist 写回按 symbol 加锁（模块内互斥；与 controller 的跨模块并发见写回函数注释）
_VPVR_HIST_LOCKS: dict[str, threading.Lock] = {}
_VPVR_HIST_LOCKS_GUARD = threading.Lock()


def _aggregate_daily_hist(trade_date: str, ticks: pl.DataFrame) -> pl.DataFrame | None:
    """单日 tick → 0.001 网格筹码直方图（VPVR 预计算表的入库侧生产者）。

    【口径契约】必须与 kline_controller._vpvr_hist_scan 完全一致，否则同一张表会混入两种口径：
    - price > 0 过滤（防 0/负价坏 tick 拖偏价格区间，同时过滤 null）
    - price_level = round(price * 1000) / 1000（绝对价格网格，股票/ETF 精度全覆盖；
      vol/buy_vol/sell_vol 可加和，任意 bins 无损重采样）
    - bs_flag 0=买入 1=卖出（口径同 aggregate_daily_cvd 既有约定 / src/analysis/cvd.py）
    - 列序 [trade_date, price_level, vol, buy_vol, sell_vol]（Utf8 + 4×Float64），
      保证与 controller 写入的旧表 vertical concat 时 schema 一致
    """
    if ticks.is_empty():
        return None
    hist = (
        ticks
        .filter(pl.col("price") > 0)
        .select(
            pl.lit(trade_date).alias("trade_date"),
            (pl.col("price").cast(pl.Float64) * 1000).round().alias("grid"),
            pl.col("vol").cast(pl.Float64).alias("vol"),
            pl.col("bs_flag").cast(pl.Int8).alias("bs_flag"),
        )
        .group_by(["trade_date", "grid"])
        .agg([
            pl.col("vol").sum().alias("vol"),
            pl.when(pl.col("bs_flag") == 0).then(pl.col("vol")).otherwise(0.0).sum().alias("buy_vol"),
            pl.when(pl.col("bs_flag") == 1).then(pl.col("vol")).otherwise(0.0).sum().alias("sell_vol"),
        ])
        .with_columns((pl.col("grid") / 1000).alias("price_level"))
        .select(["trade_date", "price_level", "vol", "buy_vol", "sell_vol"])
    )
    return hist if hist.height > 0 else None


def _writeback_vpvr_hist(symbol: str, hist: pl.DataFrame) -> None:
    """把直方图并入 vpvr_hist（按日 upsert：覆盖所涉日期的旧行，其余日期不动）。

    - 入库/rebuild 是「重算」语义，故该日允许覆盖（区别于 controller 在线写回的「仅增不覆盖」——
      后者补的是历史缺失日，不应重写）
    - 原子替换（tmp + os.replace）+ 按 symbol 锁；tmp 名带 pid/线程 id，
      与 controller 的固定 tmp 名（data.tmp.parquet）天然不冲突
    - 与在线 VPVR 请求线程的跨模块并发：两边输出同口径等价数据 + 原子替换 → 最终一致；
      极端交错下的丢行由 controller 的「缺失日自愈」兜底（下次请求重扫补齐）
    """
    if hist is None or hist.is_empty():
        return
    days = sorted(set(hist["trade_date"].to_list()))
    with _VPVR_HIST_LOCKS_GUARD:
        lock = _VPVR_HIST_LOCKS.setdefault(symbol, threading.Lock())
    lock.acquire()
    try:
        out_dir = VPVR_HIST_DIR / f"symbol={symbol}"
        out_dir.mkdir(parents=True, exist_ok=True)
        f = out_dir / "data.parquet"
        if f.exists():
            old = (
                pl.read_parquet(f)
                .with_columns(pl.col("trade_date").cast(pl.Utf8))
                .filter(~pl.col("trade_date").is_in(days))  # 按日 upsert：移除所涉日期旧行
            )
            combined = pl.concat([old.select(hist.columns), hist], how="vertical") if old.height else hist
        else:
            combined = hist
        combined = combined.sort(["trade_date", "price_level"])
        tmp = f.with_name(f"data.{os.getpid()}.{threading.get_ident()}.tmp.parquet")
        combined.write_parquet(tmp)
        os.replace(tmp, f)  # 原子替换，避免并发读到半截文件
    except Exception as e:
        print(f"[WARN] {symbol} {days[0]}~{days[-1]} 筹码直方图写回失败: {e}")
    finally:
        lock.release()


def aggregate_daily_cvd(
    symbol: str,
    trade_date: str,
    save_hist: bool = True,
    hist_sink: list[pl.DataFrame] | None = None,
) -> dict | None:
    tick_folder = TICKS_ROOT / f"trade_date={trade_date}" / f"symbol={symbol}"
    if not tick_folder.exists():
        return None
    try:
        ticks = pl.read_parquet(tick_folder)
        if ticks.is_empty():
            return None

        # 确保 vol 是 Float64
        ticks = ticks.with_columns(pl.col("vol").cast(pl.Float64))

        # ★【新增】顺手生成当日筹码直方图：ticks 已在内存，group_by 聚合零额外 I/O
        # - save_hist=True（默认，单日增量入库）：即刻写回，在线当日窗口直接毫秒级
        # - save_hist=False + hist_sink（rebuild 批量）：只收集，由调用方循环后一次批量写回
        #   （避免 rebuild 逐日整表重写的 O(N²) 写放大）
        # - 直方图是顺手产物：内部全吞异常，绝不影响 CVD 主流程
        if save_hist:
            try:
                hist = _aggregate_daily_hist(trade_date, ticks)
                if hist is not None:
                    _writeback_vpvr_hist(symbol, hist)
            except Exception as e:
                print(f"[WARN] {symbol} {trade_date} 筹码直方图生成失败: {e}")
        elif hist_sink is not None:
            try:
                hist = _aggregate_daily_hist(trade_date, ticks)
                if hist is not None:
                    hist_sink.append(hist)
            except Exception as e:
                print(f"[WARN] {symbol} {trade_date} 筹码直方图生成失败: {e}")

        agg = ticks.select([
            pl.when(pl.col("bs_flag") == 0).then(pl.col("vol")).otherwise(0.0).sum().alias("buy_vol"),
            pl.when(pl.col("bs_flag") == 1).then(pl.col("vol")).otherwise(0.0).sum().alias("sell_vol"),
        ])
        buy_vol = agg["buy_vol"][0] or 0.0
        sell_vol = agg["sell_vol"][0] or 0.0
        delta = buy_vol - sell_vol

        # 【新增】：以逐笔记录计算日内累积 CVD，用来观察当天的资金力量变化
        # 这里我们直接提取每笔成交的带符号量，做累加
        daily_cvd_series = ticks.with_columns(
            pl.when(pl.col("bs_flag") == 0).then(pl.col("vol"))
            .when(pl.col("bs_flag") == 1).then(-pl.col("vol"))
            .otherwise(0.0).alias("signed_vol")
        ).select(pl.col("signed_vol").cum_sum().alias("daily_cvd")).to_series()

        # 我们可以把最后一个值（收盘时的日内 CVD）作为今天的最终日内 CVD
        daily_cvd_final = daily_cvd_series[-1] if len(daily_cvd_series) > 0 else 0.0

        return {
            "symbol": symbol,
            "trade_date": trade_date,
            "buy_vol": buy_vol,
            "sell_vol": sell_vol,
            "delta": delta,           # 每天的总买卖差额
            "daily_cvd": daily_cvd_final  # 当天内的累积差额（收盘时）
        }

    except Exception as e:
        print(f"[WARN] 计算 {symbol} {trade_date} 的 Delta 失败: {e}")
        return None


def rebuild_cvd_for_symbol(symbol: str):
    """
    针对某只股票，读取所有已下载的逐笔数据，重算全历史 CVD 并保存。
    ★ 顺手重建全历史筹码直方图（VPVR 预计算表）：循环内只收集，循环后一次批量写回。
    """
    print(f"正在为 {symbol} 计算历史 CVD...")
    # 找出该股票所有存在逐笔数据的日期
    date_folders = TICKS_ROOT.glob("trade_date=*")
    results = []
    hists: list[pl.DataFrame] = []  # ★ 收集全历史直方图，循环后一次批量写回
    for folder in date_folders:
        trade_date = folder.name.replace("trade_date=", "")
        # ★ save_hist=False + hist_sink：逐日只收集，批量写回（避免逐日整表重写的写放大）
        res = aggregate_daily_cvd(symbol, trade_date, save_hist=False, hist_sink=hists)
        if res:
            results.append(res)

    # ★【新增】批量写回全历史直方图（一次 IO）
    # 放在 results 判空之前：直方图独立于 CVD 聚合结果，即使 CVD 侧异常也不应丢弃有效直方图
    if hists:
        try:
            _writeback_vpvr_hist(symbol, pl.concat(hists, how="vertical"))
            print(f"[OK] {symbol} 历史筹码直方图已生成，共 {len(hists)} 天。")
        except Exception as e:
            print(f"[WARN] {symbol} 历史直方图批量写回失败: {e}")

    if not results:
        print(f"[INFO] {symbol} 没有可用的逐笔数据。")
        return

    # 转为 Polars 并计算累积 CVD
    df = pl.DataFrame(results).sort("trade_date")
    df = df.with_columns(
        pl.col("delta").cum_sum().alias("cvd")
    )

    # 保存结果到 data/daily_cvd/symbol=xxx/data.parquet
    CVD_DIR.mkdir(parents=True, exist_ok=True)
    out_dir = CVD_DIR / f"symbol={symbol}"
    out_dir.mkdir(parents=True, exist_ok=True)
    df.write_parquet(out_dir / "data.parquet")
    print(f"[OK] {symbol} 历史 CVD 已生成，共 {df.height} 天。")
