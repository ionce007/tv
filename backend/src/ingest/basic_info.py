"""
股票基础信息下载 —— AxData 官方交易所口径（替代 akshare / 东方财富）。

## 改造原因
akshare 的 stock_zh_a_spot_em / stock_individual_info_em 走东财 push2 行情服务：
请求量大（全市场 1 次 + 逐股 N 次），频繁触发 Push2RateLimitError（IP 临时限流，
首次约 5 分钟、反复触发 40 分钟以上），且东财接口常改版。
现改走 AxData `stock_basic_info_exchange`（provider: axdata.source.exchange，
信任级 official，源为各交易所官方公开资料）。

## 接口要点（与官方文档一致）
- HTTP POST /v1/request/stock_basic_info_exchange，查一次返回一次（非订阅）。
- 入参全部可选：exchange=SSE/SZSE/BSE（不传=全部交易所，官方默认行为）；
  code 支持单值或列表（000001 / 000001.SZ / sz000001，本模块统一传 6 位裸码）；
  name 为简称精确匹配（本模块不用，按代码定位更稳）。
- 返回字段含 name / industry / region / list_date / delist_date /
  listing_status(listed/delisted/suspended/unknown) / total_share / float_share /
  company_full_name / instrument_id 等；源端未提供的字段返回空值
  （交易所间公开字段不一致，属正常）。
- 语义为“当前快照”，不表示历史某天的状态：历史上市/退市日与停牌矩阵仍由
  BaoStock 负责（stock_status.py → stock_basic_baostock.parquet），职责边界不变。

## 落盘
DATA_ROOT/basic_info.parquet：symbol 唯一、新值覆盖旧值、tmp+replace 原子写；
列固定为 _COLUMNS，避免不同交易所字段差异造成 schema 漂移。
"""
from __future__ import annotations

import time

import polars as pl

from src.ingest.common import now_iso

try:
    from src.ingest.common import BASIC_INFO_FILE
except ImportError:  # common.py 尚未定义该常量时的兜底（与 §5.2 目录结构一致）
    from config import DATA_ROOT

    BASIC_INFO_FILE = DATA_ROOT / "basic_info.parquet"

# ---- 全局补丁（沿用旧版）：requests 关闭证书校验 --------------------------
# akshare 时代为对付东财证书问题所加；AxData SDK 底层同样走 requests，
# 保留以兼容用户网络环境（公司代理/自签证书）。
try:
    import requests

    if not getattr(requests.Session.request, "_ssl_off", False):
        _orig_request = requests.Session.request

        def _patched_request(self, *args, **kwargs):
            kwargs["verify"] = False
            return _orig_request(self, *args, **kwargs)

        _patched_request._ssl_off = True
        requests.Session.request = _patched_request  # type: ignore[method-assign]
        requests.packages.urllib3.disable_warnings()  # type: ignore[attr-defined]
except Exception:
    pass

# 交易所 -> 项目 symbol 前缀（全项目统一：前缀 + 6 位代码）
_EX_PREFIX = {"SSE": "sh", "SZSE": "sz", "BSE": "bj"}
_SUFFIX_TO_EX = {"SH": "SSE", "SZ": "SZSE", "BJ": "BSE"}

# 落盘列（顺序即 parquet 列序）；源端未提供的字段为空
_COLUMNS = [
    "symbol", "code", "exchange", "name", "company_full_name",
    "industry", "region", "listing_status", "list_date", "delist_date",
    "total_share", "float_share", "market", "instrument_id", "updated_at",
]


def _code6(s) -> str:
    """'sz300005' / '300005' / '300005.SZ' -> '300005'。"""
    s = str(s or "").strip().lower()
    if s[:2] in ("sh", "sz", "bj"):
        s = s[2:]
    return s.split(".")[0]


def _guess_prefix(code: str) -> str:
    if code.startswith("6"):
        return "sh"
    if code.startswith(("4", "8", "9")):
        return "bj"
    return "sz"


def _is_missing(v) -> bool:
    """None / '' / NaN / NaT 均视为缺失（NaN、NaT 不等于自身，借此免 import pandas）。"""
    if v is None or v == "":
        return True
    try:
        return bool(v != v)
    except Exception:
        return False


def _s(v) -> str:
    return "" if _is_missing(v) else str(v).strip()


def _num(v):
    """数值字段：缺失 -> None；其余转 float（顺带把 numpy 标量转纯 Python 类型）。"""
    if _is_missing(v):
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _norm_date(v) -> str:
    """'20091030' / '2009-10-30' / Timestamp / NaT -> 'YYYY-MM-DD' 或 ''。"""
    if _is_missing(v):
        return ""
    s = str(v).strip()
    if s.endswith(".0"):
        s = s[:-2]
    if len(s) == 8 and s.isdigit():
        return f"{s[:4]}-{s[4:6]}-{s[6:]}"
    return s[:10]                    # Timestamp -> '2009-10-30'

def _client(client=None):
    if client is not None:
        return client
    import axdata as ax  # 延迟导入：axdata 缺失/未配置时不拖垮其他模式
    return ax.AxDataClient()


