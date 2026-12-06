import { visibleLinks } from "./links.js";
import { cellWidth } from "./words.js";

export function visibleRows(read, terminal, top, count) {
  const rows = [];
  while (rows.length < count) {
    const size = Math.min(128, count - rows.length);
    const page = read(terminal, top + rows.length, size);
    if (!page) return null;
    rows.push(...page.rows);
    if (page.rows.length < size) break;
  }
  return rows;
}

// Keep the painted rows for application-specific hard-wrap guesses, and join
// only native soft wraps for ordinary links. All scanners measure graphemes
// using the terminal's widths, including when slicing panels or table cells.
export function rowLinks(rows, cols, scan = visibleLinks, files = false) {
  const widths = new Map(rows.flatMap(row => row.cells.map(cell => [cell.text || " ", cell.wide ? 2 : 1])));
  const cellSize = glyph => widths.get(glyph) ?? cellWidth(glyph);
  const lines = [], ordinary = [];
  let logical = "", positions = new Map(), offset = 0;
  for (const [row, { cells, wrapped }] of rows.entries()) {
    let text = "", col = 0;
    for (const cell of cells) {
      const value = cell.text || " ";
      const width = cell.wide ? 2 : 1;
      positions.set(offset, { row, col });
      text += value;
      logical += value;
      offset += width;
      col += width;
    }
    lines.push(text);
    if (!wrapped || row === rows.length - 1) {
      for (const link of visibleLinks(logical, Infinity, 0, 1, files, cellSize)) {
        const position = positions.get(link.col);
        if (position) ordinary.push({ ...link, ...position });
      }
      logical = "";
      positions = new Map();
      offset = 0;
    }
  }
  return scan === visibleLinks ? ordinary
    : scan(lines.join("\n"), cols, 0, rows.length, files, ordinary, cellSize);
}
