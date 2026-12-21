# backend/src/api/controllers/kline_controller.py
import os        # ticks / vpvr_hist 写回（os.replace 原子替换）
import threading # ticks 写回锁 / VPVR 缓存锁 / vpvr_hist 写回锁 / 后台补算线程
import time      # ticks TTL 缓存 / VPVR TTL 缓存 / 冷路径耗时埋点

import polars as pl
from datetime import date
from pathlib import Path  # ★ 新增
from config import DATA_ROOT

# 引入改名后的 load_kline
from src.analysis.price_adjust import load_kline
from src.analysis.indicators import calc_all_indicators, add_anchored_vwap, add_ttm_squeeze


# 直接在文件中定义路径变量
BASIC_INFO_FILE = DATA_ROOT / "basic_info.parquet"
CVD_DIR = DATA_ROOT / "daily_cvd"
CAPITAL_CHANGES_FILE = DATA_ROOT / "capital_changes.parquet"
TICKS_DIR = DATA_ROOT / "ticks"  # ★ 新增（与 cvd.py 的 TICKS_ROOT 同一目录）
VPVR_HIST_DIR = DATA_ROOT / "vpvr_hist"  # ★ 新增：日级筹码直方图预计算表（VPVR v4）

# ★ 新增：单次查询最多处理的逐笔分区数（约 2.4 年，防止超长窗口拖垮 8s 超时）
# 注：仅用于 /ticks；VPVR 不截断窗口（截断会返回看似正常实则缺数据的筹码分布）
_TICKS_MAX_DAYS = 600


def get_kline_data(symbol: str, limit: int, before_date: str | None = None, adjust_type: str = "qfq"):
    try:
        # 1. 根据复权类型加载数据
        df = load_kline(symbol, adjust_type=adjust_type)
        if df.is_empty():
            return None

        # 2. 计算基础指标
        df = calc_all_indicators(df)
        df = add_ttm_squeeze(df)

        # 3. 计算 AVWAP
        df = add_anchored_vwap(df)

        # ================= 核心修复：换手率计算 =================
        # 换手率绝不能用复权后的数据去算，必须用不复权的成交量和股本
        from src.analysis.price_adjust import load_kline as load_raw_kline
        df_raw = load_raw_kline(symbol, adjust_type="none").select(["trade_date", "vol"])

        # 把原始 vol 列合并进来（覆盖掉复权算出来的 vol，防止后复权把成交量也放大了）
        df = df.drop("vol").join(df_raw, on="trade_date", how="left")

        tdx_symbol_val = symbol
        current_float_shares = 0.0
        if BASIC_INFO_FILE.exists():
            basic_df = pl.read_parquet(BASIC_INFO_FILE).filter(pl.col("tdx_symbol") == tdx_symbol_val)
            if not basic_df.is_empty():
                current_float_shares = (basic_df["float_shares"][0] or 0.0)

        shares_df = pl.DataFrame()
        if CAPITAL_CHANGES_FILE.exists():
            shares_df = pl.read_parquet(CAPITAL_CHANGES_FILE).filter(pl.col("tdx_symbol") == tdx_symbol_val)
            if not shares_df.is_empty():
                df = df.with_columns(pl.col("trade_date").cast(pl.Utf8)).sort("trade_date")
                shares_df = shares_df.with_columns(pl.col("change_date").cast(pl.Utf8)).sort("change_date")

                df = df.join_asof(
                    shares_df.select(["change_date", "prev_float_shares", "new_float_shares"]),
                    left_on="trade_date",
                    right_on="change_date",
                    strategy="backward"
                )

                first_event_prev = shares_df["prev_float_shares"][0] if len(shares_df) > 0 and shares_df["prev_float_shares"][0] > 0 else current_float_shares
                fallback_shares = first_event_prev if first_event_prev > 0 else current_float_shares

                df = df.with_columns(
                    pl.coalesce([pl.col("new_float_shares"), pl.lit(fallback_shares)]).alias("current_float_shares")
                )

                df = df.with_columns(
                    pl.when(pl.col("current_float_shares") <= 0)
                    .then(fallback_shares)
                    .otherwise(pl.col("current_float_shares"))
                    .alias("current_float_shares")
                )
            else:
                df = df.with_columns(pl.lit(current_float_shares).alias("current_float_shares"))

        # 【修复】：vol 单位是手（100股），流通股本是股，需要乘 100 再算比例，最后乘 100 转百分比
        df = df.with_columns([
            pl.when(pl.col("current_float_shares") > 0)
            .then((pl.col("vol") * 10000 / pl.col("current_float_shares") )*100)
            .otherwise(0.0)
            .alias("turnover_rate")
        ])

        drop_cols = ["change_date", "prev_float_shares", "new_float_shares", "current_float_shares"]
        df = df.drop([c for c in drop_cols if c in df.columns])

        # ================= 换手率计算结束 =================

        # 4. 合并 CVD 等 (保持原有逻辑)
        cvd_file = CVD_DIR / f"symbol={symbol}" / "data.parquet"
        if cvd_file.exists():
            cvd_df = pl.read_parquet(cvd_file).select(["trade_date", "cvd", "delta"])
            df = df.join(cvd_df, on="trade_date", how="left")
        else:
            df = df.with_columns([
                pl.lit(None).cast(pl.Float64).alias("cvd"),
                pl.lit(None).cast(pl.Float64).alias("delta")
            ])

        # 5. 过滤和返回
        if before_date:
            df_slice = df.filter(pl.col("trade_date") < before_date)
        else:
            df_slice = df

        if df_slice.height == 0:
            return []

        df_result = df_slice.tail(limit)

        float_cols = [c for c, t in zip(df_result.columns, df_result.dtypes) if t == pl.Float64]
        df_result = df_result.with_columns([
            pl.col(c).fill_nan(None) for c in float_cols
        ])

        return df_result.to_dicts()

    except Exception as e:
        import traceback
        print(f"[ERROR] kline {tdx_symbol_val}: {e!r}")
        traceback.print_exc()
        return []


