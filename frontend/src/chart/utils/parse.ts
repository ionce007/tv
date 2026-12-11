// chart/utils/parse.ts —— 多均线参数解析（从 KLineChart.tsx 原样外移）
export const parseMultiLines = (
  params: Record<string, string>,
  prefix: string,
  defWins: number[],
): number[] => {
  const cnt = Math.min(
    4,
    Math.max(1, Math.floor(Number(params[`${prefix}_count`])) || 1),
  );
  const wins: number[] = [];
  for (let i = 1; i <= 4; i++) {
    const n = Math.floor(Number(params[`${prefix}_w${i}`]));
    if (Number.isFinite(n) && n >= 1 && !wins.includes(n)) wins.push(n);
  }
  for (const d of defWins) {
    if (wins.length >= cnt) break;
    if (!wins.includes(d)) wins.push(d);
  }
  return wins.slice(0, cnt);
};
