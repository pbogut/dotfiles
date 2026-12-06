// OpenCode alone draws hard line breaks inside a chat column beside a sidebar.
// Keep all guesses about that UI here; links.js only knows terminal soft wraps.
import { trimUrl, visibleLinks } from "./links.js";
import { wrappedFiles } from "./file-wraps.js";
import { cellWidth, glyphs } from "./words.js";

const width = (s, cellSize) => (s.match(glyphs) ?? []).reduce((n, g) => n + cellSize(g), 0);
const startAtEnd = /\b(https?(?::(?:\/(?:\/[^\s<>"'`]*)?)?)?)$/i;
const firstToken = /^[\p{L}\p{N}._~:/?#@!$&()*+,;=%[\]-]+/u;
const hasHost = /^https?:\/\/(?:[\p{L}\p{N}-]+|\[[\da-f:]+\])/iu;
const chatIndent = /^ *(?:┃ *)?/u;
const listMarker = /^(?:\d+[.)]|[-*+•])(?: +|$)/u;

function chatColumn(line, edge, cellSize) {
  let col = 0, end = 0;
  for (const glyph of line.match(glyphs) ?? []) {
    col += cellSize(glyph);
    if (col > edge) break;
    end += glyph.length;
  }
  return line.slice(0, end).trimEnd();
}

// A table can be partly offscreen. Two matching vertical borders on
// consecutive rows suffice; a horizontal divider starts a new table cell.
function tableCells(lines, cellSize) {
  const latest = new Map(), cells = [];
  for (const [row, line] of lines.entries()) {
    if (!/^ *(?:┃ *)?│/u.test(line)) continue;
    const parts = line.split("│");
    let col = width(parts[0], cellSize) + 1;
    for (const text of parts.slice(1, -1)) {
      const span = width(text, cellSize), key = `${col}:${span}`;
      let cell = latest.get(key);
      if (!cell || cell.row + cell.lines.length !== row) {
        cell = { row, col, span, lines: [] };
        latest.set(key, cell);
        cells.push(cell);
      }
      cell.lines.push(text.trimEnd());
      col += span + 1;
    }
  }
  return cells.filter((c) => c.lines.length > 1);
}

function wrappedUrls(chat, edge, links, urlParts, lists, cellSize) {
  for (let row = 0; row + 1 < chat.length; row++) {
    const start = startAtEnd.exec(chat[row]);
    if (!start) continue;
    // OpenCode aligns wrapped list items under the text after the marker.
    const indent = chat[row].match(chatIndent)[0];
    const marker = lists ? listMarker.exec(chat[row].slice(indent.length)) : null;
    const margin = indent + " ".repeat(marker?.[0].length ?? 0);
    let raw = start[0], at = row;
    const short = hasHost.test(raw);
    while (at + 1 < chat.length) {
      const next = chat[at + 1];
      if (next.match(chatIndent)[0] !== margin) break;
      const tail = next.slice(margin.length);
      if (lists && listMarker.test(tail)) break;
      const token = firstToken.exec(tail)?.[0];
      if (!token || /^https?:/i.test(tail)) break;
      // An incomplete scheme is strong evidence. For an ambiguous wrap,
      // allow the few spare cells OpenCode leaves at the edge, or a longer
      // token that couldn't fit in the remaining space before the gutter.
      const room = edge - width(chat[at], cellSize);
      if (hasHost.test(raw) && room > 5 && width(token, cellSize) + 2 <= room) break;
      const joined = raw + token;
      if (!hasHost.test(joined) && !/^https?:\/{0,2}$/i.test(joined)) break;
      raw = joined;
      at++;
      if (tail !== token || trimUrl(raw) !== raw) break;
    }
    if (at === row || !hasHost.test(raw)) continue;
    const startCol = width(chat[row].slice(0, start.index), cellSize), marginCol = width(margin, cellSize);
    for (let r = row; r <= at; r++) urlParts.add(`${r}:${r === row ? startCol : marginCol}`);
    const url = trimUrl(raw);
    // A closing prose parenthesis marks the end of the displayed destination.
    if (short && chat[row][start.index - 1] === "(" && raw[url.length] === ")") {
      const first = links.find((l) => l.url && l.row === row && l.col === startCol);
      if (first) { first.url = url; continue; }
    }
    // For ambiguous wraps, keep the short URL and label the joined URL separately.
    links.push({
      row: short ? row + 1 : row,
      col: short ? marginCol : startCol,
      url,
    });
  }
}

export function openCodeLinks(text, cols, top, rows, files = false, ordinary, cellSize = cellWidth) {
  let links = ordinary ?? visibleLinks(text, cols, top, rows, files, cellSize);
  const lines = text.split("\n");
  // The prompt's lower border measures the chat, with or without a sidebar.
  // If this isn't a screen of painted rows, we can't use its newline indices
  // as screen positions. Keep the standard hints in that case.
  const screen = lines.slice(top, top + rows);
  const ruler = screen.findLastIndex((s) => /^ *╹▀{8,}(?:\s|$)/u.test(s));
  const end = ruler < 0 ? screen.length : ruler + 1;
  if (lines.slice(0, top + end).some((s) => width(s, cellSize) > cols)) return links;
  const edge = ruler < 0 ? cols : screen[ruler].match(/^ *╹▀+/u)[0].length;
  const chat = ruler < 0 ? screen : screen.slice(0, ruler).map((s) => chatColumn(s, edge, cellSize));
  const urlParts = new Set();
  if (ruler >= 0) {
    wrappedUrls(chat, edge, links, urlParts, true, cellSize);
    if (files) links.push(...wrappedFiles(chat, edge, urlParts, { chat: true }, cellSize));
  }
  for (const cell of tableCells(chat, cellSize)) {
    const urls = visibleLinks(cell.lines.join("\n"), cell.span, 0, cell.lines.length, false, cellSize);
    const parts = new Set();
    // A numeric URL tail such as "161)" is not a list item inside a cell.
    wrappedUrls(cell.lines, cell.span, urls, parts, false, cellSize);
    for (const url of urls) {
      const target = { ...url, row: cell.row + url.row, col: cell.col + url.col };
      const first = links.find((l) => l.url && l.row === target.row && l.col === target.col);
      if (first) first.url = target.url;
      else links.push(target);
    }
    for (const part of parts) {
      const [row, col] = part.split(":").map(Number);
      urlParts.add(`${cell.row + row}:${cell.col + col}`);
    }
    if (files) links.push(...wrappedFiles(cell.lines, cell.span, parts, cell, cellSize));
  }
  if (files) links = links.filter((l) => !l.path || !urlParts.has(`${l.row}:${l.col}`));
  return links.sort((a, b) => a.row - b.row || a.col - b.col);
}
