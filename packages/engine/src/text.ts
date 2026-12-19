/**
 * Text layout. The engine wraps and measures text itself so that bounds, hit testing, the inline
 * editor and the renderer all agree on where every line is.
 */
import type { SceneNode } from "@toonix/core";

export type TextNodeData = Extract<SceneNode, { type: "text" }>;

/** Width of `text` in px when drawn with the CSS `font` shorthand. */
export type MeasureText = (text: string, font: string) => number;

export interface TextLayout {
  lines: string[];
  lineWidths: number[];
  /** Box width: the wrap width when set, otherwise the widest line. */
  width: number;
  height: number;
  lineHeightPx: number;
  font: string;
}

export function cssFont(node: Pick<TextNodeData, "fontWeight" | "fontSize" | "fontFamily">): string {
  const family = /[\s,"']/.test(node.fontFamily) ? `"${node.fontFamily.replace(/"/g, "")}"` : node.fontFamily;
  return `${node.fontWeight} ${node.fontSize}px ${family}, "Segoe UI", system-ui, sans-serif`;
}

/**
 * A measurer for environments without canvas text metrics (tests, Node). Average glyph widths of a
 * sans-serif face; good enough for layout tests, replaced by real metrics in the app.
 */
export const estimateTextWidth: MeasureText = (text, font) => {
  const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 16);
  const bold = /^(?:[6-9]00)\b/.test(font) ? 1.06 : 1;
  let units = 0;
  for (const ch of text) {
    if (ch === " ") units += 0.28;
    else if (/[iljI.,'|!:;]/.test(ch)) units += 0.3;
    else if (/[mwMW@]/.test(ch)) units += 0.85;
    else if (/[A-Z0-9]/.test(ch)) units += 0.64;
    else units += 0.54;
  }
  return units * size * bold;
};

/** Breaks text into lines on newlines and, with a wrap width, between words. */
export function layoutText(node: TextNodeData, measure: MeasureText): TextLayout {
  const font = cssFont(node);
  const lineHeightPx = node.fontSize * node.lineHeight;
  const lines: string[] = [];
  for (const paragraph of node.text.split("\n")) {
    if (node.maxWidth === null) {
      lines.push(paragraph);
      continue;
    }
    const words = paragraph.split(/(\s+)/);
    let line = "";
    for (const word of words) {
      const candidate = line + word;
      if (line !== "" && word.trim() !== "" && measure(candidate.trimEnd(), font) > node.maxWidth) {
        lines.push(line.trimEnd());
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line.trimEnd());
  }
  const lineWidths = lines.map((l) => measure(l, font));
  const widest = Math.max(0, ...lineWidths);
  return {
    lines,
    lineWidths,
    width: node.maxWidth ?? widest,
    // An empty text still has the height of one line, so it can be seen and clicked.
    height: Math.max(1, lines.length) * lineHeightPx,
    lineHeightPx,
    font,
  };
}

/** Left edge of a line inside the text box, for the node's alignment. */
export function lineOffset(layout: TextLayout, index: number, align: TextNodeData["align"]): number {
  const w = layout.lineWidths[index] ?? 0;
  if (align === "center") return (layout.width - w) / 2;
  if (align === "right") return layout.width - w;
  return 0;
}