def _call(client=None, **params):
    """调 stock_basic_info_exchange；网络抖动重试一次。"""
    c = _client(client)
    try:
        return c.call("stock_basic_info_exchange", **params)
    except Exception as e:
        print(f"[basic][WARN] AxData 请求异常：{e}；5 秒后重试一次")
        time.sleep(5)
        return c.call("stock_basic_info_exchange", **params)


def _extract_rows(resp) -> list[dict]:
    """兼容 SDK 返回形态（实测 AxData call() 返回 pandas.DataFrame）：
    pandas.DataFrame / polars.DataFrame / list[dict] / {'data': <上述任一>} / None。"""
    if resp is None:
        return []
    if hasattr(resp, "to_dicts"):                                   # polars.DataFrame
        try:
            return [dict(r) for r in resp.to_dicts()]
        except Exception:
            pass
    if hasattr(resp, "to_dict") and not isinstance(resp, dict):     # pandas.DataFrame（实测形态）
        try:
            return [dict(r) for r in resp.to_dict(orient="records")]
        except Exception:
            pass
    if isinstance(resp, dict):                                      # {'data': DataFrame / list}
        for k in ("data", "rows", "items", "result", "list"):
            v = resp.get(k)
            if isinstance(v, (list, tuple)):
                return [r for r in v if isinstance(r, dict)]
            if hasattr(v, "to_dicts") or (hasattr(v, "to_dict") and not isinstance(v, dict)):
                return _extract_rows(v)
        vals = [v for v in resp.values() if isinstance(v, dict)]
        return vals or ([resp] if resp else [])
    if isinstance(resp, (list, tuple)):
        return [r for r in resp if isinstance(r, dict)]
    return []


def _fetch_all_market_rows(client=None) -> list[dict]:
    """全市场：优先不传参（官方默认=全部交易所）；失败则按交易所分三次拉取合并。"""
    try:
        return _extract_rows(_call(client))
    except Exception as e:
        print(f"[basic][WARN] 全市场空参调用失败（{e}），改为按交易所分别拉取")
        rows: list[dict] = []
        for ex in ("SSE", "SZSE", "BSE"):
            try:
                rows += _extract_rows(_call(client, exchange=ex))
            except Exception as e2:
                print(f"[basic][WARN] {ex} 拉取失败：{e2}")
        return rows


_CODE_KEYS = ("symbol", "code", "instrument_id", "ts_code", "security_code")
_EX_ALIASES = {  # 展示用归一化；数字编码为防御性映射，主口径仍是 SSE/SZSE/BSE
    "SSE": "SSE", "SH": "SSE", "SHSE": "SSE", "1": "SSE",
    "SZSE": "SZSE", "SZ": "SZSE", "0": "SZSE",
    "BSE": "BSE", "BJ": "BSE", "2": "BSE",
}


def _pick_code(r: dict) -> str:
    """从候选字段解出 6 位裸码；只认 6 位纯数字，解析不出返回 ''。"""
    for k in _CODE_KEYS:
        v = r.get(k)
        if _is_missing(v):
            continue
        c = _code6(v)
        if len(c) == 6 and c.isdigit():
            return c
    return ""


def _to_project_row(r: dict) -> dict:
    code = _pick_code(r)
    if not code:
        return {}                    # 定位不到代码的行丢弃（fetch 端过滤）
    ex_raw = _s(r.get("exchange"))
    ex = _EX_ALIASES.get(ex_raw.upper(), ex_raw.upper())
    if not ex:
        inst = _s(r.get("instrument_id"))
        if "." in inst:
            ex = _SUFFIX_TO_EX.get(inst.split(".")[-1].upper(), "")
    prefix = _EX_PREFIX.get(ex) or _guess_prefix(code)
    cfn = r.get("company_full_name")
    if _is_missing(cfn):
        cfn = r.get("security_full_name")
    return {
        "symbol": prefix + code,
        "code": code,
        "exchange": ex,
        "name": _s(r.get("name")),
        "company_full_name": _s(cfn),
        "industry": _s(r.get("industry")),
        "region": _s(r.get("region")),
        "listing_status": _s(r.get("listing_status")),
        "list_date": _norm_date(r.get("list_date")),
        "delist_date": _norm_date(r.get("delist_date")),
        "total_share": _num(r.get("total_share")),
        "float_share": _num(r.get("float_share")),
        "market": _s(r.get("market")),
        "instrument_id": _s(r.get("instrument_id")),
        "updated_at": now_iso(),
    }


def fetch_basic_info_ax(symbols=None, *, client=None) -> list[dict]:
    """
    调 AxData stock_basic_info_exchange 并归一化为项目行。
    - symbols 为空 -> 不传参，一次请求全市场（SSE/SZSE/BSE，官方默认行为）。
    - symbols 非空 -> code=[6 位裸码...]（接口原生支持列表，1 次请求）。
    返回：项目行列表；定位不到 6 位代码的行已丢弃（_to_project_row 返回 {} 的行）。
    """
    if symbols:
        rows = _extract_rows(_call(client, code=[_code6(s) for s in symbols]))
    else:
        rows = _fetch_all_market_rows(client)

    out = [_to_project_row(r) for r in rows]
    dropped = sum(1 for x in out if not x)
    if dropped:
        print(f"[basic][WARN] {dropped} 行解析不出 6 位代码，已丢弃（贴冒烟 A 步列名给我核对映射）")
    return [x for x in out if x]


