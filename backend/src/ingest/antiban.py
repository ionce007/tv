# -*- coding: utf-8 -*-
# ==============================================================================
# 文件名: antiban.py
# 路径: backend/src/ingest/antiban.py
# 功能说明:
#   日线/后复权/日历/状态矩阵共用的防封/防限流（与 scripts/download_minute_bars.py 同一套语义）：
#     ① 节流：任何两次请求间隔 ≥ 1/qps，带 +0~60% 随机抖动
#     ② 退避：单请求失败指数退避重试（2s→4s→8s…封顶 60s），是否再试由调用方决定
#     ③ 熔断冷却：连续 4 次失败 → 冷却 60s
#     ④ 中止保护：单次运行内第 2 次触发冷却 → 中止整个运行（AntiBanAbort，进度已 checkpoint）
#   用法：请求前 await throttle()；成功 ok()；失败 await fail(上下文)（可能抛 AntiBanAbort）
# ==============================================================================
from __future__ import annotations

import asyncio
import time
from random import uniform

MAX_REQ_RETRIES = 5
BACKOFF_BASE = 2.0
BACKOFF_MAX = 60.0
FAIL_STREAK_COOLDOWN = 4
COOLDOWN_SECS = 60.0
MAX_COOLDOWNS = 1


class AntiBanAbort(RuntimeError):
    """触发中止保护：停止整个运行（进度已 checkpoint，冷却/配额重置后重跑即续传）。"""


class AntiBan:
    def __init__(self, qps: float):
        self.interval = 1.0 / max(qps, 0.05)
        self._last = 0.0
        self.consec_fail = 0
        self.cooldowns = 0

    async def throttle(self) -> None:
        now = time.monotonic()
        wait = (self._last + self.interval) - now
        if wait > 0:
            await asyncio.sleep(wait * uniform(1.0, 1.6))
        self._last = time.monotonic()

    def reset_timer(self) -> None:
        self._last = time.monotonic()

    def ok(self) -> None:
        self.consec_fail = 0

    async def fail(self, context: str, nonretry: bool = False) -> None:
        if nonretry:
            raise AntiBanAbort(f"不可重试错误，中止运行：{context}")
        self.consec_fail += 1
        if self.consec_fail >= FAIL_STREAK_COOLDOWN:
            self.cooldowns += 1
            if self.cooldowns > MAX_COOLDOWNS:
                raise AntiBanAbort(
                    f"连续 {FAIL_STREAK_COOLDOWN} 次失败且已冷却 {self.cooldowns - 1} 次仍失败，"
                    f"疑似被封禁/服务异常，中止运行（最后上下文: {context}）。建议：等待 10~30 分钟后重跑（自动续传），或降低 qps。"
                )
            print(f"[AntiBan] 连续失败 {self.consec_fail} 次（{context}），进入 {COOLDOWN_SECS:.0f}s 冷却（第 {self.cooldowns} 次）…")
            await asyncio.sleep(COOLDOWN_SECS * uniform(1.0, 1.3))
            self.consec_fail = 0
        else:
            backoff = min(BACKOFF_BASE * (2 ** (self.consec_fail - 1)), BACKOFF_MAX)
            print(f"[AntiBan] 请求失败（{context}），退避 {backoff:.0f}s 后重试…")
            await asyncio.sleep(backoff * uniform(0.8, 1.2))
        self._last = time.monotonic()


async def run_blocking(fn, /, *args, **kw):
    """在线程里跑同步 SDK（akshare / baostock），不阻塞事件循环。"""
    return await asyncio.to_thread(fn, *args, **kw)
