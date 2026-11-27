import baostock as bs
import pandas as pd
import axdata as ax

#### 登陆系统 ####
lg = bs.login()
# 显示登陆返回信息
print('login respond error_code:'+lg.error_code)
print('login respond  error_msg:'+lg.error_msg)
    
#### 获取某日所有证券信息 ####
rs = bs.query_all_stock(day="1990-12-19")  #当参数“day”为空时，默认取当天日期。闭市后日K线数据更新，该接口才会返回当天数据，否则返回空。
print('query_all_stock respond error_code:'+rs.error_code)
print('query_all_stock respond  error_msg:'+rs.error_msg)
one_row = rs.get_row_data()
print(one_row)

#### 登出系统 ####
bs.logout()


client = ax.AxDataClient()
rows = client.call(
    "stock_trade_calendar_exchange",
    end_date='20051231',
    start_date='20050101',
)
if hasattr(rows, "to_dicts"):
    rows = rows.to_dicts()
elif hasattr(rows, "to_dict"):
    rows = rows.to_dict("records")
elif isinstance(rows, dict) and "data" in rows:
    rows = rows["data"]
elif isinstance(rows, str):
    import json
    rows = json.loads(rows)
print(rows)