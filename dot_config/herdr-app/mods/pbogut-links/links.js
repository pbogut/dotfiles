import { cellWidth, glyphs } from "./words.js";

export function trimUrl(url) {
  const pairs = { ")": "(", "]": "[", "}": "{" };
  for (;;) {
    url = url.replace(/[.,;:!?]+$/, "");
    const close = url.at(-1), open = pairs[close];
    if (!open || url.split(close).length <= url.split(open).length) return url;
    url = url.slice(0, -1);
  }
}

const web = /\bhttps?:\/\/[^\s<>"'`\x00-\x1f]+/gi;
// Only a line number can follow a colon inside a file token. Otherwise
// a label like URL:https://example.test would consume the URL too.
const word = /(?<![^\s("'`[<{│┃|])[\p{L}\p{N}_./@+-][\p{L}\p{M}\p{N}_./@+#–-]*(?::\d+(?:[-–]\d+)?)?(?=[.,;:!?]*(?:[\s)"'`\]}>│┃|]|$))/u;
const webOrFile = new RegExp(`${web.source}|${word.source}`, "giu");
const file = /^(\/?[\p{L}\p{N}_.@+-][\p{L}\p{M}\p{N}_./@+ -]*)(?::(\d+)(?:[-–]\d+)?|#L(\d+)(?:[-–]L\d+)?)?[.,;:!?]*$/iu;
export const delimiters = { "(": ")", "[": "]", "{": "}", "<": ">", '"': '"', "'": "'", "`": "`" };

export function parseFile(token) {
  const match = file.exec(token);
  if (!match) return;
  const path = match[1].replace(/\.+$/, ""), digits = match[2] ?? match[3];
  const line = digits === undefined ? null : Number(digits);
  if (path && (line === null || (Number.isSafeInteger(line) && line > 0)))
    return { path, line };
}

// Consume URLs first. Inside matching delimiters, try the whole path before
// treating its words as independent files.
function* lineLinks(line, files) {
  let end = 0;
  for (const { 0: token, index } of line.matchAll(files ? webOrFile : web)) {
    if (index < end) continue;
    if (/^https?:\/\//i.test(token)) {
      const url = trimUrl(token);
      if (/^https?:\/\/[^/?#]/i.test(url)) yield { index, target: { url } };
      continue;
    }
    const close = delimiters[line[index - 1]];
    const stop = close ? line.indexOf(close, index) : -1;
    const full = stop > index + token.length && parseFile(line.slice(index, stop));
    if (full) end = stop;
    const target = full || parseFile(token);
    if (target) yield { index, target };
  }
}

// Text scanners count display cells rather than UTF-16 offsets. The native
// row adapter supplies the terminal's actual grapheme widths.
export function visibleLinks(text, cols, top, rows, files = false, cellSize = cellWidth) {
  const found = [];
  let row = 0;
  for (const line of text.split("\n")) {
    if (row >= top + rows) break;
    const matches = lineLinks(line, files);
    let match = matches.next().value, col = 0, index = 0;
    for (const glyph of line.match(glyphs) ?? []) {
      const width = cellSize(glyph);
      if (col + width > cols) { row++; col = 0; }
      if (match?.index === index) {
        if (row >= top && row < top + rows) {
          found.push({ row: row - top, col, ...match.target });
        }
        match = matches.next().value;
      }
      col += width;
      index += glyph.length;
    }
    row++;
  }
  return found;
}

export async function existingTargets(targets, exec, options) {
  if (!options.cwd) targets = targets.filter((t) => t.url || t.path.startsWith("/"));
  const paths = [...new Set(targets.filter((t) => t.path).map((t) => t.path))];
  if (!paths.length) return targets;
  const result = await exec("sh", ["-c",
    'for p do if [ -f "$p" ]; then printf "%s\\n" "$p"; fi; done', "files", ...paths], options);
  const existing = new Set(result.code === 0 ? result.stdout.split("\n") : []);
  const valid = targets.filter((t) => t.url || existing.has(t.path));
  if (!valid.some((t) => t.wrap)) return valid;
  const cell = ({ row, col }) => `${row}:${col}`;
  const labels = new Map(valid.filter((t) => !t.wrap).map((t) => [cell(t), t]));
  // Try the longest existing join at the earliest start. If it doesn't
  // exist, the individual fragments keep their ordinary hints.
  const joined = valid.filter((t) => t.wrap).sort((a, b) =>
    a.row - b.row || a.col - b.col || b.wrap.length - a.wrap.length);
  const used = new Set();
  for (const { row, col, path, line, wrap, span } of joined) {
    const key = cell({ row, col });
    if (used.has(key) || labels.get(key)?.url) continue;
    if (span) {
      // Suppress both plain words and later joins starting inside this path.
      const last = wrap.at(-1).row;
      for (const hint of valid) {
        if (hint.url || hint.row < row || hint.row > last) continue;
        const from = hint.row === row ? col : span.left;
        const to = hint.row === last ? span.end : span.right;
        if (hint.col < from || hint.col >= to) continue;
        labels.delete(cell(hint));
        used.add(cell(hint));
      }
    }
    const short = labels.get(key);
    const pos = short && short.path !== path ? wrap[0] : { row, col };
    used.add(key);
    for (const part of wrap) {
      used.add(cell(part));
      labels.delete(cell(part));
    }
    labels.set(cell(pos), { ...pos, path, line });
  }
  return [...labels.values()].sort((a, b) => a.row - b.row || a.col - b.col);
}

// Herdr fits whole cells and centers the unused height. Simply dividing the
// width by cols would distribute the unused right margin across every label.
// The configured monitors use 1x or 2x scale (integer or half-pixel cells).
export function grid(box, cols, rows, zoom, fontSize) {
  const step = (length, count, nominal) => {
    const hi = Math.floor(2 * length / count) / 2;
    const lo = (Math.floor(2 * length / (count + 1)) + 1) / 2;
    return Math.max(lo, Math.min(hi, Math.round(2 * nominal) / 2));
  };
  const w = step(box.width, cols, fontSize * zoom * 0.6);
  const h = step(box.height, rows, fontSize * zoom * 1.32);
  return {
    left: box.left / zoom, top: Math.floor(Math.max(0, box.height - rows * h) / 2) / zoom,
    w: w / zoom, h: h / zoom,
  };
}
