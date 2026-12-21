"""
import baostock as bs
import pandas as pd

# 登录（匿名，不需要注册账号）
lg = bs.login()
print("login:", lg.error_code, lg.error_msg)

# 查询交易日历
rs = bs.query_trade_dates(start_date="1980-12-21", end_date="2027-12-31")

data_list = []
while rs.error_code == "0" and rs.next():
    data_list.append(rs.get_row_data())

df_cal = pd.DataFrame(data_list, columns=rs.fields)
print(f"==========   交易日历查询结果：{len(df_cal)} 行   ==========")
print(df_cal)
# 筛选出纯交易日
trade_days = df_cal[df_cal["is_trading_day"] == "1"]["calendar_date"]
# 转DatetimeIndex，方便和exchange_calendars对齐
trade_days = pd.to_datetime(trade_days)
print(f"==========   筛选出纯交易日结果：{len(trade_days)} 个交易日   ==========")
print(trade_days)

bs.logout()
"""

import zzshare

try:
    with zzshare.pro_api(
        timeout=(5, 20),       # 连接超时5秒，读取超时20秒；也兼容 timeout=10
        max_retries=2,        # 最多重试2次，总计最多请求3次；0表示不重试
        backoff_factor=1,     # 退避等待1、2、4……秒
        max_backoff=15,       # 最大退避等待15秒
        total_timeout=45,     # 本次调用的请求与退避总预算，可省略
    ) as api:
        # days = api.trade_days(day_start="19900101", day_end="20261231")
        days = api.trade_days(day_start="19901210", day_end="20270120")
        print(days)
except zzshare.ApiTimeoutError as exc:
    print("请求超时：", exc)
except zzshare.ApiAuthError as exc:
    print("鉴权失败，请检查Token：", exc)
except zzshare.ApiRateLimitError as exc:
    print("已达到请求频率限制：", exc)
except zzshare.ApiError as exc:
    print("获取数据失败：", exc)