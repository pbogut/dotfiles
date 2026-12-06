// Text-only link scanning still uses these helpers. Copy motions below use the
// terminal's actual grapheme cells and widths instead.
export const glyphs =
  /(?:\p{Regional_Indicator}{2}|[^\p{Mark}\u200d])[\p{Mark}\p{Emoji_Modifier}\ufe0e\ufe0f]*(?:\u200d.[\p{Mark}\p{Emoji_Modifier}\ufe0e\ufe0f]*)*/gu;

export function cellWidth(glyph) {
  const code = glyph.codePointAt(0);
  if (/\p{Emoji_Presentation}|\ufe0f/u.test(glyph)) return 2;
  return code >= 0x1100 &&
    (code <= 0x115f ||
      code === 0x2329 ||
      code === 0x232a ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x20000 && code <= 0x3fffd))
    ? 2
    : 1;
}

// Read a fresh, bounded window for each motion. Only walking past that window
// fetches another chunk; neither nearby words nor ^ read the whole scrollback.
export function wordTarget(readRows, at, motion) {
  const backward = motion === "b" || motion === "B";
  const whitespaceOnly = ["W", "E", "B"].includes(motion);
  const cache = new Map();
  let total;
  function row(index) {
    if (!cache.has(index)) {
      const from = backward ? Math.max(0, index - 127) : index;
      const count = motion === "^" ? 1 : 128;
      const result = readRows(from, count);
      if (!result) throw new Error("Terminal view is not attached.");
      total = result.total;
      for (let i = 0; i < result.rows.length; i++) {
        const source = result.rows[i];
        const cells = [];
        let col = 0;
        for (const cell of source.cells) {
          const kind = !cell.text || /^\s/u.test(cell.text)
            ? 0
            : whitespaceOnly || /^[\p{L}\p{N}_]/u.test(cell.text) ? 1 : 2;
          cells.push({ row: from + i, col, kind, text: cell.text, width: cell.wide ? 2 : 1 });
          col += cell.wide ? 2 : 1;
        }
        // Unused columns are not part of a hard line. Explicit spaces are.
        if (!source.wrapped) {
          while (cells.length && !cells.at(-1).text) cells.pop();
        }
        if (!cells.length) cells.push({ row: from + i, col: 0, kind: 3 });
        cache.set(from + i, { cells, wrapped: source.wrapped });
      }
      if (!cache.has(index)) throw new Error("Terminal row is no longer available.");
    }
    return cache.get(index);
  }
  const cells = row(at.row).cells;
  if (motion === "^") {
    const first = cells.find((cell) => cell.kind === 1 || cell.kind === 2);
    return { row: at.row, col: (first ?? cells.at(-1)).col };
  }
  function step(cell, direction) {
    const cells = row(cell.row).cells;
    const next = direction > 0
      ? cells.find((next) => next.col > cell.col)
      : cells.findLast((next) => next.col < cell.col);
    if (next) return next;
    const index = cell.row + direction;
    if (index < 0 || index >= total) return null;
    const adjacent = row(index).cells;
    return direction > 0 ? adjacent[0] : adjacent.at(-1);
  }
  function joined(left, right) {
    return left.kind !== 3 && left.kind === right.kind &&
      (left.row === right.row || row(left.row).wrapped);
  }
  const position = (cell) => ({ row: cell.row, col: cell.col });
  // A wide cell's second column belongs to the same grapheme. Beyond the
  // populated part of a row the copy cursor is on whitespace, not its last word.
  const current = cells.find((cell) =>
    cell.col <= at.col && at.col < cell.col + (cell.width ?? 1)) ?? { ...at, kind: 0 };
  motion = motion.toLowerCase();
  if (motion === "b") {
    let target = step(current, -1);
    while (target && !target.kind) target = step(target, -1);
    if (!target) return position(current);
    for (let previous; (previous = step(target, -1)) && joined(previous, target);) {
      target = previous;
    }
    return position(target);
  }
  let target = current;
  let next = step(current, 1);
  if (motion === "w" && current.kind) {
    while (next && joined(target, next)) {
      target = next;
      next = step(target, 1);
    }
  }
  while (next && (!next.kind || (motion === "e" && next.kind === 3))) {
    next = step(next, 1);
  }
  if (!next) return position(target);
  target = next;
  if (motion === "e") {
    while ((next = step(target, 1)) && joined(target, next)) target = next;
  }
  return position(target);
}
