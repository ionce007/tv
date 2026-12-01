# backend/src/api/routes/kline.py
from fastapi import APIRouter, Query, HTTPException
from src.api.controllers.kline_controller import get_kline_data, get_vpvr_data
from src.api.controllers.indicator_controller import get_indicators_data
from src.api.schemas import IndicatorRequest
import polars as pl
from config import DATA_ROOT

router = APIRouter()

@router.get("/kline")
async def get_kline(
    symbol: str, 
    limit: int = 300, 
    before_date: str = None,
    adjust_type: str = "qfq" # <--- 新增复权参数
):
    try:
        data = get_kline_data(symbol, limit, before_date, adjust_type)
        if data is None or len(data) == 0:
            return {"code": 200, "msg": "no more data", "data": []}
        return {"code": 200, "msg": "success", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    
    
# 2. 按需计算指标接口（使用 POST 接收动态参数）
@router.post("/indicators")
async def get_indicators(req: IndicatorRequest):
    try:
        data = get_indicators_data(
            symbol=req.symbol,
            limit=req.limit,
            before_date=req.before_date,
            anchor_date=req.anchor_date,
            indicators=req.indicators,
            adjust_type=req.adjust_type # <--- 传给 controller
        )
        if data is None or len(data) == 0:
            return {"code": 200, "msg": "no more data", "data": []}
        return {"code": 200, "msg": "success", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

# 3. VPVR 接口保持不变
@router.get("/basic_info")
async def get_basic_info(symbol: str = Query(...)):
    basic_file = DATA_ROOT / "basic_info.parquet"
    if not basic_file.exists():
        return {"code": 404, "msg": "基础信息库不存在"}
    df = pl.read_parquet(basic_file).filter(pl.col("tdx_symbol") == symbol)
    if df.is_empty():
        return {"code": 404, "msg": "未找到该股票"}
    return {"code": 200, "data": df.to_dicts()[0]}

# 4. VPVR 接口 (已增加 adjust_type 参数)
@router.get("/vpvr")
async def get_vpvr(
    symbol: str = Query(...), 
    start_date: str = Query(...), 
    end_date: str = Query(...), 
    bins: int = Query(100),
    adjust_type: str = Query("qfq")  # <--- 新增复权参数
):
    try:
        # 将 adjust_type 透传给 controller
        return get_vpvr_data(symbol, start_date, end_date, bins, adjust_type)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))