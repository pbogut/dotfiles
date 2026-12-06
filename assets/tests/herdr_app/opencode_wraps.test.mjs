import assert from "node:assert/strict";
import { test } from "node:test";
import { openCodeLinks as openCode } from "../../../dot_config/herdr-app/mods/pbogut-links/opencode-wraps.js";
import { visibleLinks } from "../../../dot_config/herdr-app/mods/pbogut-links/links.js";
import { withNativeRows } from "./link_native_fixture.mjs";

const openCodeLinks = withNativeRows(openCode);

function screen(edge, chat, sidebar = []) {
  const border = "  ╹" + "▀".repeat(edge - 3);
  return [...chat.map((line, i) => line.padEnd(edge + 4) + (sidebar[i] ?? "")), border].join("\n");
}
const scan = (text) => openCodeLinks(text, 150, 0, 40);

test("the sidebar snapshot's bare scheme opens the hostname from the chat column", () => {
  const text = screen(99, [
    "     open. Esc cancels. The shortcut is installed, and the changes are open for review (http://",
    "     plannotator.localhost:46231).",
  ], ["▼ MCP", "• browser-personal"]);
  assert.deepEqual(scan(text), [{row: 0, col: 88, url: "http://plannotator.localhost:46231"}]);
  assert.deepEqual(visibleLinks(text, 150, 0, 40), []);
  assert.deepEqual(scan(text.split("\n").slice(0, -1).join("\n")), []);
});

test("split schemes make one target on the original h, even away from the edge", () => {
  for (const [start, end] of [["http", "://host.test"], ["https:", "//host.test"], ["https:/", "/host.test"]]) {
    assert.deepEqual(scan(screen(62, [`     界 ${start}`, `     ${end}`])), [
      {row: 0, col: 8, url: `${start}${end}`},
    ]);
  }
});

test("ambiguous wrap has two distinct targets; a third row extends the second", () => {
  const text = screen(33, [
    "  ┃  Read https://example.com/ab",
    "  ┃  cd?token=1234567890123456789",
    "  ┃  &more=yes).",
  ]);
  assert.deepEqual(scan(text), [
    {row: 0, col: 10, url: "https://example.com/ab"},
    {row: 1, col: 5, url: "https://example.com/abcd?token=1234567890123456789&more=yes"},
  ]);
});

test("the hint on a numbered item's parenthesized URL opens the full path", () => {
  const prefix = "  1. Sign in as a prescriber and open the order approval page (";
  const base = "https://create-order-before-payment.pms.assuredpharmacy.test/pms/";
  const text = screen(134, [prefix + base, "     approval/828/view). Click Approve and sign."]);
  const targets = openCodeLinks(text, 150, 0, 40, true);
  assert.deepEqual(targets.filter((t) => t.url), [
    {row: 0, col: prefix.length, url: base + "approval/828/view"},
  ]);
  assert.ok(!targets.some((t) => t.row === 1 && t.col === 5));
});

test("avoid joins across chat blocks, sidebar entries or independent links", () => {
  for (const text of [
    screen(40, ["     https://a.test", "     next paragraph"]),
    screen(40, ["     (http://", "  ┃  unrelated.test"]),
    screen(40, ["     (http://", ""], ["", "example.com"]),
    screen(40, ["     https://example.com/123456789", "     https://other.test"]),
    screen(29, ["  1. Open (https://a.test/p/", "  2. Next step"]),
    screen(29, ["  1. Open (https://a.test/p/", "     1. Nested step"]),
  ]) assert.deepEqual(scan(text), visibleLinks(text, 150, 0, 40));
});

test("patient table URLs open in full from their first hint, with or without the prompt", () => {
  const ids = [161, 158, 156, 163, 170];
  const row = (label, url, result) => `  │ ${label.padEnd(22)} │ ${url.padEnd(35)} │ ${result.padEnd(36)} │`;
  const divider = `  ├${"─".repeat(24)}┼${"─".repeat(37)}┼${"─".repeat(38)}┤`;
  const table = ids.flatMap((id) => [
    row("Scenario", `Patient ${id} (https://return-script.`, "Expected result"),
    row("", "pms.assuredpharmacy.test/pms/pmr/", ""),
    row("", `${id})`, ""),
    divider,
  ]);
  const expected = ids.map((id, i) => ({
    row: i * 4, col: table[i * 4].indexOf("https://"),
    url: `https://return-script.pms.assuredpharmacy.test/pms/pmr/${id}`,
  }));
  for (const footer of [[], ["  ╹" + "▀".repeat(105)]]) {
    const text = ["earlier output", ...table.map((line) => line.padEnd(110) + "sidebar"), ...footer].join("\n");
    for (const files of [false, true]) {
      const targets = openCodeLinks(text, 150, 1, 40, files);
      assert.deepEqual(targets.filter((t) => t.url), expected);
      assert.ok(!targets.some((t) => t.path && t.row % 4 !== 0 && /pms|161|158|156|163|170/.test(t.path)));
    }
  }
});

test("table URL continuations cannot cross a divider, column, blank row or independent URL", () => {
  const row = (left, right = "") => `  │ ${left.padEnd(26)} │ ${right.padEnd(26)} │`;
  for (const table of [
    [row("(https://example.test/"), "  ├────────────────────────────┼────────────────────────────┤", row("next)")],
    [row("(https://example.test/"), row("", "next)")],
    [row("(https://example.test/"), row(""), row("next)")],
    [row("(https://example.test/"), row("https://other.test)")],
  ]) {
    const text = table.join("\n");
    assert.deepEqual(scan(text), visibleLinks(text, 150, 0, 40));
  }
});