def _collect_lazy(lf: pl.LazyFrame) -> pl.DataFrame:
    """兼容多版本 Polars 的 collect：优先流式执行（降低大窗口聚合内存峰值），失败自动降级普通 collect。
    ★ v4 起为共享工具：VPVR 直方图扫描（_vpvr_hist_scan）与 /ticks 聚合共用，故上移至两段之前。"""
    attempts = ({"engine": "streaming"}, {"streaming": True}, {})
    for i, kwargs in enumerate(attempts):
        try:
            return lf.collect(**kwargs)
        except Exception:
            if i == len(attempts) - 1:
                raise
            continue
    return lf.collect()


# ================= VPVR 数据接口（v4.1：预计算 + 写回自愈 + 长窗估算垫场） =================
# ==============================================================================
# 修改说明（VPVR 性能优化全弧 v1→v4.1）:
# - v1：/vpvr 同步 def（见 routes/kline.py）+ 进程内 TTL 缓存
# - v2：日线降级循环向量化（Python 双层循环 → Polars，口径逐 bin 等价）
# - v3：TTL 300s→1h（EOD 数据一天一变）+ 冷路径耗时埋点
# - v4（治本，与 /ticks v2 同款架构）：
#   · 查询：窗口内预计算表（vpvr_hist/symbol=*/data.parquet）→ 跨日合并 → 重采样到任意 bins（毫秒级）
#   · 自愈：仅窗口内缺失日扫原始 tick 单遍补齐并写回；下次同窗口直接命中
# - v4.1（长窗首访提速，K 线出图后不再等秒级 tick 扫描）：
#   · 短窗（缺失日 ≤ _VPVR_SYNC_MAX_DAYS）：请求期同步扫描，亚秒级精确
#   · 长窗（缺失日 > _VPVR_SYNC_MAX_DAYS）：立即返回日线估算（estimated=true），
#     后台线程补算真实直方图写回；前端短后重取即替换为精确分布
#   · 写回锁改阻塞排队（后台线程与请求线程并发写回不丢数据）
#   · 估算结果不进 TTL 缓存（否则轮询重取永远命中估算值）
# 【核心原则】：VPVR 是筹码真实分布，永远不使用复权价计算！
# adjust_type 仅作接口对齐，内部强制计算真实成交价。
# ==============================================================================

