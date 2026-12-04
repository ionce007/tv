// src/services/tickData.ts
// ==============================================================================
// 逐笔成交数据服务：探测后端 /ticks 接口，按日聚合买卖量
// - 接口约定: GET {VITE_API_URL}/ticks?symbol=xxx&start_date=YYYY-MM-DD&end_date=YYYY-MM-DD
//   返回 { code:200, data: [{ time|trade_date, price, volume, side? }] }
// - side 缺失时按 Tick Rule 判向（价格较前笔上升=买、下降=卖、平盘延续前向）
// - 接口不存在/失败/超时/空数据 → 返回 null（上层回落日K线 Delta 估算）
// ==============================================================================

const API_BASE_URL = import.meta.env.VITE_API_URL || "http://127.0.0.1:8081/api";

export type TickDayMap = Map<string, { buy: number; sell: number }>;

export const fetchTickDayDelta = async (
  symbol: string,
  startDate: string,
  endDate: string,
): Promise<TickDayMap | null> => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(
      `${API_BASE_URL}/ticks?symbol=${symbol}&start_date=${startDate}&end_date=${endDate}`,
      { signal: ctrl.signal },
    );
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    if (json?.code !== 200 || !Array.isArray(json.data) || json.data.length === 0) {
      return null;
    }
    const map: TickDayMap = new Map();
    let prevPrice: number | null = null;
    let prevDir: 1 | -1 = 1;
    for (const t of json.data) {
      const price = Number(t?.price);
      const vol = Number(t?.volume ?? t?.vol ?? 0);
      if (!Number.isFinite(price) || !Number.isFinite(vol) || vol <= 0) continue;
      let dir: 1 | -1;
      const side = String(t?.side ?? "").toLowerCase();
      if (side === "buy" || side === "b" || t?.buy_flag === 1) dir = 1;
      else if (side === "sell" || side === "s") dir = -1;
      else if (prevPrice != null) {
        dir = price > prevPrice ? 1 : price < prevPrice ? -1 : prevDir;
      } else {
        dir = 1;
      }
      prevDir = dir;
      prevPrice = price;
      const d = String(t?.time ?? t?.trade_date ?? "").substring(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
      const cur = map.get(d) ?? { buy: 0, sell: 0 };
      if (dir === 1) cur.buy += vol;
      else cur.sell += vol;
      map.set(d, cur);
    }
    return map.size > 0 ? map : null;
  } catch {
    clearTimeout(timer);
    return null;
  }
};
