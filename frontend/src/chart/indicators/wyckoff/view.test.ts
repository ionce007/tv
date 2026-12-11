import { describe, expect, it } from "vitest";
import type { WyckoffResult } from "../../../analysis/wyckoffWave";
import {
  formatAmount,
  readTextOf,
  READ_HARMONY,
} from "../../../analysis/wyckoffWave";
import { hexToRgba } from "../../utils/color";
import {
  buildWyckoffColumns,
  buildWyckoffDashRows,
  buildWyckoffDraw,
} from "./view";
import type { ChartDataRow } from "../../types";

const rows: ChartDataRow[] = [
  {
    trade_date: "2024-01-02",
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    vol: 100,
  },
];

const baseResult = {
  completed: [],
  live: null,
  columns: [
    { idx: 0, volume: 100, dir: 1, intensity: 0.5 },
    { idx: 9, volume: 999, dir: -1, intensity: 1 },
  ],
  thresholdValue: 1.23,
  lastWave: null,
  liveReadCode: 0,
} as unknown as WyckoffResult;

describe("buildWyckoffColumns", () => {
  it("未激活返回空", () => {
    expect(buildWyckoffColumns(baseResult, rows, {}, false)).toEqual([]);
  });

  it("越界 idx 跳过；颜色按方向与 intensity 渐变", () => {
    const pts = buildWyckoffColumns(baseResult, rows, {}, true);
    expect(pts).toHaveLength(1);
    expect(pts[0].time).toBe("2024-01-02");
    expect(pts[0].value).toBe(100);
    expect(pts[0].color).toBe(hexToRgba("#089981", 0.3 + 0.7 * 0.5));
  });

  it("wyckoff_shade_columns=off 时 alpha 恒为 1", () => {
    const pts = buildWyckoffColumns(
      baseResult,
      rows,
      { wyckoff_shade_columns: "off" },
      true,
    );
    expect(pts[0].color).toBe(hexToRgba("#089981", 1));
  });
});

describe("buildWyckoffDraw", () => {
  it("未激活返回空", () => {
    expect(buildWyckoffDraw(baseResult, {}, false)).toEqual({
      segments: [],
      labels: [],
    });
  });

  it("已完成波动生成 zigzag 段与标签（默认参数：zigzag 开、标签开、宽度 2）", () => {
    const withWave = {
      ...baseResult,
      completed: [
        {
          dir: 1,
          startIdx: 0,
          startPrice: 10,
          endIdx: 3,
          endPrice: 11,
          volume: 500,
          duration: 4,
          readCode: 0,
        },
      ],
    } as unknown as WyckoffResult;
    const d = buildWyckoffDraw(withWave, {}, true);
    expect(d.segments).toHaveLength(1);
    expect(d.segments[0]).toMatchObject({
      startIdx: 0,
      endIdx: 3,
      color: "#089981",
      width: 2,
      dotted: false,
    });
    expect(d.labels).toHaveLength(1);
    expect(d.labels[0].lines[0]).toBe(formatAmount(500));
  });
});

describe("buildWyckoffDashRows", () => {
  it("未激活或面板关闭均返回空", () => {
    expect(buildWyckoffDashRows(baseResult, {}, false, true)).toEqual([]);
    expect(buildWyckoffDashRows(baseResult, {}, true, false)).toEqual([]);
  });

  it("无 live / 无 lastWave：表头 + 全占位行（共 8 行）", () => {
    const rs = buildWyckoffDashRows(baseResult, {}, true, true);
    expect(rs).toHaveLength(8);
    expect(rs[0].header).toBe(true);
    expect(rs[1]).toEqual({ label: "当前波动（进行中）", value: "-" });
  });

  it("live 多头波动：方向文案、解读文案与配色（HARMONY+多头→bull）", () => {
    const withLive = {
      ...baseResult,
      live: {
        dir: 1,
        duration: 3,
        volumeSoFar: 123456,
        progressPct: 2.5,
        progress: 0.5,
        startIdx: 0,
        startPrice: 10,
        extremeIdx: 2,
        extremePrice: 10.5,
      },
      liveVolumeChangePct: 10,
      liveProgressChangePct: -5,
      liveDurationChangePct: 0,
      oppositeRatio: 1.5,
      liveReadCode: READ_HARMONY,
    } as unknown as WyckoffResult;
    const rs = buildWyckoffDashRows(withLive, {}, true, true);
    expect(rs[1].value).toContain("多头波动 · 3 根");
    expect(rs[1].valueColor).toBe("#089981");
    const read = rs.find((r) => r.label === "当前波动解读");
    expect(read?.value).toBe(readTextOf(READ_HARMONY));
    expect(read?.valueColor).toBe("#089981");
  });
});
