// src/components/ParamDialog.tsx
// ==============================================================================
// 通用参数弹窗（schema 驱动）
// 修改：新增 color 字段类型（Wyckoff 买卖浪颜色选择）
// 硬性约束（不得破坏）:
// - 模态：遮罩点击不关闭、ESC 不关闭；确定/取消是唯一关闭途径
// - 标题栏可拖动；双击标题栏复位为字段默认值（allowRestore 门控）
// - 弹窗高度上限 68vh，body 滚动
// - fields.group 相邻同名字段合并为分节标题
// ==============================================================================
import { useEffect, useMemo, useRef, useState } from "react";
import type { ThemeType } from "../themes";

export interface FieldDef {
  key: string;
  label: string;
  type: "number" | "text" | "switch" | "select" | "color";
  def: string;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  onValue?: string;
  offValue?: string;
  group?: string;
  hint?: string;
  requiresAvwap?: boolean;
}

interface Props {
  title: string;
  fields: FieldDef[];
  hint?: string;
  allowRestore?: boolean;
  colors: any;
  theme: ThemeType;
  initialValues: Record<string, string>;
  onOk: (vals: Record<string, string>) => void;
  onCancel: () => void;
}

export default function ParamDialog({
  title,
  fields,
  hint,
  allowRestore = true,
  colors,
  theme,
  initialValues,
  onOk,
  onCancel,
}: Props) {
  const [values, setValues] = useState<Record<string, string>>({ ...initialValues });
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  const groups = useMemo(() => {
    const out: { name: string; fields: FieldDef[] }[] = [];
    for (const f of fields) {
      const g = f.group || "";
      const last = out[out.length - 1];
      if (last && last.name === g) last.fields.push(f);
      else out.push({ name: g, fields: [f] });
    }
    return out;
  }, [fields]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const w = dialogRef.current?.offsetWidth ?? 420;
      //const h = dialogRef.current?.offsetHeight ?? 400;
      setPos({
        left: Math.max(0, Math.min(window.innerWidth - w, e.clientX - dragRef.current.dx)),
        top: Math.max(0, Math.min(window.innerHeight - 48, e.clientY - dragRef.current.dy)),
      });
    };
    const onUp = () => { dragRef.current = null; };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const startDrag = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const rect = dialogRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
    setPos({ left: rect.left, top: rect.top });
  };

  const resetAll = () => {
    if (!allowRestore) return;
    const next: Record<string, string> = {};
    for (const f of fields) next[f.key] = f.def;
    setValues(next);
  };

  const setValue = (k: string, v: string) =>
    setValues((prev) => ({ ...prev, [k]: v }));

  const inputStyle: React.CSSProperties = {
    width: "100%",
    boxSizing: "border-box",
    padding: "5px 8px",
    background: colors.inputBg,
    border: `1px solid ${colors.inputBorder}`,
    color: colors.textColor,
    borderRadius: "4px",
    fontSize: "13px",
    outline: "none",
  };

  const dialogStyle: React.CSSProperties = pos
    ? { left: pos.left, top: pos.top, transform: "none" }
    : { left: "50%", top: "50%", transform: "translate(-50%, -50%)" };

  return (
    // 遮罩：硬性约束——不绑定任何关闭事件（点击不关、ESC 不关）
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.45)",
        zIndex: 1000,
      }}
    >
      <div
        ref={dialogRef}
        style={{
          position: "fixed",
          ...dialogStyle,
          width: 440,
          maxWidth: "92vw",
          background: colors.headerBg,
          border: `1px solid ${colors.headerBorder}`,
          borderRadius: 8,
          boxShadow: "0 12px 40px rgba(0,0,0,0.45)",
          zIndex: 1001,
          display: "flex",
          flexDirection: "column",
          maxHeight: "86vh",
          userSelect: "none",
        }}
      >
        {/* 标题栏：可拖动 + 双击复位 */}
        <div
          onMouseDown={startDrag}
          onDoubleClick={resetAll}
          title={allowRestore ? "拖动移动；双击复位默认值" : "拖动移动"}
          style={{
            padding: "10px 14px",
            borderBottom: `1px solid ${colors.headerBorder}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            cursor: "move",
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 600 }}>{title}</span>
          <span style={{ fontSize: 11, opacity: 0.55 }}>
            {allowRestore ? "双击标题复位" : ""}
          </span>
        </div>

        {/* Body：68vh 滚动 */}
        <div
          style={{
            padding: "10px 14px",
            overflowY: "auto",
            maxHeight: "68vh",
            flex: 1,
          }}
        >
          {hint && (
            <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 10, lineHeight: 1.5 }}>
              {hint}
            </div>
          )}
          {groups.map((g, gi) => (
            <div key={gi} style={{ marginBottom: g.name ? 14 : 6 }}>
              {g.name && (
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    opacity: 0.75,
                    margin: "6px 0 8px",
                    paddingBottom: 4,
                    borderBottom: `1px dashed ${colors.headerBorder}`,
                  }}
                >
                  {g.name}
                </div>
              )}
              {g.fields.map((f) => {
                const val = values[f.key] ?? "";
                return (
                  <div
                    key={f.key}
                    style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}
                  >
                    <label
                      style={{ width: 140, flexShrink: 0, fontSize: 13, textAlign: "right" }}
                      title={f.hint || f.label}
                    >
                      {f.label}
                    </label>
                    <div style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center" }}>
                      {f.type === "number" && (
                        <input
                          type="number"
                          value={val}
                          min={f.min}
                          max={f.max}
                          step={f.step}
                          onChange={(e) => setValue(f.key, e.target.value)}
                          style={inputStyle}
                        />
                      )}
                      {f.type === "text" && (
                        <input
                          type="text"
                          value={val}
                          placeholder={f.hint}
                          onChange={(e) => setValue(f.key, e.target.value)}
                          style={inputStyle}
                        />
                      )}
                      {f.type === "select" && (
                        <select
                          value={val}
                          onChange={(e) => setValue(f.key, e.target.value)}
                          style={{ ...inputStyle, cursor: "pointer" }}
                        >
                          {(f.options ?? []).map((o) => (
                            <option key={o} value={o}>{o}</option>
                          ))}
                        </select>
                      )}
                      {f.type === "switch" && (
                        <input
                          type="checkbox"
                          checked={val === (f.onValue ?? "on")}
                          onChange={(e) =>
                            setValue(f.key, e.target.checked ? (f.onValue ?? "on") : (f.offValue ?? "off"))
                          }
                          style={{ cursor: "pointer", width: 16, height: 16 }}
                        />
                      )}
                      {f.type === "color" && (
                        <input
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/i.test(val) ? val : "#000000"}
                          onChange={(e) => setValue(f.key, e.target.value)}
                          style={{
                            width: 48,
                            height: 24,
                            padding: 0,
                            border: `1px solid ${colors.inputBorder}`,
                            borderRadius: 4,
                            background: "transparent",
                            cursor: "pointer",
                          }}
                        />
                      )}
                      {f.hint && f.type !== "text" && (
                        <div style={{ fontSize: 11, opacity: 0.55, marginTop: 2 }}>{f.hint}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        {/* Footer：确定/取消是唯一关闭途径 */}
        <div
          style={{
            padding: "10px 14px",
            borderTop: `1px solid ${colors.headerBorder}`,
            display: "flex",
            justifyContent: "flex-end",
            gap: 10,
            flexShrink: 0,
          }}
        >
          <button
            onClick={onCancel}
            style={{
              padding: "6px 16px",
              background: theme === "dark" ? "#363a45" : "#e0e0e0",
              border: "none",
              color: colors.textColor,
              borderRadius: 4,
              cursor: "pointer",
              fontSize: 13,
            }}
          >
            取消
          </button>
          <button
            onClick={() => onOk(values)}
            style={{
              padding: "6px 16px",
              background: "#2962ff",
              border: "none",
              color: "#fff",
              borderRadius: 4,
              cursor: "pointer",
              fontSize: 13,
            }}
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
}