_VPVR_CACHE: dict[tuple[str, str, str, int], tuple[float, dict]] = {}
_VPVR_CACHE_TTL = 3600.0  # v3：EOD 数据一天一变，300s → 1h
_VPVR_CACHE_MAX = 128
_VPVR_CACHE_LOCK = threading.Lock()


def _vpvr_cache_get(key: tuple[str, str, str, int]) -> dict | None:
    with _VPVR_CACHE_LOCK:
        hit = _VPVR_CACHE.get(key)
        if hit is None:
            return None
        created, value = hit
        if time.time() - created > _VPVR_CACHE_TTL:
            _VPVR_CACHE.pop(key, None)
            return None
        return value


def _vpvr_cache_put(key: tuple[str, str, str, int], value: dict) -> None:
    # 不缓存明确的错误结果，避免瞬时 I/O 故障被放大
    if value.get("error"):
        return
    with _VPVR_CACHE_LOCK:
        if key not in _VPVR_CACHE and len(_VPVR_CACHE) >= _VPVR_CACHE_MAX:
            oldest = min(_VPVR_CACHE, key=lambda k: _VPVR_CACHE[k][0])
            _VPVR_CACHE.pop(oldest, None)
        _VPVR_CACHE[key] = (time.time(), value)


# —— v4 预计算表写回锁（v4.1 改阻塞排队：后台补算线程与请求线程并发写回时逐个排队）——
_VPVR_WB_LOCKS: dict[str, threading.Lock] = {}
_VPVR_WB_LOCKS_GUARD = threading.Lock()

# —— v4.1 长窗首访策略：短窗同步扫描 / 长窗估算垫场 + 后台补算 ——
_VPVR_SYNC_MAX_DAYS = 40  # 缺失日 ≤ 此值：请求期同步扫描（亚秒级）；超过则估算+后台补算
_VPVR_WARM_INFLIGHT: set[tuple[str, str, str]] = set()
_VPVR_WARM_LOCK = threading.Lock()


def _vpvr_hist_file(symbol: str) -> Path:
    return VPVR_HIST_DIR / f"symbol={symbol}" / "data.parquet"


def _vpvr_window_days(symbol: str, start_date: str, end_date: str) -> list[str]:
    """窗口内含该股票 tick 分区的交易日列表（升序）。"""
    if not TICKS_DIR.exists():
        return []
    days = []
    for day_dir in TICKS_DIR.glob("trade_date=*"):
        day = day_dir.name.removeprefix("trade_date=")
        if start_date <= day <= end_date and (day_dir / f"symbol={symbol}").is_dir():
            days.append(day)
    return sorted(days)


def _vpvr_hist_read(symbol: str, start_date: str, end_date: str) -> tuple[pl.DataFrame, set[str]]:
    """读窗口内预计算行。返回 (窗口内行, 已覆盖交易日集合)；表不存在/读失败返回 (空表, 空集)。"""
    f = _vpvr_hist_file(symbol)
    if not f.exists():
        return pl.DataFrame(), set()
    try:
        df = (
            pl.read_parquet(f)
            .with_columns(pl.col("trade_date").cast(pl.Utf8))
            .filter((pl.col("trade_date") >= start_date) & (pl.col("trade_date") <= end_date))
        )
        return df, set(df["trade_date"].unique().to_list())
    except Exception:
        return pl.DataFrame(), set()


