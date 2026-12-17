import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, closeOverlay, exec, focused, notify, panes, props, run, settings, spaces, terminalRows, terminals, theme } from "herdr";
import { assignHints } from "./hints.js";
import { existingTargets, grid, visibleLinks } from "./links.js";
import { openCodeLinks } from "./opencode-wraps.js";
import { lazygitLinks } from "./lazygit-wraps.js";
import { rowLinks, visibleRows } from "./rows.js";

export default class LinkHints extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.prefix = "";
    this.labels = [];
    if (checking()) return;
    this.handle.focus();
    this.terminal = props().terminal;
    const terminal = terminals().find((t) => t.address === this.terminal);
    if (!terminal?.cols || !terminal.rows) return this.dismiss();
    const { rows, cols } = terminal;
    const pane = panes().find((p) => p.terminal === this.terminal);
    this.space = spaces().find((s) => s.tabs.some((tab) => tab.id === pane?.tab));
    this.location = { cwd: pane?.cwd, on: this.space?.machine };
    const scanLinks = { opencode: openCodeLinks, lazygit: lazygitLinks }[pane?.program?.key] ?? visibleLinks;
    const scroll = pane?.scroll;
    const top = scroll?.offset ?? 0;
    const { zoom, font_size } = settings();
    this.grid = grid(props().box, cols, rows, zoom, font_size);
    cx.spawn(async (cx) => {
      try {
        const visible = visibleRows(terminalRows, this.terminal, top, rows);
        if (this.closed) return;
        if (!visible) throw new Error("Terminal view is no longer available");
        const targets = rowLinks(visible, cols, scanLinks, Boolean(this.space));
        const links = await existingTargets(targets, exec, this.location);
        if (this.closed) return;
        if (!links.length) {
          notify({ title: "No visible URLs or files", level: "info", timeout: 1500 });
          return this.dismiss();
        }
        const hints = assignHints(links.map((_, i) => String(i)));
        this.labels = links.map((link, i) => ({ ...link, key: hints[i] }));
        cx.notify();
      } catch (error) {
        if (this.closed) return;
        notify({ title: "Could not show link hints", body: String(error.message ?? error), level: "error" });
        this.dismiss();
      }
    });
    const size = window.viewport_size();
    cx.timer.every(100, () => {
      if (this.closed) return;
      const cur = terminals().find((t) => t.address === this.terminal);
      const view = panes().find((p) => p.terminal === this.terminal)?.scroll;
      const now = window.viewport_size();
      if (!this.handle.is_focused() || !window.is_window_active() || focused()?.terminal !== this.terminal ||
          cur?.rows !== rows || cur?.cols !== cols || view?.offset !== scroll?.offset ||
          view?.total !== scroll?.total || settings().zoom !== zoom ||
          now.width !== size.width || now.height !== size.height) this.dismiss();
    });
  }

  dismiss() {
    if (!this.closed) closeOverlay(props().overlay);
    this.closed = true;
  }

  close() {
    this.closed = true;
    if (!checking()) run(`pbogut-keys.closed-${props().overlay}`);
  }

  openFile({ path, line }) {
    // The shortcut controller outlives this overlay, including during the MIME check.
    const source = { space: this.space.id, machine: this.space.machine, cwd: this.location.cwd };
    run(`pbogut-keys.file@${encodeURIComponent(JSON.stringify({ path, line, source }))}`);
  }

  render() {
    const t = theme(), g = this.grid;
    return div().id("terminal-link-hints").relative().size_full().track_focus(this.handle)
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.dismiss(); })
      .on_scroll_wheel((_e, cx) => { cx.stop_propagation(); this.dismiss(); })
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        const k = e.keystroke;
        if (k === "escape") return this.dismiss();
        if (e.is_held) return;
        if (k === "backspace") this.prefix = this.prefix.slice(0, -1);
        else if (k.length === 1 && this.labels.some((l) => l.key.startsWith(this.prefix + k))) {
          this.prefix += k;
          const hit = this.labels.find((l) => l.key === this.prefix);
          if (hit) {
            if (hit.path) this.openFile(hit);
            else cx.open_url(hit.url);
            this.dismiss();
            return;
          }
        }
        cx.notify();
      })
      .children(this.labels.filter((l) => l.key.startsWith(this.prefix)).map((l) =>
        h_flex().absolute().left(g.left + l.col * g.w).top(g.top + l.row * g.h + 1)
          .h(g.h - 2).px(3).items_center().justify_center().whitespace_nowrap()
          .rounded(3).border_1().border_color(t.accent).bg(t.surface)
          .font_family("JetBrainsMono Nerd Font Mono").text_size(Math.min(13, g.h * 0.62)).font_bold()
          .text_color(t.accent).child(l.key.toUpperCase())
      ));
  }
}
