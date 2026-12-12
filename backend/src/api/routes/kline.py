# backend/src/api/routes/kline.py
from fastapi import APIRouter, Query, HTTPException
from src.api.controllers.kline_controller import get_kline_data, get_vpvr_data, get_ticks_data
from src.api.controllers.indicator_controller import get_indicators_data
from ..controllers.smc_controller import get_smc_data
from src.api.schemas import IndicatorRequest
import polars as pl
from config import DATA_ROOT

router = APIRouter()

@router.get("/kline")
async def get_kline(
    symbol: str,
    limit: int = 300,
    before_date: str = None,
    adjust_type: str = "qfq"  # <--- 新增复权参数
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
            adjust_type=req.adjust_type  # <--- 传给 controller
        )
        if data is None or len(data) == 0:
            return {"code": 200, "msg": "no more data", "data": []}
        return {"code": 200, "msg": "success", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

# 3. 基础信息接口
@router.get("/basic_info")
async def get_basic_info(symbol: str = Query(...)):
    basic_file = DATA_ROOT / "basic_info.parquet"
    if not basic_file.exists():
        return {"code": 404, "msg": "基础信息库不存在"}
    df = pl.read_parquet(basic_file).filter(pl.col("tdx_symbol") == symbol)
    if df.is_empty():
        return {"code": 404, "msg": "未找到该股票"}
    return {"code": 200, "data": df.to_dicts()[0]}

# 4. VPVR 接口
# ==============================================================================
# 修改说明（VPVR 性能优化）:
# - async def → def：VPVR 冷路径是同步 Polars 扫描，async 下扫描期间会阻塞
#   事件循环；改同步 def 后 FastAPI 自动放入线程池，冷计算期间其它接口保持响应
#   （口径与下方 /ticks 的同步 def 一致）
# - bins 默认 300 → 100：与前端 VolumeProfile 的实际请求参数对齐
# ==============================================================================
@router.get("/vpvr")
def get_vpvr(
    symbol: str = Query(...),
    start_date: str = Query(...),
    end_date: str = Query(...),
    bins: int = Query(100),
    adjust_type: str = Query("qfq")  # <--- 仅作接口对齐，controller 内部强制真实价格
):
    try:
        # 将 adjust_type 透传给 controller（仅接口对齐，不影响计算口径）
        return get_vpvr_data(symbol, start_date, end_date, bins, adjust_type)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

# 5. SMC (Smart Money Concepts) 接口
# swing_length: swing 检测窗口（pivot 前后各看 N 根），默认 10，越小越灵敏
@router.get("/smc")
async def get_smc(
    symbol: str = Query(...),
    limit: int = Query(300),
    before_date: str | None = Query(None),
    adjust_type: str = Query("qfq"),
    swing_length: int = Query(10)
):
    try:
        data = get_smc_data(symbol, limit, before_date, adjust_type, swing_length)
        if data is None:
            return {"code": 200, "msg": "no data", "data": None}
        return {"code": 200, "msg": "success", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

# 6. 逐笔成交聚合接口（LIQ 指标 Delta 数据源，约定见 HANDOF §5）
# 前端 tickData.ts：GET /ticks?symbol=&start_date=&end_date= （8s 超时）
# 返回 {code:200, data:[{time, price, volume, side}]} —— 按「交易日×方向」聚合
# 6. 逐笔成交聚合接口（LIQ Delta 数据源）—— 同步 def：FastAPI 自动放入线程池，
# 重聚合期间不阻塞事件循环（其它接口保持响应）
@router.get("/ticks")
def get_ticks(
    symbol: str = Query(...),
    start_date: str = Query(...),
    end_date: str = Query(...),
    refresh: bool = Query(False, description="跳过 TTL 缓存强制重算"),
):
    try:
        data = get_ticks_data(symbol, start_date, end_date, refresh=refresh)
        if not data:
            return {"code": 200, "msg": "no tick data", "data": []}
        return {"code": 200, "msg": "success", "data": data}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