def _vpvr_hist_scan(symbol: str, days: list[str]) -> pl.DataFrame | None:
    """只扫缺失日的 tick 分区，产出日级 0.001 网格筹码直方图（单遍、流式）。
    网格说明：price_level = round(price*1000)/1000（价格绝对网格，覆盖股票/ETF 精度）；
    vol/buy_vol/sell_vol 均可加和，任意 bins 重采样无损耗。"""
    lfs = []
    for d in days:
        sym_dir = TICKS_DIR / f"trade_date={d}" / f"symbol={symbol}"
        if not sym_dir.exists():
            continue
        lfs.append(
            pl.scan_parquet(str(sym_dir / "*.parquet"))
            # price>0：防 0/负价坏 tick 把价格区间拖到 0（同时过滤 null）
            .filter(pl.col("price") > 0)
            .select(
                pl.lit(d).alias("trade_date"),
                (pl.col("price").cast(pl.Float64) * 1000).round().alias("grid"),
                pl.col("vol").cast(pl.Float64).alias("vol"),
                pl.col("bs_flag").cast(pl.Int8).alias("bs_flag"),
            )
        )
    if not lfs:
        return None
    agg = _collect_lazy(
        pl.concat(lfs).group_by(["trade_date", "grid"]).agg([
            pl.col("vol").sum().alias("vol"),
            pl.when(pl.col("bs_flag") == 0).then(pl.col("vol")).otherwise(0.0).sum().alias("buy_vol"),
            pl.when(pl.col("bs_flag") == 1).then(pl.col("vol")).otherwise(0.0).sum().alias("sell_vol"),
        ])
    )
    # grid 整数 → 浮点价位（同一整数除法结果确定，后续按值 group 无误差）
    # 显式 select 统一列序，保证与磁盘旧表 vertical concat 的 schema 一致
    return (
        agg.with_columns((pl.col("grid") / 1000).alias("price_level"))
        .select(["trade_date", "price_level", "vol", "buy_vol", "sell_vol"])
    )


def _vpvr_hist_writeback(symbol: str, df: pl.DataFrame) -> None:
    """把缺失日直方图并入预计算表（仅增不覆盖、原子替换、按 symbol 锁）。
    v4.1：锁改为阻塞排队——后台补算线程与请求线程并发写回时逐个排队，不丢数据。
    成功后下次访问该窗口直接命中（毫秒级）。失败仅告警，不影响本次返回。"""
    if df.is_empty():
        return
    with _VPVR_WB_LOCKS_GUARD:
        lock = _VPVR_WB_LOCKS.setdefault(symbol, threading.Lock())
    lock.acquire()  # 阻塞排队（锁内仅一次读旧表+写新表，几十 ms 级）
    try:
        f = _vpvr_hist_file(symbol)
        f.parent.mkdir(parents=True, exist_ok=True)
        if f.exists():
            old = pl.read_parquet(f).with_columns(pl.col("trade_date").cast(pl.Utf8))
            have = sorted(set(old["trade_date"].to_list()))
            add = df.filter(~pl.col("trade_date").is_in(have)) if have else df
            if add.is_empty():
                return
            combined = pl.concat([old.select(df.columns), add], how="vertical")
        else:
            combined = df
        combined = combined.sort(["trade_date", "price_level"])
        tmp = f.with_name(f.stem + ".tmp.parquet")
        combined.write_parquet(tmp)
        os.replace(tmp, f)  # 原子替换，避免并发读到半截文件
    except Exception as e:
        print(f"[WARN] vpvr_hist 写回失败（{symbol}）: {e}")
    finally:
        lock.release()


def _vpvr_warm_background(symbol: str, start_date: str, end_date: str, days: list[str]) -> None:
    """后台线程补算窗口缺失日的真实直方图并写回（自愈）。
    in-flight 集合防止重复起线程；写回锁阻塞排队保证与请求线程并发时不丢数据。"""
    key = (symbol, start_date, end_date)
    with _VPVR_WARM_LOCK:
        if key in _VPVR_WARM_INFLIGHT:
            return
        _VPVR_WARM_INFLIGHT.add(key)

    def run():
        try:
            scanned = _vpvr_hist_scan(symbol, days)
            if scanned is not None and scanned.height > 0:
                _vpvr_hist_writeback(symbol, scanned)
        except Exception as e:
            print(f"[WARN] VPVR 后台补算失败（{symbol} {start_date}~{end_date}）: {e}")
        finally:
            with _VPVR_WARM_LOCK:
                _VPVR_WARM_INFLIGHT.discard(key)

    threading.Thread(target=run, name=f"vpvr-warm-{symbol}", daemon=True).start()


