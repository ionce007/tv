import axdata as ax

client = ax.AxDataClient()
rows = client.call(
    "stock_trade_calendar_exchange",
    end_date='20261113',
    start_date='20250101',
)
print(rows)