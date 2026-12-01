# backend/src/api/schemas.py
# 定义前端发起指标计算请求时的数据格式，用 Pydantic 接收动态字典

from pydantic import BaseModel
from typing import Dict, Any, Optional

class IndicatorRequest(BaseModel):
    symbol: str
    limit: int = 300
    before_date: Optional[str] = None
    anchor_date: Optional[str] = None
    # 核心：动态接收指标参数
    indicators: Dict[str, Any]
    adjust_type: str = "qfq" # <--- 新增