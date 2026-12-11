import { describe, expect, it } from "vitest";
import { buildSmcBars, buildSmcComputeParams } from "./adapter";
import type { ChartDataRow } from "../../types";

describe("buildSmcComputeParams", () => {
  it("空参数时全部取默认值", () => {
    const p = buildSmcComputeParams({});
    expect(p.swingsLength).toBe(50);
    expect(p.confluenceFilter).toBe(false);
    expect(p.obFilter).toBe("atr");
    expect(p.obMitigation).toBe("hl");
    expect(p.eqLength).toBe(3);
    expect(p.eqThreshold).toBeCloseTo(0.1);
    expect(p.fvgAutoThreshold).toBe(true);
  });

  it("显式参数正确解析（含下限钳制）", () => {
    const p = buildSmcComputeParams({
      smc_swings_length: "5", // 低于下限 10 → 钳到 10
      smc_confluence: "on",
      smc_ob_filter: "累计平均波幅",
      smc_ob_mitigation: "收盘价",
    });
    expect(p.swingsLength).toBe(10);
    expect(p.confluenceFilter).toBe(true);
    expect(p.obFilter).toBe("cmr");
    expect(p.obMitigation).toBe("close");
  });
});

describe("buildSmcBars", () => {
  it("行映射：time 为 UTC 零点秒级时间戳，非数值回落 0", () => {
    const rows: ChartDataRow[] = [
      {
        trade_date: "2024-01-02",
        open: 10.5,
        high: 11,
        low: NaN,
        close: 0,
        vol: 100,
      },
    ];
    const bars = buildSmcBars(rows);
    expect(bars).toHaveLength(1);
    expect(bars[0].time).toBe(
      Math.floor(Date.parse("2024-01-02T00:00:00Z") / 1000),
    );
    expect(bars[0].open).toBe(10.5);
    expect(bars[0].high).toBe(11);
    expect(bars[0].low).toBe(0);
    expect(bars[0].close).toBe(0);
  });
});