def _vpvr_resample(hist: pl.DataFrame, bins: int) -> dict:
    """跨日合并 0.001 网格直方图，重采样到 bins（毫秒级）。"""
    agg = hist.group_by("price_level").agg([
        pl.col("vol").sum().alias("vol"),
        pl.col("buy_vol").sum().alias("buy"),
        pl.col("sell_vol").sum().alias("sell"),
    ])
    min_price = float(agg["price_level"].min())
    max_price = float(agg["price_level"].max())
    if max_price <= min_price:
        return {"min_price": min_price, "max_price": max_price, "profile": []}
    bin_size = (max_price - min_price) / bins
    result = (
        agg.with_columns(
            ((pl.col("price_level") - min_price) / bin_size)
            .floor().clip(0, bins - 1).cast(pl.Int32).alias("bin_idx")
        )
        .group_by("bin_idx")
        .agg([
            pl.col("vol").sum().alias("vol"),
            pl.col("buy").sum().alias("buy"),
            pl.col("sell").sum().alias("sell"),
        ])
        .with_columns((min_price + (pl.col("bin_idx") + 0.5) * bin_size).alias("price"))
        .sort("bin_idx")
    )
    poc_row = result.sort("vol", descending=True).head(1)
    return {
        "min_price": min_price,
        "max_price": max_price,
        "poc": poc_row["price"][0] if poc_row.height > 0 else None,
        "profile": result.to_dicts(),
    }


def _get_vpvr_data_uncached(symbol, start_date, end_date, bins=100, adjust_type="qfq"):
    """冷路径（v4.1）：短窗请求期同步扫描；长窗首访立即返回日线估算（estimated 标记），
    后台线程补算真实直方图写回，前端短后重取即命中完整表。
    首访窗口承担一次扫描成本；此后该窗口永久毫秒级（含进程重启后）。
    【核心原则】VPVR 是筹码真实分布，永远不使用复权价计算；
    参数 adjust_type 仅作接口对齐，内部强制计算真实成交价。"""
    # ① 预计算优先（毫秒级）
    hist, have_days = _vpvr_hist_read(symbol, start_date, end_date)

    # ② 缺失日补齐（不截断窗口：截断会返回看似正常、实则缺数据的筹码分布）
    missing = [d for d in _vpvr_window_days(symbol, start_date, end_date) if d not in have_days]
    if missing:
        if len(missing) <= _VPVR_SYNC_MAX_DAYS:
            # 短窗：请求期同步扫描（亚秒级），扫完即精确
            try:
                scanned = _vpvr_hist_scan(symbol, missing)
                if scanned is not None and scanned.height > 0:
                    _vpvr_hist_writeback(symbol, scanned)
                    hist = scanned if hist.is_empty() else pl.concat([hist, scanned], how="vertical")
            except Exception as e:
                print(f"VPVR 缺失日扫描失败，转日线估算: {e}")
            if hist.height > 0:
                return _vpvr_resample(hist, bins)
        else:
            # 长窗首访：不等待全窗口扫描——估算垫场 + 后台补算
            _vpvr_warm_background(symbol, start_date, end_date, missing)
            est = get_vpvr_fallback(symbol, start_date, end_date, bins, adjust_type="none")
            if isinstance(est, dict) and not est.get("error"):
                est["estimated"] = True
            return est

    if hist.height > 0:
        return _vpvr_resample(hist, bins)

    # ③ 窗口内无任何 tick：日线估算（非首访垫场，无 estimated 标记，行为同前）
    return get_vpvr_fallback(symbol, start_date, end_date, bins, adjust_type="none")


