import { describe, expect, it } from "vitest";
import { parseMultiLines } from "./parse";

describe("parseMultiLines", () => {
  it("无参数：用 defWins 填充 1 个窗口", () => {
    expect(parseMultiLines({}, "sma", [20, 60])).toEqual([20]);
  });
  it("count=2 未给窗口：填充两个默认窗口", () => {
    expect(parseMultiLines({ sma_count: "2" }, "sma", [20, 60])).toEqual([
      20, 60,
    ]);
  });
  it("显式窗口优先，去重、忽略非法值", () => {
    expect(
      parseMultiLines(
        { sma_count: "3", sma_w1: "5", sma_w2: "5", sma_w3: "abc", sma_w4: "0" },
        "sma",
        [20, 60],
      ),
    ).toEqual([5, 20, 60]);
  });
  it("count 上限 4、下限 1", () => {
    expect(
      parseMultiLines(
        { kama_count: "99", kama_w1: "1", kama_w2: "2", kama_w3: "3", kama_w4: "4" },
        "kama",
        [10],
      ),
    ).toEqual([1, 2, 3, 4]);
    expect(parseMultiLines({ kama_count: "0" }, "kama", [10])).toEqual([10]);
  });
});
