import { delimiters, parseFile } from "./links.js";
import { cellWidth, glyphs } from "./words.js";

const width = (s, cellSize) => (s.match(glyphs) ?? []).reduce((n, g) => n + cellSize(g), 0);
const endToken = /(?<![^\s("'`[<{│┃|])([\p{L}\p{N}_./@+-][\p{L}\p{M}\p{N}_./@+#:–-]*)$/u;
const delimitedStart = /(?<=[("'`[<{])[\p{L}\p{N}_./@+-][\p{L}\p{M}\p{N}_./@+#:– -]*$/u;
const firstToken = /^[\p{L}\p{M}\p{N}_./@+#:–-]+(?=[,;!?]*(?:[\s)"'`\]}>]|$))/u;
// Partial suffixes are enough to keep joining; parseFile validates the result.
const lineSuffix = /(?::\d*(?:[-–]\d*)?|#L?\d*(?:[-–]L?\d*)?)$/i;

// Each row is already clipped to one panel or the chat column. Keep partial
// joins too: only the filesystem can tell which row actually ends the path.
export function wrappedFiles(lines, edge, urlParts, { chat = false, row: y = 0, col: x = 0 } = {}, cellSize = cellWidth) {
  const found = [];
  const margin = chat ? /^ *(?:┃ *)?/u : /^ */u;
  const margins = lines.map((s) => s.match(margin)[0]);
  const rooms = lines.map((s) => edge - width(s, cellSize));
  for (let row = 0; row + 1 < lines.length; row++) {
    const start = delimitedStart.exec(lines[row]) ?? endToken.exec(lines[row]);
    if (!start) continue;
    const before = lines[row].slice(0, start.index), col = width(before, cellSize);
    if (urlParts.has(`${row}:${col}`) || /\bhttps?:\/\/[^\s<>"'`]*$/i.test(before)) continue;
    const close = delimiters[before.at(-1)];
    let raw = start[0];
    const wrap = [], breaks = [];
    for (let at = row + 1; at < lines.length; at++) {
      if (chat && margins[at] !== margins[row]) break;
      const indent = width(margins[at], cellSize), tail = lines[at].slice(margins[at].length);
      const stop = close ? tail.indexOf(close) : -1;
      // Keep spaces on intermediate rows until the matching delimiter.
      const part = close ? (stop < 0 ? tail : tail.slice(0, stop)) : firstToken.exec(tail)?.[0];
      if (!part || urlParts.has(`${at}:${indent}`) || /^[a-z][\w+.-]*:\/\//i.test(tail)) break;
      // A slash boundary or split line suffix can wrap early. Otherwise
      // the continuation must plausibly have run out of room.
      if (!raw.endsWith("/") && !/^[/#:–-]/.test(part) && !lineSuffix.test(raw) &&
          rooms[at - 1] > 4 && width(part, cellSize) + 2 <= rooms[at - 1]) break;
      wrap.push({ row: y + at, col: x + indent });
      if (close) breaks.push(raw.length);
      raw += part;
      if (stop >= 0) {
        // A word wrap can swallow a space at any break. Try the literal
        // join first, then restore one space at each possible boundary.
        const alternatives = breaks.map(i => `${raw.slice(0, i)} ${raw.slice(i)}`);
        for (const token of [raw, ...alternatives]) {
          const target = parseFile(token);
          if (!target) continue;
          const span = target.path.includes(" ") && {
            left: x, right: x + edge, end: x + indent + width(part, cellSize),
          };
          found.push({ row: y + row, col: x + col, ...target, wrap, span });
        }
        break;
      }
      const target = parseFile(raw);
      if (target) found.push({ row: y + row, col: x + col, ...target, wrap: [...wrap] });
      if (tail !== part || (!target && !lineSuffix.test(raw))) break;
    }
  }
  return found;
}
