/** Text widths from the browser's canvas text metrics (the same fonts Pixi draws with). */
import { estimateTextWidth, type MeasureText } from "@toonix/engine";

const cache = new Map<string, number>();
let context: CanvasRenderingContext2D | null | undefined;

export const measureText: MeasureText = (text, font) => {
  const key = `${font}\n${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (context === undefined) {
    try {
      context = document.createElement("canvas").getContext("2d");
    } catch {
      context = null;
    }
  }
  let width: number;
  if (context) {
    context.font = font;
    width = context.measureText(text).width;
  } else {
    width = estimateTextWidth(text, font);
  }
  if (cache.size > 5000) cache.clear();
  cache.set(key, width);
  return width;
};
