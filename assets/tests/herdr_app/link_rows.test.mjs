import assert from "node:assert/strict";
import { test } from "node:test";
import { rowLinks, visibleRows } from "../../../dot_config/herdr-app/mods/pbogut-links/rows.js";
import { openCodeLinks } from "../../../dot_config/herdr-app/mods/pbogut-links/opencode-wraps.js";
import { lazygitLinks } from "../../../dot_config/herdr-app/mods/pbogut-links/lazygit-wraps.js";
import { cellWidth, glyphs } from "../../../dot_config/herdr-app/mods/pbogut-links/words.js";

function row(text, wrapped = false) {
  return { cells: (text.match(glyphs) ?? []).map(text => ({ text, wide: cellWidth(text) === 2 })), wrapped };
}

test("native reads cover only the viewport, in at most 128-row pages", () => {
  const calls = [];
  const rows = visibleRows((...args) => {
    calls.push(args);
    return { total: 90000, rows: Array.from({ length: args[2] }, () => row("")) };
  }, "remote/t1", 80000, 260);
  assert.equal(rows.length, 260);
  assert.deepEqual(calls, [
    ["remote/t1", 80000, 128], ["remote/t1", 80128, 128], ["remote/t1", 80256, 4],
  ]);
});

test("missing views and a short final page do not trigger history reads", () => {
  assert.equal(visibleRows(() => null, "t1", 900, 24), null);
  let calls = 0;
  assert.deepEqual(visibleRows(() => {
    calls++;
    return { total: 902, rows: [row(""), row("")] };
  }, "t1", 900, 24), [row(""), row("")]);
  assert.equal(calls, 1);
});

test("soft-wrapped URLs join across a native read page boundary", () => {
  const screen = Array.from({ length: 130 }, () => row(""));
  screen[127] = row("https://a.test/", true);
  screen[128] = row("path");
  const rows = visibleRows((_terminal, from, count) => ({
    total: 50000, rows: screen.slice(from - 40000, from - 40000 + count),
  }), "t1", 40000, 130);
  assert.deepEqual(rowLinks(rows, 20), [{ row: 127, col: 0, url: "https://a.test/path" }]);
});

test("physical rows preserve blanks, native widths, and soft-wrap positions", () => {
  const first = row("https://a.test/", true);
  const second = row("path");
  const third = row(" 界e\u0301 https://b.test");
  third.cells[0].text = "";
  const nativeWidth = row("x https://c.test");
  nativeWidth.cells[0].wide = true;
  assert.deepEqual(rowLinks([first, second, row(""), third, nativeWidth], 30), [
    { row: 0, col: 0, url: "https://a.test/path" },
    { row: 3, col: 5, url: "https://b.test" },
    { row: 4, col: 3, url: "https://c.test" },
  ]);
});

test("links on a continuation row and a full hard row keep their physical positions", () => {
  const rows = [row("界      ", true), row(" https://a.test"), row("https://b.test"), row("https://c.test")];
  assert.deepEqual(rowLinks(rows, 14), [
    { row: 1, col: 1, url: "https://a.test" },
    { row: 2, col: 0, url: "https://b.test" },
    { row: 3, col: 0, url: "https://c.test" },
  ]);
});

test("native rows keep OpenCode chat, table, and Lazygit hard-wrap heuristics", () => {
  const screens = [
    [openCodeLinks, ["  http://", "  README.md", "  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀"]],
    [openCodeLinks, ["│ http:// │", "│ x.test  │"]],
    [lazygitLinks, ["╭───────────╮", "│https://x/a│", "│README.md  │", "│           │", "│main.lua:4 │", "╰───────────╯"]],
  ];
  for (const [scan, screen] of screens) {
    const expected = scan(screen.join("\n"), 40, 0, screen.length, true);
    assert.deepEqual(rowLinks(screen.map(text => row(text)), 40, scan, true), expected);
  }
});

test("OpenCode and Lazygit geometry uses native widths in both mismatch directions", () => {
  for (const [glyph, wide] of [["⌚︎", false], ["☀", true]]) {
    const width = wide ? 2 : 1;
    assert.notEqual(cellWidth(glyph), width);
    const native = (text, cols) => {
      const result = row(text);
      for (const cell of result.cells) if (cell.text === glyph) cell.wide = wide;
      const used = result.cells.reduce((n, cell) => n + (cell.wide ? 2 : 1), 0);
      result.cells.push(...Array.from({ length: cols - used }, () => ({ text: "", wide: false })));
      return result;
    };
    const chat = [
      native(glyph, 30),
      native(`  ${glyph} http://`, 30),
      native("  x.test", 30),
      native("  ╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀", 30),
    ];
    assert.deepEqual(rowLinks(chat, 30, openCodeLinks), [
      { row: 1, col: 3 + width, url: "http://x.test" },
    ], `OpenCode ${glyph}`);
    const table = [
      native(`│ ${glyph}${" ".repeat(3 - width)}│ http:// │`, 30),
      native("│    │ x.test  │", 30),
    ];
    assert.deepEqual(rowLinks(table, 30, openCodeLinks), [
      { row: 0, col: 7, url: "http://x.test" },
    ], `OpenCode table ${glyph}`);

    const inside = text => {
      const result = native(`│${text}`, 21);
      result.cells.push({ text: "│", wide: false });
      return result;
    };
    const panel = [
      native("╭────────────────────╮", 22),
      inside(`${glyph} http://`),
      inside("x.test"),
      native("╰────────────────────╯", 22),
    ];
    assert.deepEqual(rowLinks(panel, 22, lazygitLinks), [
      { row: 1, col: 2 + width, url: "http://x.test" },
    ], `Lazygit ${glyph}`);
  }
});