def get_vpvr_fallback(symbol, start_date, end_date, bins, adjust_type="none"):
    """降级方案：强制用不复权日线估算真实筹码（v2：双层循环已向量化）"""
    try:
        # 【核心】无论前端传什么，这里强制加载 "none" (不复权) 的日线
        df = load_kline(symbol, adjust_type="none")
        if df.is_empty():
            return {"error": "no data", "profile": []}

        df = df.filter((pl.col("trade_date") >= start_date) & (pl.col("trade_date") <= end_date))
        if df.is_empty():
            return {"error": "no data in range", "profile": []}

        min_price = df["low"].min()
        max_price = df["high"].max()
        if max_price == min_price:
            return {"min_price": min_price, "max_price": max_price, "profile": []}

        bin_size = (max_price - min_price) / bins

        # v2 向量化：某根K线对其内部含 bin 中心的每个 bin 贡献 vol / max(1, 覆盖bin数)
        # 口径与原 Python 双层循环逐 bin 等价（b0/b1 为该K线覆盖的首/末 bin 中心）
        rows = (
            df.select(
                ((pl.col("low") - min_price) / bin_size - 0.5).ceil().clip(0, bins - 1).cast(pl.Int64).alias("b0"),
                ((pl.col("high") - min_price) / bin_size - 0.5).floor().clip(0, bins - 1).cast(pl.Int64).alias("b1"),
                pl.col("vol").alias("vol"),
                pl.max_horizontal(
                    pl.lit(1),
                    ((pl.col("high") - pl.col("low")) / bin_size).cast(pl.Int64) + 1,
                ).alias("n"),
            )
            .select(
                pl.col("vol") / pl.col("n"),
                pl.int_ranges(pl.col("b0"), pl.col("b1") + 1).alias("bin_idx"),
            )
            .explode("bin_idx")
            .group_by("bin_idx")
            .agg(pl.col("vol").sum().alias("vol"))
            .sort("bin_idx")
        )
        # 与旧实现的唯一差异：零成交量的 bin 不再占位输出（可视化无感、payload 更小）
        result = [
            {
                "bin_idx": int(i),
                "price": min_price + (i + 0.5) * bin_size,
                "vol": v,
                "buy": v / 2,
                "sell": v / 2,
            }
            for i, v in zip(rows["bin_idx"].to_list(), rows["vol"].to_list())
        ]
        result_df = pl.DataFrame(result)
        poc_row = result_df.sort("vol", descending=True).head(1)
        poc_price = poc_row["price"][0] if poc_row.height > 0 else None

        return {
            "min_price": min_price,
            "max_price": max_price,
            "poc": poc_price,
            "profile": result
        }

    except Exception as e:
        return {"error": str(e), "profile": []}


def get_vpvr_data(symbol: str, start_date: str, end_date: str, bins: int = 100, adjust_type: str = "qfq"):
    """带 TTL 缓存的 VPVR 对外入口（v4.1：短窗同步 / 长窗估算垫场+后台补算）。
    缓存 key 不含 adjust_type：VPVR 永远按真实价格计算，复权类型不影响结果。"""
    bins = max(1, min(int(bins), 1000))
    key = (symbol, start_date, end_date, bins)

    cached = _vpvr_cache_get(key)
    if cached is not None:
        return cached

    # v3 观测埋点：est 区分「估算垫场」与「精算命中」；
    # uncached 可区分「预计算命中（毫秒级）」与「短窗同步扫描（亚秒级）」量级
    t0 = time.perf_counter()
    result = _get_vpvr_data_uncached(symbol, start_date, end_date, bins, adjust_type)
    print(
        f"[VPVR] {symbol} {start_date}~{end_date} bins={bins} "
        f"uncached={(time.perf_counter() - t0) * 1000:.0f}ms "
        f"est={1 if result.get('estimated') else 0} "
        f"bins_out={len(result.get('profile') or [])}"
    )
    # 估算结果不缓存：否则前端轮询重取会命中估算值，永远等不到精算结果
    if not result.get("error") and not result.get("estimated"):
        _vpvr_cache_put(key, result)
    return result


# ==============================================================================
# 修改说明（新增 /ticks：LIQ Delta 逐笔数据源接口）:
# - get_ticks_data：按「交易日 × 买卖方向」聚合窗口内逐笔成交，
#   返回结构与 frontend/src/services/tickData.ts 约定兼容（前端零改动）
# - 买卖口径与 src/analysis/cvd.py 一致：bs_flag 0=买入 1=卖出
# （os / time / threading 已上移至文件顶部；_collect_lazy 已上移为共享工具）
# ==============================================================================

