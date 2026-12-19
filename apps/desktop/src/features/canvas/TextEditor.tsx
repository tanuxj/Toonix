import { useLayoutEffect, useRef, useState } from "react";
import { cssFont } from "@toonix/engine";
import { useCanvasSession } from "./canvasState";
import { activeCanvas } from "./controller";
import { measureText } from "./measure";

const NEW_TEXT = {
  fontFamily: "Inter",
  fontSize: 48,
  fontWeight: 400,
  lineHeight: 1.2,
  align: "left" as const,
};

/** Inline editor for text objects, drawn exactly over the text on the canvas. */
export function TextEditorOverlay() {
  const edit = useCanvasSession((s) => s.textEdit);
  if (!edit) return null;
  return (
    <TextEditorBox key={edit.nodeId ?? `new:${edit.at?.x ?? 0}:${edit.at?.y ?? 0}`} initial={edit.value} />
  );
}

function TextEditorBox({ initial }: { initial: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(initial);
  const done = useRef(false);

  const commit = () => {
    if (done.current) return;
    done.current = true;
    activeCanvas()?.commitText(value);
  };

  useLayoutEffect(() => {
    const el = ref.current;
    const canvas = activeCanvas();
    if (!el || !canvas) return undefined;
    const place = () => {
      const frame = canvas.textFrame();
      if (!frame) return;
      const style = frame.node ?? NEW_TEXT;
      const maxWidth = frame.node
        ? frame.node.maxWidth
        : (useCanvasSession.getState().textEdit?.maxWidth ?? null);
      const font = cssFont(style);
      const lines = value.split("\n");
      const widest = Math.max(...lines.map((l) => measureText(l, font)));
      el.style.transform = `matrix(${frame.matrix.join(",")})`;
      el.style.font = font;
      el.style.lineHeight = `${style.fontSize * style.lineHeight}px`;
      el.style.textAlign = style.align;
      el.style.width = `${maxWidth ?? Math.max(style.fontSize, widest + style.fontSize)}px`;
      el.style.height = `${Math.max(1, lines.length) * style.fontSize * style.lineHeight}px`;
      if (frame.node?.fill.kind === "solid") el.style.color = frame.node.fill.color;
    };
    place();
    return canvas.onCameraChange(place);
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.select();
  }, []);

  return (
    <textarea
      ref={ref}
      className="canvas-text-editor"
      aria-label="Text"
      spellCheck
      value={value}
      onChange={(e) => {
        setValue(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
          e.preventDefault();
          e.stopPropagation();
          commit();
        }
      }}
    />
  );
}
