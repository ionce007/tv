import { describe, expect, it } from "vitest";
import { buildWyckoffBars, buildWyckoffComputeParams } from "./adapter";
import type { ChartDataRow } from "../../types";

describe("buildWyckoffComputeParams", () => {
  it("空参数时全部取默认值", () => {
    const p = buildWyckoffComputeParams({});
    expect(p.thresholdMode).toBe("atr");
    expect(p.atrMult).toBe(2);
    expect(p.atrLength).toBe(14);
    expect(p.percentThreshold).toBe(1);
    expect(p.pointsThreshold).toBe(10);
    expect(p.source).toBe("wicks");
    expect(p.tolerance).toBe(0);
  });

  it("显式参数正确解析（百分比/收盘价），atrLength 向下取整、tolerance 负值钳 0", () => {
    const p = buildWyckoffComputeParams({
      wyckoff_threshold_mode: "百分比",
      wyckoff_source: "收盘价",
      wyckoff_atr_length: "7.9",
      wyckoff_tolerance: "-3",
    });
    expect(p.thresholdMode).toBe("percent");
    expect(p.source).toBe("close");
    expect(p.atrLength).toBe(7);
    expect(p.tolerance).toBe(0);
  });

  it("点数模式解析", () => {
    const p = buildWyckoffComputeParams({ wyckoff_threshold_mode: "点数" });
    expect(p.thresholdMode).toBe("points");
  });
});

describe("buildWyckoffBars", () => {
  it("行映射含 volume，time 为 UTC 零点秒级时间戳", () => {
    const rows: ChartDataRow[] = [
      {
        trade_date: "2024-01-02",
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        vol: 300,
      },
    ];
    const bars = buildWyckoffBars(rows);
    expect(bars).toHaveLength(1);
    expect(bars[0].volume).toBe(300);
    expect(bars[0].time).toBe(
      Math.floor(Date.parse("2024-01-02T00:00:00Z") / 1000),
    );
  });
});
