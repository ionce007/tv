# config.py
from pathlib import Path

# ===== 数据根目录（项目外，独立磁盘）=====
DATA_ROOT = Path(r"E:\StockData")

# ===== 派生路径 =====
TICKS_ROOT = DATA_ROOT / "ticks"                    # 逐笔数据
KLINE_ROOT = DATA_ROOT / "kline"                    # K 线数据
SYMBOL_CACHE = DATA_ROOT / "symbols.json"           # 标的清单缓存
PROGRESS_FILE = DATA_ROOT / "_progress.json"        # 下载进度（断点续传）

# 确保根目录存在（首次运行自动创建）
DATA_ROOT.mkdir(parents=True, exist_ok=True)

ZZSHARE_SECRET_KEY = "a7894b7f36e2858a41f66ee2bf77c21f92e1d01220f435d1c12f9c55e3ab5775"  #  zzshare 的 token，注册邮箱：ionce@163.com
# ZZSHARE_SECRET_KEY = "02c552ec6c3090e5977949ef8e2620618cb4cd5868335f1520fe6ea5f4ee5ac0"  #  zzshare 的 token，注册邮箱：441619806@qq.com
# ZZSHARE_SECRET_KEY = "0310ccbcb77548146554cfd91b558c90bb9f5f8a94975710ef20c4c5050d6db6"  #  zzshare 的 token，注册邮箱：ioncehm@qq.com
