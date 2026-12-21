# scripts/bs_probe2.py
import socket, time
socket.setdefaulttimeout(90)
import baostock as bs
lg = bs.login(); print("login", lg.error_code, flush=True)
for d in ["2015-02-09", "2015-02-10"]:
    t = time.perf_counter()
    rs = bs.query_all_stock(day=d)
    t1 = time.perf_counter()
    n = 0
    while rs.error_code == "0" and rs.next():
        n += 1
    print(f"{d}  下单 {t1-t:.2f}s | 收 {n} 行 {time.perf_counter()-t1:.2f}s | 总 {time.perf_counter()-t:.2f}s", flush=True)
bs.logout()
