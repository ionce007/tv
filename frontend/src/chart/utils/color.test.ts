import { describe, expect, it } from "vitest";
import { hexToRgba, safeColor } from "./color";

describe("color utils", () => {
  it("hexToRgba", () => {
    expect(hexToRgba("#089981", 0.5)).toBe("rgba(8, 153, 129, 0.5)");
    expect(hexToRgba("ff9800", 1)).toBe("rgba(255, 152, 0, 1)");
  });
  it("safeColor：合法 #RRGGBB 原样返回，非法回退默认", () => {
    expect(safeColor("#089981", "#000000")).toBe("#089981");
    expect(safeColor("red", "#000000")).toBe("#000000");
    expect(safeColor("", "#123456")).toBe("#123456");
  });
});
