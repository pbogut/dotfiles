import assert from "node:assert/strict";
import { test } from "node:test";
import { wordTarget } from "../../../dot_config/herdr-app/mods/pbogut-copy/words.js";

const row = (text, wrapped = false) => ({
  cells: Array.from(text, text => ({ text, wide: false })), wrapped,
});
function fixture(rows) {
  const calls = [];
  return {
    calls,
    move: (at, motion) => wordTarget((from, count) => {
      assert.ok(count > 0 && count <= 128);
      calls.push({ from, count });
      return { total: rows.length, rows: rows.slice(from, from + count) };
    }, at, motion),
  };
}

test("Vim word starts and ends distinguish punctuation, underscores, and whitespace", () => {
  const app = fixture([row("one_two...  three four")]);
  for (const [motion, col, expected] of [
    ["w", 0, 7], ["w", 3, 7], ["w", 7, 12], ["w", 10, 12], ["w", 12, 18],
    ["e", 0, 6], ["e", 6, 9], ["e", 7, 9], ["e", 9, 16], ["e", 10, 16],
    ["b", 6, 0], ["b", 7, 0], ["b", 9, 7], ["b", 12, 7], ["b", 18, 12],
  ]) assert.deepEqual(app.move({ row: 0, col }, motion), { row: 0, col: expected }, `${motion} at ${col}`);
});

test("hard newlines break words, empty lines stop w/b, and e skips them", () => {
  const app = fixture([row("one"), row(""), row("  two"), row("three")]);
  for (const [motion, r, col, expectedRow, expectedCol] of [
    ["w", 0, 0, 1, 0], ["w", 1, 0, 2, 2], ["w", 2, 2, 3, 0],
    ["e", 0, 2, 2, 4], ["e", 2, 4, 3, 4],
    ["b", 2, 2, 1, 0], ["b", 1, 0, 0, 0], ["b", 3, 0, 2, 2],
  ]) assert.deepEqual(app.move({ row: r, col }, motion), { row: expectedRow, col: expectedCol });
});

test("soft wraps preserve words but exact-width hard rows break them", () => {
  const app = fixture([row("abcdefghij", true), row("k two"), row("1234567890"), row("next")]);
  assert.deepEqual(app.move({ row: 0, col: 0 }, "e"), { row: 1, col: 0 });
  assert.deepEqual(app.move({ row: 0, col: 0 }, "w"), { row: 1, col: 2 });
  assert.deepEqual(app.move({ row: 1, col: 0 }, "b"), { row: 0, col: 0 });
  assert.deepEqual(app.move({ row: 2, col: 0 }, "w"), { row: 3, col: 0 });
});

test("native grapheme widths govern columns, including omitted wrap-head spacers", () => {
  const cells = ["c", "a", "f", "é", " ", "e\u0301", " ", "界", "面", " ", "👩‍💻", " ", "n"];
  const app = fixture([{ cells: cells.map(text => ({ text, wide: ["界", "面", "👩‍💻"].includes(text) })), wrapped: false }]);
  for (const [motion, col, expected] of [
    ["w", 0, 5], ["w", 5, 7], ["e", 7, 9], ["w", 7, 12],
    ["w", 12, 15], ["b", 15, 12], ["b", 12, 7], ["e", 8, 9],
  ]) assert.deepEqual(app.move({ row: 0, col }, motion), { row: 0, col: expected });
  const wrap = fixture([row("abcd", true), {
    cells: [{ text: "界", wide: true }, ...row(" end").cells], wrapped: false,
  }]);
  assert.deepEqual(wrap.move({ row: 0, col: 0 }, "e"), { row: 1, col: 0 });
  assert.deepEqual(wrap.move({ row: 1, col: 1 }, "w"), { row: 1, col: 3 });
  assert.deepEqual(wrap.move({ row: 1, col: 0 }, "b"), { row: 0, col: 0 });
});

test("W/E/B use whitespace boundaries and keep punctuation across soft wraps", () => {
  const app = fixture([row("src/foo.js  https://a.b/x?q=1  next")]);
  for (const [motion, col, expected] of [
    ["W", 0, 12], ["W", 3, 12], ["W", 12, 31], ["W", 29, 31],
    ["E", 0, 9], ["E", 9, 28], ["E", 12, 28], ["E", 29, 34],
    ["B", 9, 0], ["B", 12, 0], ["B", 28, 12], ["B", 31, 12],
  ]) assert.deepEqual(app.move({ row: 0, col }, motion), { row: 0, col: expected });
  assert.deepEqual(fixture([row("a/b.", true), row("c")]).move({ row: 0, col: 0 }, "E"), { row: 1, col: 0 });
});

test("^ reads only the physical row and ignores unused cells", () => {
  const app = fixture([row("  one"), row("   "), { cells: [{ text: "", wide: false }], wrapped: false }]);
  for (const [r, expected] of [[0, 2], [1, 2], [2, 0]]) {
    assert.deepEqual(app.move({ row: r, col: 15 }, "^"), { row: r, col: expected });
  }
  assert.deepEqual(app.calls, [{ from: 0, count: 1 }, { from: 1, count: 1 }, { from: 2, count: 1 }]);
});

test("motions fetch further chunks only when needed, forward and backward beyond 128 rows", () => {
  const app = fixture(Array.from({ length: 10000 }, (_, i) => row(i === 400 ? "word next" : "aaaa", i !== 400)));
  assert.deepEqual(app.move({ row: 200, col: 0 }, "e"), { row: 400, col: 3 });
  assert.equal(app.calls.length, 2);
  assert.deepEqual(app.calls.map(c => c.from), [200, 328]);
  app.calls.length = 0;
  assert.deepEqual(app.move({ row: 400, col: 3 }, "b"), { row: 0, col: 0 });
  assert.deepEqual(app.calls.map(c => c.from), [273, 145, 17, 0]);
  app.calls.length = 0;
  assert.deepEqual(app.move({ row: 400, col: 0 }, "w"), { row: 400, col: 5 });
  assert.equal(app.calls.length, 1);
});

test("long whitespace runs skip chunks while hard blank rows remain stops", () => {
  const app = fixture([row("one"), ...Array.from({ length: 260 }, () => row(" ")), row("two"), row("")]);
  assert.deepEqual(app.move({ row: 0, col: 0 }, "w"), { row: 261, col: 0 });
  assert.deepEqual(app.move({ row: 261, col: 0 }, "b"), { row: 0, col: 0 });
  assert.deepEqual(app.move({ row: 261, col: 2 }, "w"), { row: 262, col: 0 });
  assert.deepEqual(app.move({ row: 261, col: 2 }, "e"), { row: 261, col: 2 });
});

test("ends never reverse direction, and missing attached rows fail explicitly", () => {
  const app = fixture([row("one")]);
  for (const motion of ["w", "e"]) {
    assert.deepEqual(app.move({ row: 0, col: 10 }, motion), { row: 0, col: 10 });
    assert.deepEqual(app.move({ row: 0, col: 2 }, motion), { row: 0, col: 2 });
  }
  assert.deepEqual(app.move({ row: 0, col: 0 }, "b"), { row: 0, col: 0 });
  assert.throws(() => wordTarget(() => null, { row: 0, col: 0 }, "w"), /not attached/);
});
