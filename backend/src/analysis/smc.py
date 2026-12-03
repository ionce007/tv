# ==============================================================================
# 文件名: smc.py
# 功能说明: Smart Money Concepts (SMC) 指标计算
#   包含：市场结构 (BOS/CHoCH)、订单块 (OB)、公允价值缺口 (FVG)、
#        等高等低 (EQH/EQL)、溢价/折价区
# 算法参考: LuxAlgo Smart Money Concepts (TradingView)
# 设计原则:
#   - 纯 Python/NumPy 实现（pivot 追踪含状态机，不适合 Polars 向量化）
#   - pivot 的"确认时间"= pivot_idx + swing_length，避免 lookahead 偏见
#   - 输出为结构化 dict，便于前端按元素渲染
# ==============================================================================

import polars as pl
from typing import Any


def _find_swings(highs: list[float], lows: list[float], swing_length: int) -> list[tuple]:
    """检测 pivot high / pivot low"""
    n = swing_length
    length = len(highs)
    pivots: list[tuple] = []
    for i in range(n, length - n):
        window_high = highs[i - n: i + n + 1]
        if highs[i] == max(window_high) and window_high.count(highs[i]) == 1:
            pivots.append((i, 'H', highs[i], i + n))
        window_low = lows[i - n: i + n + 1]
        if lows[i] == min(window_low) and window_low.count(lows[i]) == 1:
            pivots.append((i, 'L', lows[i], i + n))
    pivots.sort(key=lambda x: (x[3], x[0]))
    return pivots


def _detect_market_structure(
    highs: list[float],
    lows: list[float],
    times: list[str],
    pivots: list[tuple],
) -> list[dict]:
    """追踪市场结构：BOS（顺势突破）/ CHoCH（性质改变的反向突破）"""
    length = len(highs)
    structure: list[dict] = []
    trend = 0
    last_ph: tuple | None = None
    last_pl: tuple | None = None

    pi = 0
    n_pivots = len(pivots)
    for i in range(length):
        while pi < n_pivots and pivots[pi][3] <= i:
            p_idx, p_type, p_price, _ = pivots[pi]
            if p_type == 'H':
                last_ph = (p_idx, p_price)
            else:
                last_pl = (p_idx, p_price)
            pi += 1

        if last_ph is not None and highs[i] > last_ph[1]:
            s_type = 'BOS' if trend >= 0 else 'CHoCH'
            structure.append({
                'type': s_type, 'dir': 'bullish',
                'start_idx': last_ph[0], 'start_time': times[last_ph[0]],
                'end_idx': i, 'end_time': times[i],
                'price': last_ph[1],
            })
            trend = 1
            last_ph = None
        elif last_pl is not None and lows[i] < last_pl[1]:
            s_type = 'BOS' if trend <= 0 else 'CHoCH'
            structure.append({
                'type': s_type, 'dir': 'bearish',
                'start_idx': last_pl[0], 'start_time': times[last_pl[0]],
                'end_idx': i, 'end_time': times[i],
                'price': last_pl[1],
            })
            trend = -1
            last_pl = None

    return structure


def _detect_order_blocks(
    opens: list[float], highs: list[float], lows: list[float],
    closes: list[float], times: list[str],
    structure: list[dict], swing_length: int,
) -> list[dict]:
    """订单块：结构突破时，回看过去 swing_length 根找最后一根反向蜡烛"""
    length = len(closes)
    obs: list[dict] = []

    for ev in structure:
        end_idx = ev['end_idx']
        lookback_start = max(0, end_idx - swing_length)
        ob_idx = None
        if ev['dir'] == 'bullish':
            for j in range(end_idx - 1, lookback_start - 1, -1):
                if closes[j] < opens[j]:
                    ob_idx = j
                    break
        else:
            for j in range(end_idx - 1, lookback_start - 1, -1):
                if closes[j] > opens[j]:
                    ob_idx = j
                    break
        if ob_idx is None:
            continue
        obs.append({
            'dir': ev['dir'],
            'top': float(highs[ob_idx]),
            'bottom': float(lows[ob_idx]),
            'start_time': times[ob_idx],
            'event_type': ev['type'],
            'ob_idx': ob_idx,
            'mitigated': False,
            'mitigated_time': None,
        })

    # mitigation 检测
    for ob in obs:
        ob_i = ob['ob_idx']
        for i in range(ob_i + 1, length):
            if ob['dir'] == 'bullish' and closes[i] < ob['bottom']:
                ob['mitigated'] = True
                ob['mitigated_time'] = times[i]
                break
            elif ob['dir'] == 'bearish' and closes[i] > ob['top']:
                ob['mitigated'] = True
                ob['mitigated_time'] = times[i]
                break

    return obs


