# backend/src/api/routes/kline.py
from fastapi import APIRouter, Query, HTTPException
from src.api.controllers.kline_controller import get_kline_data, get_vpvr_data
import polars as pl
from config import DATA_ROOT

router = APIRouter()

@router.get("/kline")
async def get_kline(
    symbol: str, 
    limit: int = 300, 
    before_date: str = None, 
    anchor_date: str = None,
    sma_period: int = 20,   # 容忍旧版本前端多传的参数
    kdj_period: int = 9     # 容忍旧版本前端多传的参数
):
    try:
        data = get_kline_data(symbol, limit, before_date, anchor_date)
        if data is None or len(data) == 0:
            return {"code": 200, "msg": "no more data", "data": []}
        return {"code": 200, "msg": "success", "data": data}
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/basic_info")
async def get_basic_info(symbol: str = Query(...)):
    basic_file = DATA_ROOT / "basic_info.parquet"
    if not basic_file.exists():
        return {"code": 404, "msg": "基础信息库不存在"}
    
    df = pl.read_parquet(basic_file).filter(pl.col("tdx_symbol") == symbol)
    if df.is_empty():
        return {"code": 404, "msg": "未找到该股票"}
        
    return {"code": 200, "data": df.to_dicts()[0]}

@router.get("/vpvr")
async def get_vpvr(symbol: str = Query(...), start_date: str = Query(...), end_date: str = Query(...), bins: int = Query(100)):
    try:
        return get_vpvr_data(symbol, start_date, end_date, bins)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))