def _align(df: pl.DataFrame) -> pl.DataFrame:
    exprs = [pl.col(c) if c in df.columns else pl.lit(None).alias(c) for c in _COLUMNS]
    df = df.select(exprs)
    for c in ("total_share", "float_share"):
        if df.schema[c] != pl.Float64:
            df = df.with_columns(pl.col(c).cast(pl.Float64, strict=False))
    return df


def _load_existing() -> pl.DataFrame | None:
    if not BASIC_INFO_FILE.exists():
        return None
    try:
        df = pl.read_parquet(BASIC_INFO_FILE)
    except Exception:
        raise RuntimeError(
            f"basic_info.parquet 已存在但无法读取，为防误覆盖已中止：{BASIC_INFO_FILE}"
        )
    if "symbol" not in df.columns:
        print("[basic][WARN] 本地旧表无 symbol 列（疑似旧版 akshare 表），将整表重建")
        return None
    return _align(df)


def _merge(base: pl.DataFrame | None, rows: list[dict]) -> pl.DataFrame:
    if not rows:
        return base
    new = _align(pl.DataFrame(rows, infer_schema_length=None))
    df = new if base is None or base.height == 0 else pl.concat([base, new], how="vertical_relaxed")
    return df.unique(subset=["symbol"], keep="last").sort("symbol")


def save_basic_info(df: pl.DataFrame) -> int:
    df = _align(df)
    BASIC_INFO_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = BASIC_INFO_FILE.with_name(BASIC_INFO_FILE.name + ".tmp")
    df.write_parquet(tmp)
    tmp.replace(BASIC_INFO_FILE)
    return df.height


def run_basic(symbols=None, *, client=None) -> int:
    """
    basic 模式入口。
    - symbols 为空：一次请求全市场，合并进本地表（新值覆盖旧值，退市股留存）。
    - symbols 非空：本地有表 -> code 列表精确补拉（1 次请求）；
                    本地无表 -> 直接全市场一次请求打底（同样只 1 次请求）。
      精确查询未命中（新股/快照未含/代码写错）时再全市场兜底一次。
    返回：0=成功；2=部分失败（有代码未命中或返回为空，本地文件保持不动）。
    """
    syms = [str(s).strip() for s in (symbols or []) if str(s).strip()]

    # ---- 全市场刷新 ----
    if not syms:
        rows = fetch_basic_info_ax(None, client=client)
        if not rows:
            print("[basic][ERROR] AxData 全市场返回空，本地文件保持不动")
            return 2
        merged = _merge(_load_existing(), rows)
        n = save_basic_info(merged)
        print(f"[OK] 全市场刷新：本次 {len(rows)} 只，basic_info.parquet 共 {n} 只")
        return 0

    # ---- 指定代码 ----
    wanted = [_code6(s) for s in syms]
    base = _load_existing()
    created_base = False

    if base is None:
        # 本地无表/旧表重建：直接全市场一次请求（结果里已含目标代码）
        all_rows = fetch_basic_info_ax(None, client=client)
        if not all_rows:
            print("[basic][ERROR] AxData 全市场返回空，本地文件保持不动")
            return 2
        by_code = {r["code"]: r for r in all_rows}
        rows = [by_code[c] for c in wanted if c in by_code]
        missing = [s for s, c in zip(syms, wanted) if c not in by_code]
        base = _align(pl.DataFrame(all_rows, infer_schema_length=None))
        created_base = True
    else:
        rows = fetch_basic_info_ax(syms, client=client)
        got = {r["code"] for r in rows}
        missing = [s for s, c in zip(syms, wanted) if c not in got]
        if missing:
            all_rows = fetch_basic_info_ax(None, client=client)
            by_code = {r["code"]: r for r in all_rows}
            extra = [by_code[_code6(s)] for s in missing if _code6(s) in by_code]
            rows += extra
            hit = {r["code"] for r in extra}
            missing = [s for s in missing if _code6(s) not in hit]

    if missing:
        print(f"[basic][WARN] AxData 未命中（代码有误/尚未上市/不在支持范围）：{', '.join(missing)}")

    merged = _merge(base, rows) if rows else base
    n = save_basic_info(merged)

    before = set() if created_base else set(base["symbol"].to_list())
    added = [r for r in rows if r["symbol"] not in before]
    detail = "；".join(f"{r['symbol']}({r['name']}, 上市 {r['list_date'] or '未知'})" for r in added)
    print(f"[OK] 增补 {len(added)} 只，basic_info.parquet 共 {n} 只：{detail or '无新增'}")
    return 2 if missing else 0


def add_symbols_basic_info(symbols=None, *, client=None) -> int:
    """兼容旧入口名（原 akshare 版同名函数），内部转发 run_basic。"""
    return run_basic(symbols, client=client)


if __name__ == "__main__":
    import sys

    sys.exit(run_basic(sys.argv[1:] or None))
