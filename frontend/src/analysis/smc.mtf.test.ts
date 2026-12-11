import { expect, it } from "vitest";
import { computeMtfLevels } from "./smc";
import type { SmcBar } from "./smc";

// 夹具全用 UTC 00:00 毫秒时间戳（顺带覆盖 ms() 毫秒分支）；日桶按 UTC 日界
const D = (y: number, m: number, d: number) => Date.UTC(y, m, d);
const bar = (time: number, high: number, low: number): SmcBar => ({
  time, high, low,
  open: 0,
  close: 0,
});

it("空输入  三周期全 null", () => {
  expect(computeMtfLevels([])).toEqual({ daily: null, weekly: null, monthly: null });
});

// 3 个交易日（末日进行中）：daily = 前一完整交易日；同周同月  weekly/monthly null（短窗正当）
it("日内图：daily = 前一完整交易日高/低，进行中日跳过", () => {
  const bars = [
    bar(D(2024, 0, 2) + 60e3, 103, 97),
    bar(D(2024, 0, 2) + 120e3, 105, 95),
    bar(D(2024, 0, 2) + 180e3, 102, 98),
    bar(D(2024, 0, 3) + 60e3, 110, 100),
    bar(D(2024, 0, 3) + 120e3, 112, 99),
    bar(D(2024, 0, 3) + 180e3, 111, 101),
    bar(D(2024, 0, 4) + 60e3, 108, 104),
    bar(D(2024, 0, 4) + 120e3, 107, 105),
  ];
  const mtf = computeMtfLevels(bars);
  expect(mtf.daily).toEqual({ highIdx: 4, lowIdx: 4, high: 112, low: 99 });
  expect(mtf.weekly).toBeNull();
  expect(mtf.monthly).toBeNull();
});

it("日线图：daily = 昨日（末根前一根）高/低", () => {
  const bars = [
    bar(D(2024, 0, 2), 10, 8),
    bar(D(2024, 0, 3), 12, 9),
    bar(D(2024, 0, 4), 14, 11),
    bar(D(2024, 0, 5), 13, 10),
  ];
  expect(computeMtfLevels(bars).daily).toEqual({ highIdx: 2, lowIdx: 2, high: 14, low: 11 });
});

// 跨周跨月（Dec 2629 与 Jan 24 分属两周/两月）weekly/monthly 聚合成立
it("跨周跨月：weekly/monthly = 上一已完成周/月聚合", () => {
  const bars = [
    bar(D(2023, 11, 26), 20, 15),
    bar(D(2023, 11, 27), 22, 16),
    bar(D(2023, 11, 28), 21, 14),
    bar(D(2023, 11, 29), 23, 17),
    bar(D(2024, 0, 2), 12, 9),
    bar(D(2024, 0, 3), 12, 9),
    bar(D(2024, 0, 4), 13, 10),
  ];
  const mtf = computeMtfLevels(bars);
  expect(mtf.weekly).toEqual({ highIdx: 3, lowIdx: 2, high: 23, low: 14 });
  expect(mtf.monthly).toEqual({ highIdx: 3, lowIdx: 2, high: 23, low: 14 });
  expect(mtf.daily).toEqual({ highIdx: 5, lowIdx: 5, high: 12, low: 9 });
});
