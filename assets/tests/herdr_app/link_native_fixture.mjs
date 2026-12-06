import assert from "node:assert/strict";
import { rowLinks } from "../../../dot_config/herdr-app/mods/pbogut-links/rows.js";
import { cellWidth, glyphs } from "../../../dot_config/herdr-app/mods/pbogut-links/words.js";

// Run the existing painted-screen regressions through the native row adapter
// too. Empty terminal cells pad the screen instead of disappearing at EOL.
export function withNativeRows(scan) {
  return (text, cols, top, count, files = false) => {
    const expected = scan(text, cols, top, count, files);
    const rows = text.split("\n").slice(top, top + count).map(line => {
      const cells = (line.match(glyphs) ?? []).map(text => ({ text, wide: cellWidth(text) === 2 }));
      const width = cells.reduce((n, cell) => n + (cell.wide ? 2 : 1), 0);
      cells.push(...Array.from({ length: Math.max(0, cols - width) }, () => ({ text: "", wide: false })));
      return { cells, wrapped: false };
    });
    assert.deepEqual(rowLinks(rows, cols, scan, files), expected);
    return expected;
  };
}