# ==============================================================================
# 修改说明（/ticks 提速 v2：预计算优先 + TTL 缓存 + 缺失日写回自愈）:
# - 读取顺序反转：daily_cvd 预计算表（毫秒级）优先，仅对表内缺失的日期扫描原始逐笔
# - 进程内 TTL 缓存：同 (symbol, start, end) 60s 内直接返回
# - 即时聚合的缺失日写回 daily_cvd（原子替换 + 按 symbol 锁），下次探测毫秒级命中
# ==============================================================================

_TICKS_CACHE: dict[tuple[str, str, str], tuple[float, list[dict]]] = {}  # ★ (symbol,start,end) -> (时间戳, rows)
_TICKS_CACHE_TTL = 60.0
_TICKS_CACHE_MAX = 64

_TICKS_WB_LOCKS: dict[str, threading.Lock] = {}
_TICKS_WB_LOCKS_GUARD = threading.Lock()


def _ticks_writeback(symbol: str, new_rows: list[dict]) -> None:
    """把即时聚合出的缺失日期行并入 daily_cvd（仅增不覆盖、原子替换）。
    成功后下次 /ticks 探测直接命中预计算表。失败仅告警，不影响本次返回。"""
    with _TICKS_WB_LOCKS_GUARD:
        lock = _TICKS_WB_LOCKS.setdefault(symbol, threading.Lock())
        if not lock.acquire(blocking=False):
            return  # 已有并发写者在处理，跳过（下次探测自动补齐）
    try:
        new_df = pl.DataFrame(new_rows)
        # 列序与 cvd.py rebuild 输出一致
        out_dir = CVD_DIR / f"symbol={symbol}"
        out_dir.mkdir(parents=True, exist_ok=True)
        f = out_dir / "data.parquet"
        if f.exists():
            old = pl.read_parquet(f).with_columns(pl.col("trade_date").cast(pl.Utf8))
            have = set(old["trade_date"].to_list())
            add = new_df.filter(~pl.col("trade_date").is_in(sorted(have))) if have else new_df
            if add.is_empty():
                return
            combined = pl.concat([old.select(new_df.columns), add], how="vertical")
        else:
            combined = new_df
        combined = combined.sort("trade_date").with_columns(pl.col("delta").cum_sum().alias("cvd"))
        tmp = f.with_name(f.stem + ".tmp.parquet")
        combined.write_parquet(tmp)
        os.replace(tmp, f)  # 原子替换，避免并发读到半截文件
    except Exception as e:
        print(f"[WARN] daily_cvd 写回失败（{symbol}）: {e}")
    finally:
        lock.release()


