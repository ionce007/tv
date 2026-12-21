# scripts/bs_probe2.py —— 带超时与分阶段计时的裸测
import socket, time
socket.setdefaulttimeout(90)          # 若 baostock 未自设超时，90 秒即报错而非挂死
import baostock as bs

t0 = time.perf_counter()
lg = bs.login()
print(f"login code={lg.error_code}  {time.perf_counter()-t0:.1f}s", flush=True)

d = "2014-05-26"
t = time.perf_counter()
rs = bs.query_all_stock(day=d)
print(f"query 返回 code={rs.error_code}  下单用时 {time.perf_counter()-t:.1f}s", flush=True)

rows = 0
while rs.error_code == "0" and rs.next():
    rows += 1
    #if rows % 500 == 0:
    #    print(f"  已取 {rows} 行  {time.perf_counter()-t:.1f}s", flush=True)
print(f"{d}  code={rs.error_code}  rows={rows}  总耗时 {time.perf_counter()-t:.1f}s", flush=True)
bs.logout()
