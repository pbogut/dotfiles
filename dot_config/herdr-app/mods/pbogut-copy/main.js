import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  checking,
  closeOverlay,
  focused,
  nextCommand,
  notify,
  panes,
  props,
  run,
  terminalRows,
  terminals,
  theme,
} from "herdr";
import { wordTarget } from "./words.js";

const directions = {
  h: "left",
  j: "down",
  k: "up",
  l: "right",
  "ctrl-b": "page_up",
  "ctrl-f": "page_down",
  "ctrl-u": "half_page_up",
  "ctrl-d": "half_page_down",
  home: "home",
  "shift-g": "end",
  end: "end",
  0: "line_start",
  $: "line_end",
  "shift-4": "line_end",
};

const textMotions = {
  w: "w",
  e: "e",
  b: "b",
  "shift-w": "W",
  "shift-e": "E",
  "shift-b": "B",
  "^": "^",
  "shift-6": "^",
};

function verticalStep(direction, rows) {
  const half = Math.max(1, Math.floor(rows / 2));
  return {
    up: -1,
    down: 1,
    page_up: -rows,
    page_down: rows,
    half_page_up: -half,
    half_page_down: half,
  }[direction];
}

export default class CopyMode extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.terminal = focused()?.terminal;
    this.selecting = false;
    this.lineAnchor = null;
    this.keys = [];
    this.waiting = false;
    if (checking()) return;
    if (!this.terminal) return this.dismiss();
    this.handle.focus();
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) !== "selection-ready") continue;
        if (this.closed) return;
        this.waiting = false;
        this.drainKeys(cx);
      }
    });
    run("terminal.select", { terminal: this.terminal, at: "cursor" });
    this.waitForSelection();
  }

  dismiss() {
    this.closed = true;
    this.keys = [];
    closeOverlay(props().overlay);
  }

  close() {
    this.closed = true;
    this.keys = [];
    if (checking()) return;
    if (this.terminal) {
      run("terminal.clear_selection", { terminal: this.terminal });
      run("terminal.scroll", { terminal: this.terminal, to: "bottom" });
    }
    if (props()?.overlay) run(`pbogut-keys.closed-${props().overlay}`);
  }

  selection() {
    return terminals().find((terminal) => terminal.address === this.terminal)?.selection;
  }

  waitForSelection() {
    // This command returns after earlier native selection commands are applied.
    this.waiting = true;
    run("pbogut-copy.selection-ready");
  }

  drainKeys(cx) {
    while (!this.closed && !this.waiting && this.keys.length) {
      this.handleKey(this.keys.shift(), cx);
    }
  }

  moveCursor(direction) {
    const terminal = terminals().find((terminal) => terminal.address === this.terminal);
    if (!terminal?.selection) return;
    const scroll = panes().find((pane) => pane.terminal === this.terminal)?.scroll;
    const lastRow = (scroll?.total ?? terminal.rows) - 1;
    const lastCol = terminal.cols - 1;
    let { row, col } = terminal.selection.end;
    if (direction === "left" || direction === "right") {
      const cell = Math.max(
        0,
        Math.min(
          (lastRow + 1) * terminal.cols - 1,
          row * terminal.cols + col + (direction === "left" ? -1 : 1),
        ),
      );
      row = Math.floor(cell / terminal.cols);
      col = cell % terminal.cols;
    } else if (direction === "home" || direction === "end") {
      row = direction === "home" ? 0 : lastRow;
      col = direction === "home" ? 0 : lastCol;
    } else if (direction === "line_start" || direction === "line_end") {
      col = direction === "line_start" ? 0 : lastCol;
    } else {
      const step = verticalStep(direction, terminal.rows);
      row = Math.max(0, Math.min(lastRow, row + step));
    }
    this.selectCursor({ row, col });
  }

  selectCursor(to) {
    // Exact endpoints keep the anchor through reversals and follow the moving
    // end natively. Equal endpoints paint only the copy cursor's cell.
    const at = this.selecting ? this.selection().start : to;
    run("terminal.select", { terminal: this.terminal, at, to, mode: "cell" });
  }

  moveWord(key, cx) {
    const terminal = terminals().find((terminal) => terminal.address === this.terminal);
    if (!terminal?.selection) return;
    try {
      // The attached-view API is synchronous, so the grid cannot reflow between
      // reading chunks in one motion. The next queued motion gets a fresh read.
      const to = wordTarget(
        (from, count) => terminalRows(this.terminal, from, count),
        terminal.selection.end,
        textMotions[key],
      );
      this.selectCursor(to);
      this.waitForSelection();
    } catch (error) {
      this.keys = [];
      notify({
        title: "Could not move by word",
        body: String(error.message ?? error),
        level: "error",
      });
    }
    cx.notify();
  }

  moveLines(direction) {
    const terminal = terminals().find((terminal) => terminal.address === this.terminal);
    if (!terminal?.selection) return;
    const scroll = panes().find((pane) => pane.terminal === this.terminal)?.scroll;
    const lastRow = (scroll?.total ?? terminal.rows) - 1;
    let row;
    if (direction === "home" || direction === "end") {
      row = direction === "home" ? 0 : lastRow;
    } else {
      const step = verticalStep(direction, terminal.rows);
      // Horizontal motions cannot turn a whole-line selection into a partial one.
      if (!step) return;
      row = Math.max(0, Math.min(lastRow, terminal.selection.end.row + step));
    }
    run("terminal.select", {
      terminal: this.terminal,
      at: { row: this.lineAnchor, col: 0 },
      to: { row, col: 0 },
      mode: "line",
    });
    return true;
  }

  onKey(event, cx) {
    cx.stop_propagation();
    const key = event.keystroke.replace(/([A-Z])$/, (letter) => letter.toLowerCase());
    if (["escape", "ctrl-c"].includes(key)) return this.dismiss();
    this.keys.push(key);
    this.drainKeys(cx);
  }

  handleKey(key, cx) {
    if (key === "y") {
      run("terminal.copy");
      return this.dismiss();
    }
    if (key === "v" || key === "shift-v") {
      const at = this.selection()?.end;
      this.selecting = key === "shift-v" || !this.selecting;
      this.lineAnchor = key === "shift-v" ? (at?.row ?? null) : null;
      if (at) {
        // With `to`, native line mode selects physical rows including their
        // indentation, blank cells, and soft-wrapped continuation rows.
        run("terminal.select", {
          terminal: this.terminal,
          at,
          to: at,
          mode: this.lineAnchor === null ? "cell" : "line",
        });
        this.waitForSelection();
      }
      cx.notify();
      return;
    }
    const direction = key === "g" && this.lastKey === "g" ? "home" : directions[key];
    this.lastKey = key;
    if (textMotions[key]) {
      if (this.lineAnchor === null) this.moveWord(key, cx);
      return;
    }
    if (!direction) return;
    if (this.lineAnchor !== null) {
      if (this.moveLines(direction)) this.waitForSelection();
      cx.notify();
      return;
    }
    this.moveCursor(direction);
    this.waitForSelection();
    cx.notify();
  }

  render() {
    const t = theme();
    const keycap = (key) =>
      h_flex()
        .h(22)
        .min_w(22)
        .px(5)
        .justify_center()
        .border_1()
        .rounded(4)
        .border_color(t.border)
        .bg(t.surface)
        .text_color(t.accent)
        .text_size(12)
        .child(key);
    const hint = (keys, label) =>
      h_flex()
        .gap(6)
        .flex_shrink_0()
        .child(h_flex().gap(4).children(keys.map(keycap)))
        .child(div().child(label));
    const bar = h_flex()
      .id("copy-mode")
      .track_focus(this.handle)
      .h(36)
      .px(12)
      .gap(24)
      .overflow_hidden()
      .whitespace_nowrap()
      .bg(t.popover)
      .border_t_1()
      .border_color(t.border)
      .text_color(t.foreground)
      .text_size(13)
      .on_key_down((event, cx) => this.onKey(event, cx))
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_mouse_down_out(() => this.dismiss())
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(24)
          .overflow_hidden()
          .child(
            div()
              .flex_shrink_0()
              .font_semibold()
              .text_color(t.accent)
              .child(this.selecting ? "Copy · selecting" : "Copy mode"),
          )
          .child(hint(["hjkl"], "move"))
          .child(hint(["w/e/b", "W/E/B"], "words"))
          .child(hint(["v"], "select"))
          .child(hint(["V"], "lines"))
          .child(hint(["0", "^", "$"], "line"))
          .child(hint(["Ctrl+U/D"], "half page"))
          .child(hint(["gg", "G"], "history edges"))
          .child(hint(["Ctrl+B/F"], "page")),
      )
      .child(
        h_flex()
          .flex_shrink_0()
          .gap(24)
          .child(hint(["y"], "copy"))
          .child(hint(["Esc"], "cancel")),
      );
    return div()
      .id("copy-overlay")
      .relative()
      .size_full()
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .child(
        bar
          .absolute()
          .left(props()?.left ?? 0)
          .right(0)
          .bottom(props()?.bottom ?? 0),
      );
  }
}
