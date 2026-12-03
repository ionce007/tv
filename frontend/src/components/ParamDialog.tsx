// ==============================================================================
// 文件名: src/components/ParamDialog.tsx
// 功能说明: 通用指标参数弹窗（schema 驱动，字段定义见 src/paramRegistry.ts）
//   - 模态：仅"确定 / 取消"按钮可关闭（遮罩点击、ESC 均不关闭——硬约束）
//   - 可拖动：按住标题栏拖动；首次拖动从屏幕居中无级切换为绝对定位；双击标题栏复位居中
//   - 分组渲染：按 fields 的 group 归并出节标题（SMC 30+ 参数面板使用）；
//     无 group 的指标不受影响（整体单节、无标题，视觉与旧版一致）
//   - 表体限高 68vh 可滚动（SMC 字段多，防止超出视口）
// ==============================================================================
import { useRef, useState } from "react";
import type { ParamField } from "../paramRegistry";

interface DialogColors {
  headerBg: string;
  headerBorder: string;
  inputBg: string;
  inputBorder: string;
  textColor: string;
}

interface Props {
  title: string;
  fields: ParamField[];
  initialValues: string[];
  hint?: string;
  allowRestore?: boolean;
  colors: DialogColors;
  theme: "dark" | "light";
  onOk: (values: string[]) => void;
  onCancel: () => void;
}

const selectStyle = (c: DialogColors): React.CSSProperties => ({
  padding: "4px 8px", background: c.inputBg, border: `1px solid ${c.inputBorder}`,
  color: c.textColor, borderRadius: "4px", fontSize: "13px", cursor: "pointer", outline: "none",
});

const numberInputStyle = (c: DialogColors): React.CSSProperties => ({
  width: 72, padding: "4px 6px", background: c.inputBg, border: `1px solid ${c.inputBorder}`,
  color: c.textColor, borderRadius: "4px", fontSize: "13px", outline: "none",
});

const dateInputStyle = (c: DialogColors, theme: "dark" | "light"): React.CSSProperties => ({
  width: 150, padding: "4px 6px", background: c.inputBg, border: `1px solid ${c.inputBorder}`,
  color: c.textColor, borderRadius: "4px", fontSize: "13px", outline: "none", colorScheme: theme,
});