def get_ticks_data(symbol: str, start_date: str, end_date: str, refresh: bool = False) -> list[dict]:
    """GET /ticks 控制器 —— LIQ Delta 逐笔数据源。返回约定不变：
    { code:200, data:[{ time, price, volume, side }] }，按「交易日×方向」聚合。"""
    if start_date > end_date:
        return []

    key = (symbol, start_date, end_date)
    if not refresh:
        hit = _TICKS_CACHE.get(key)
        if hit and time.time() - hit[0] < _TICKS_CACHE_TTL:
            return hit[1]

    rows: list[dict] = []

    # ---------- ① daily_cvd 预计算表优先（毫秒级） ----------
    cvd_days: set[str] = set()
    cvd_file = CVD_DIR / f"symbol={symbol}" / "data.parquet"
    if cvd_file.exists():
        try:
            cdf = (
                pl.read_parquet(cvd_file)
                .with_columns(pl.col("trade_date").cast(pl.Utf8))
                .filter((pl.col("trade_date") >= start_date) & (pl.col("trade_date") <= end_date))
            )
            for r in cdf.iter_rows(named=True):
                day = str(r["trade_date"])[:10]
                cvd_days.add(day)
                b = float(r.get("buy_vol") or 0.0)
                s = float(r.get("sell_vol") or 0.0)
                # price=0.0：side 显式给出，前端不用 price 判向（见 tickData.ts）
                if b > 0:
                    rows.append({"time": day, "price": 0.0, "volume": b, "side": "buy"})
                if s > 0:
                    rows.append({"time": day, "price": 0.0, "volume": s, "side": "sell"})
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f"[WARN] /ticks 读取 daily_cvd 失败（{symbol}）: {e}")

    # ---------- ② 仅聚合 daily_cvd 缺失日期的原始分区 ----------
    missing: list[tuple[str, Path]] = []
    if TICKS_DIR.exists():
        for folder in TICKS_DIR.glob("trade_date=*"):
            day = folder.name.replace("trade_date=", "")
            if not (start_date <= day <= end_date) or day in cvd_days:
                continue
            sym_dir = folder / f"symbol={symbol}"
            if sym_dir.exists() and any(sym_dir.glob("*.parquet")):
                missing.append((day, sym_dir))

        missing.sort(key=lambda x: x[0])
        if len(missing) > _TICKS_MAX_DAYS:
            print(f"[WARN] /ticks 缺失分区 {len(missing)} 个，仅处理最近 {_TICKS_MAX_DAYS} 个")
            missing = missing[-_TICKS_MAX_DAYS:]

    wb_rows: list[dict] = []
    if missing:
        try:
            lfs = [
                pl.scan_parquet(str(sym_dir / "*.parquet")).select(
                    pl.lit(i).cast(pl.Int32).alias("day_idx"),
                    pl.col("bs_flag").cast(pl.Int8),
                    pl.col("vol").cast(pl.Float64),
                    (pl.col("price").cast(pl.Float64) * pl.col("vol").cast(pl.Float64)).alias("pv"),
                )
                for i, (_d, sym_dir) in enumerate(missing)
            ]
            agg = _collect_lazy(
                pl.concat(lfs).group_by("day_idx").agg([
                    pl.when(pl.col("bs_flag") == 0).then(pl.col("vol")).otherwise(0.0).sum().alias("buy_vol"),
                    pl.when(pl.col("bs_flag") == 1).then(pl.col("vol")).otherwise(0.0).sum().alias("sell_vol"),
                    pl.col("vol").sum().alias("total_vol"),
                    pl.col("pv").sum().alias("pv_sum"),
                ]).sort("day_idx")
            )
            for r in agg.iter_rows(named=True):
                day = missing[r["day_idx"]][0]
                total = float(r["total_vol"] or 0.0)
                if total <= 0:
                    continue
                b = float(r["buy_vol"] or 0.0)
                s = float(r["sell_vol"] or 0.0)
                vwap = round(float(r["pv_sum"] or 0.0) / total, 4)
                if b > 0:
                    rows.append({"time": day, "price": vwap, "volume": b, "side": "buy"})
                if s > 0:
                    rows.append({"time": day, "price": vwap, "volume": s, "side": "sell"})
                wb_rows.append({
                    "symbol": symbol,
                    "trade_date": day,
                    "buy_vol": b,
                    "sell_vol": s,
                    "delta": b - s,
                    "daily_cvd": b - s,  # 口径同 cvd.py：收盘时日内累积 = 当日差额
                })
        except Exception as e:
            import traceback
            traceback.print_exc()
            print(f"[WARN] /ticks 原始逐笔聚合失败（{symbol} {start_date}~{end_date}）: {e}")

    # ---------- ③ 缺失日写回（best-effort，自愈） ----------
    if wb_rows:
        _ticks_writeback(symbol, wb_rows)

    rows.sort(key=lambda x: (x["time"], 0 if x["side"] == "buy" else 1))

    # ---------- ④ TTL 缓存 ----------
    if len(_TICKS_CACHE) >= _TICKS_CACHE_MAX:
        oldest = min(_TICKS_CACHE, key=lambda k: _TICKS_CACHE[k][0])
        _TICKS_CACHE.pop(oldest, None)

    _TICKS_CACHE[key] = (time.time(), rows)
    return rows
