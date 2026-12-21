# -*- coding: utf-8 -*-
"""探针：count 语义 —— 一次 get_bars 请求在不同 count 下返回多少根、到哪一年。"""
import asyncio
import shutil
import tempfile

from pytdxdata import TdxData
from pytdxdata.models import KlinePeriod


async def main() -> None:
    cd = tempfile.mkdtemp(prefix="probe_")
    try:
        async with TdxData(cache_dir=cd) as td:
            for n in (800, 2400, 4800, 10000):
                b = await td.get_bars(["sh600000"], KlinePeriod.DAY, count=n)
                if b:
                    print(n, "->", len(b), b[0].datetime.strftime("%Y-%m-%d"), "..", b[-1].datetime.strftime("%Y-%m-%d"))
                else:
                    print(n, "-> 0 根")
                await asyncio.sleep(1.0)
    finally:
        shutil.rmtree(cd, ignore_errors=True)


asyncio.run(main())