export default function ParamDialog({
  title, fields, initialValues, hint, allowRestore, colors, theme, onOk, onCancel,
}: Props) {
  const [values, setValues] = useState<string[]>(initialValues); // 草稿：确定才写回
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null); // null = 屏幕居中
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const set = (i: number, v: string) =>
    setValues((prev) => prev.map((x, j) => (j === i ? v : x)));

  // —— 拖动（Pointer Events，拖柄 = 标题栏）——
  const onHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPos({ x: rect.left, y: rect.top }); // 居中 → 绝对定位（以当前视觉位置为起点，无跳变）
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    e.currentTarget.setPointerCapture(e.pointerId); // 指针移出标题栏仍持续接收 move
  };
  const onHandlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const w = rootRef.current?.offsetWidth ?? 380;
    const h = rootRef.current?.offsetHeight ?? 200;
    const x = Math.min(Math.max(e.clientX - d.dx, 8), window.innerWidth - w - 8);  // 视口内夹紧
    const y = Math.min(Math.max(e.clientY - d.dy, 8), window.innerHeight - h - 8);
    setPos({ x, y });
  };
  const endDrag = () => { dragRef.current = null; };

  const fieldControl = (f: ParamField, i: number) => {
    const v = values[i] ?? f.default ?? "";
    switch (f.type) {
      case "number":
        return <input type="number" min={f.min} step={f.step} value={v}
          onChange={(e) => set(i, e.target.value)} style={numberInputStyle(colors)} />;
      case "date":
        return <input type="date" value={v}
          onChange={(e) => set(i, e.target.value)} style={dateInputStyle(colors, theme)} />;
      case "select":
        return (
          <select value={v} onChange={(e) => set(i, e.target.value)} style={selectStyle(colors)}>
            {(f.options ?? []).map((o) => (<option key={o} value={o}>{o}</option>))}
          </select>
        );
      case "switch":
        return <input type="checkbox" checked={v === "on"}
          onChange={(e) => set(i, e.target.checked ? "on" : "off")} />;
      default: // text
        return <input type="text" value={v}
          onChange={(e) => set(i, e.target.value)} style={{ ...numberInputStyle(colors), width: 120 }} />;
    }
  };

  // inline 字段并入上一行（Bands 开关 + 倍数输入同一行、OB 开关 + 数量同一行）
  const rows: { f: ParamField; i: number }[][] = [];
  fields.forEach((f, i) => {
    if (f.inline && rows.length > 0) rows[rows.length - 1].push({ f, i });
    else rows.push([{ f, i }]);
  });

  // 按 group 归并成节（连续同组字段共用一个节标题；无 group = 单节无标题，视觉与旧版一致）
  const sections: { group?: string; rows: { f: ParamField; i: number }[][] }[] = [];
  rows.forEach((row) => {
    const g = row[0].f.group;
    const lastSec = sections[sections.length - 1];
    if (lastSec && lastSec.group === g) lastSec.rows.push(row);
    else sections.push({ group: g, rows: [row] });
  });

  return (
    <div style={{
      position: "fixed", top: 0, left: 0, width: "100vw", height: "100vh",
      backgroundColor: "rgba(0,0,0,0.6)", zIndex: 1000,
      display: "flex", alignItems: "center", justifyContent: "center",
    }}>
      <div
        ref={rootRef}
        style={{
          background: colors.headerBg, borderRadius: "8px", width: "380px",
          border: `1px solid ${colors.headerBorder}`, overflow: "hidden",
          boxShadow: "0 8px 30px rgba(0,0,0,0.45)",
          ...(pos ? { position: "fixed", left: pos.x, top: pos.y } : null),
        }}
      >
        {/* 标题栏 = 拖柄（模态：遮罩无关闭行为，仅底部按钮可关闭） */}
        <div
          onPointerDown={onHandlePointerDown}
          onPointerMove={onHandlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onDoubleClick={() => setPos(null)}
          style={{
            background: "#d32f2f", color: "#ffffff", padding: "9px 14px",
            fontSize: "14px", fontWeight: 700, letterSpacing: "0.2px",
            cursor: "move", userSelect: "none", touchAction: "none",
          }}
        >
          {title}
        </div>

        {/* 表单体（限高可滚动；按 group 分节） */}
        <div style={{ padding: "18px 16px 14px", maxHeight: "68vh", overflowY: "auto" }}>
          {fields.length === 0 ? (
            <div style={{ fontSize: "13px", opacity: 0.8 }}>{hint ?? "该指标暂无可调参数。"}</div>
          ) : (
            sections.map((sec, si) => (
              <div key={si}>
                {sec.group && (
                  <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.5px",
                    opacity: 0.55, margin: si === 0 ? "0 0 10px" : "16px 0 10px" }}>
                    {sec.group}
                  </div>
                )}
                {sec.rows.map((row, r) => (
                  <div key={r} style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
                    {row.map(({ f, i }) => (
                      <span key={f.key} style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                        {fieldControl(f, i)}
                        {f.label !== "" && (
                          <span style={{ fontSize: "13px", color: colors.textColor, opacity: f.muted ? 0.7 : 1 }}>
                            {f.label}
                          </span>
                        )}
                      </span>
                    ))}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>

        {/* 底部按钮 —— 唯一关闭途径 */}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", padding: "0 16px 16px" }}>
          {allowRestore && fields.length > 0 && (
            <button onClick={() => setValues(fields.map((f) => f.default))}
              style={{ padding: "6px 12px", background: "transparent", border: `1px solid ${colors.headerBorder}`,
                color: colors.textColor, borderRadius: "4px", cursor: "pointer", fontSize: "13px", marginRight: "auto" }}>
              恢复默认
            </button>
          )}
          {fields.length > 0 && (
            <button onClick={() => onOk(values)}
              style={{ padding: "6px 18px", background: "#2962ff", border: "none", color: "#fff",
                borderRadius: "4px", cursor: "pointer", fontSize: "13px" }}>
              确定
            </button>
          )}
          <button onClick={onCancel}
            style={{ padding: "6px 15px", background: "transparent", border: `1px solid ${colors.headerBorder}`,
              color: colors.textColor, borderRadius: "4px", cursor: "pointer", fontSize: "13px" }}>
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
