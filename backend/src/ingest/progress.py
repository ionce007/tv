# src/ingest/progress.py
"""轻量进度输出。

  - Progress：按条目计数，时间节流 + 原地刷新 + ETA，用于已知总量的循环。
  - Heartbeat：后台线程定期打印心跳，用于无法插入 tick 的长任务，证明进程未卡死。
"""
from __future__ import annotations

import sys
import threading
import time


class Progress:
    def __init__(self, total: int | None, label: str = "",
                 min_interval: float = 1.0, width: int = 30):
        self.total = total
        self.label = label
        self.min_interval = min_interval
        self.width = width
        self.count = 0
        self.t0 = time.perf_counter()
        self._last = 0.0

    def _line(self, suffix: str = "") -> str:
        elapsed = time.perf_counter() - self.t0
        if self.total:
            filled = int(self.width * self.count / self.total)
            bar = "#" * filled + "-" * (self.width - filled)
            pct = self.count / self.total * 100
            eta = ""
            if self.count and elapsed > 0:
                remain = (self.total - self.count) * elapsed / self.count
                eta = f" ETA {remain / 60:.1f}min"
            head = (f"{self.label} [{bar}] {self.count}/{self.total} "
                    f"{pct:5.1f}% 用时 {elapsed / 60:.1f}min{eta}")
        else:
            head = f"{self.label} 已处理 {self.count} 项 用时 {elapsed / 60:.1f}min"
        return head + (f" | {suffix}" if suffix else "")

    def tick(self, item: str = "", force: bool = False) -> None:
        self.count += 1
        now = time.perf_counter()
        if force or now - self._last >= self.min_interval:
            self._last = now
            sys.stdout.write("\r" + self._line(item))
            sys.stdout.flush()

    def done(self, message: str = "完成") -> None:
        sys.stdout.write("\r" + self._line() + "\n")
        if message:
            print(f"[{self.label}] {message}")
        sys.stdout.flush()


class Heartbeat:
    """后台心跳线程：每 interval 秒打印一行，证明主流程仍在运行。

    注意：不要与 Progress 用于同一个任务，心跳会打断原地刷新的进度条。
    """

    def __init__(self, label: str = "", interval: float = 30.0):
        self.label = label
        self.interval = interval
        self._stop = threading.Event()
        self._t0 = 0.0
        self._thread: threading.Thread | None = None

    def _loop(self) -> None:
        while not self._stop.wait(self.interval):
            mins = (time.perf_counter() - self._t0) / 60
            print(f"[心跳] {self.label} 仍在运行，已耗时 {mins:.1f} 分钟", flush=True)

    def __enter__(self) -> "Heartbeat":
        self._t0 = time.perf_counter()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=1)