def _detect_fvg(
    highs: list[float], lows: list[float], times: list[str],
    threshold_pct: float,
) -> list[dict]:
    """FVG: 三根蜡烛的价格失衡"""
    length = len(highs)
    fvg: list[dict] = []
    for i in range(2, length):
        # Bullish FVG
        if lows[i] > highs[i - 2]:
            gap_top, gap_bottom = lows[i], highs[i - 2]
            gap = gap_top - gap_bottom
            if threshold_pct > 0:
                avg_price = (gap_top + gap_bottom) / 2
                if avg_price > 0 and (gap / avg_price * 100) < threshold_pct:
                    continue
            filled_time = None
            for j in range(i + 1, length):
                if lows[j] <= gap_bottom:
                    filled_time = times[j]
                    break
            # ★ 修复：FVG 起点应对齐 i-2 根K线的突破位
            fvg.append({
                'dir': 'bullish',
                'top': float(gap_top), 'bottom': float(gap_bottom),
                'start_time': times[i - 2],
                'filled': filled_time is not None,
                'filled_time': filled_time,
            })
        # Bearish FVG
        if highs[i] < lows[i - 2]:
            gap_top, gap_bottom = lows[i - 2], highs[i]
            gap = gap_top - gap_bottom
            if threshold_pct > 0:
                avg_price = (gap_top + gap_bottom) / 2
                if avg_price > 0 and (gap / avg_price * 100) < threshold_pct:
                    continue
            filled_time = None
            for j in range(i + 1, length):
                if highs[j] >= gap_top:
                    filled_time = times[j]
                    break
            # ★ 修复：起点对齐
            fvg.append({
                'dir': 'bearish',
                'top': float(gap_top), 'bottom': float(gap_bottom),
                'start_time': times[i - 2],
                'filled': filled_time is not None,
                'filled_time': filled_time,
            })
    return fvg


def _detect_equal_highs_lows(
    pivots: list[tuple], times: list[str],
    tolerance_pct: float,
) -> list[dict]:
    """等高等低: 相邻同类 pivot 价格差 < tolerance_pct"""
    eq: list[dict] = []
    last_h: tuple | None = None
    last_l: tuple | None = None
    for p_idx, p_type, p_price, p_confirmed in pivots:
        if p_type == 'H':
            if last_h is not None:
                avg = (last_h[1] + p_price) / 2
                # ★ 修复：跨度不能太大，这里限制 50 根K线内
                if avg > 0 and abs(p_price - last_h[1]) / avg * 100 < tolerance_pct and (p_idx - last_h[0]) < 50:
                    eq.append({
                        'type': 'EQH',
                        'price': float(avg),
                        'time': times[p_idx],
                        'count': 2,
                    })
            last_h = (p_idx, p_price)
        else:
            if last_l is not None:
                avg = (last_l[1] + p_price) / 2
                if avg > 0 and abs(p_price - last_l[1]) / avg * 100 < tolerance_pct and (p_idx - last_l[0]) < 50:
                    eq.append({
                        'type': 'EQL',
                        'price': float(avg),
                        'time': times[p_idx],
                        'count': 2,
                    })
            last_l = (p_idx, p_price)
    return eq


def _detect_premium_discount(
    highs: list[float], lows: list[float], times: list[str],
    pivots: list[tuple],
) -> dict | None:
    """溢价/折价区"""
    last_h = None
    last_l = None
    for p_idx, p_type, p_price, p_confirmed in pivots:
        if p_type == 'H':
            last_h = (p_idx, p_price, p_confirmed)
        else:
            last_l = (p_idx, p_price, p_confirmed)
    if last_h is None or last_l is None:
        return None

    top = max(last_h[1], last_l[1])
    bottom = min(last_h[1], last_l[1])
    mid = (top + bottom) / 2
    start_idx = max(last_h[2], last_l[2])
    return {
        'top': float(top),
        'bottom': float(bottom),
        'mid': float(mid),
        'start_time': times[start_idx],
        'end_time': None,
    }


def detect_smc_all(
    df: pl.DataFrame,
    swing_length: int = 10,
    fvg_threshold_pct: float = 0.0,
    eq_tolerance_pct: float = 0.1,
    max_obs: int = 10,
    max_fvg: int = 10,
    max_structure: int = 30,
) -> dict:
    """SMC 主入口"""
    if df.is_empty():
        return {}

    df = df.sort("trade_date")
    highs = df["high"].to_list()
    lows = df["low"].to_list()
    opens = df["open"].to_list()
    closes = df["close"].to_list()
    times = [str(t)[:10] for t in df["trade_date"].to_list()]

    pivots = _find_swings(highs, lows, swing_length)
    structure = _detect_market_structure(highs, lows, times, pivots)
    obs = _detect_order_blocks(opens, highs, lows, closes, times, structure, swing_length)
    fvg = _detect_fvg(highs, lows, times, fvg_threshold_pct)
    eqs = _detect_equal_highs_lows(pivots, times, eq_tolerance_pct)
    pd_zone = _detect_premium_discount(highs, lows, times, pivots)

    return {
        'structure': structure[-max_structure:],
        'order_blocks': [
            {k: v for k, v in ob.items() if k != 'ob_idx'}
            for ob in obs[-max_obs:]
        ],
        'fvg': fvg[-max_fvg:],
        'equal_highs_lows': eqs[-5:],
        'premium_discount': pd_zone,
        'meta': {
            'swing_length': swing_length,
            'total_bars': len(df),
            'first_time': times[0] if times else None,
            'last_time': times[-1] if times else None,
        },
    }