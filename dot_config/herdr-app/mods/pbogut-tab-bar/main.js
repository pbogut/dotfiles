// Herdr's sheet tabs mirrored below the terminal, with project task status.
import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { roleOf } from "./roles.js";
import {
  keys,
  spaces,
  panes,
  terminals,
  checking,
  nextCommand,
  run,
  openOverlay,
  closeOverlay,
  props,
  theme,
  window,
  shared,
  layout,
  settings,
} from "herdr";

const GAP = 3;
const MORE_WIDTH = 40;
const MENU_ROW = 31;
const TAB_HEIGHT = 35;
const RADIUS = 9;
const MIN_PIN = 42;

function tabGroups(tabs) {
  const shortcuts = new Set();
  for (const { section, action } of keys()) {
    if (section !== "layout:pbogut" && section !== "global") continue;
    if (!action.startsWith("pbogut-tabs.")) continue;
    const role = roleOf(action.slice("pbogut-tabs.".length));
    if (role) shortcuts.add(role);
  }
  const pinned = [];
  const scrolling = [];
  for (const tab of tabs) {
    // The shortcut controller picks the first named tab for each role.
    if (tab.named && shortcuts.delete(roleOf(tab.name))) pinned.push(tab);
    else scrolling.push(tab);
  }
  return { pinned, scrolling };
}

// Use the higher-contrast ink when a full-screen program supplies its own background.
function inkOn(background) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(background.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

// The bottom bar joins the terminal along the tab's top edge.
function shoulder(side, color) {
  const left = side === "left";
  const edge = left ? "100%" : "0%";
  const path = PathBuilder.fill()
    .move_to(left ? "0%" : "100%", 0)
    .arc_to("100%", "100%", 0, false, left, edge, "100%")
    .line_to(edge, 0)
    .close()
    .build();
  return globalThis.window.paint_path(path, color).size(RADIUS).flex_none();
}

function openMenu(hidden, selected) {
  const { x, y } = globalThis.window.mouse_position();
  const viewport = globalThis.window.viewport_size();
  const zoom = settings().zoom;
  const width = Math.min(260, viewport.width / zoom - 16);
  const height = Math.min(300, hidden.length * MENU_ROW + 12, Math.max(43, y / zoom - 32));
  // Closing a native popup would steal focus from a Ctrl+G or copy-mode window.
  openOverlay({
    mod: "pbogut-tab-bar",
    kind: "window",
    width,
    height,
    at: {
      x: Math.max(8, Math.min(x - (width * zoom) / 2, viewport.width - width * zoom - 8)),
      y: Math.max(8, y - (height + 24) * zoom),
    },
    props: { hidden, selected },
  });
}

function fade(side, width, color) {
  const rect = PathBuilder.fill()
    .move_to("0%", "0%")
    .line_to("100%", "0%")
    .line_to("100%", "100%")
    .line_to("0%", "100%")
    .close()
    .build();
  const gradient = Background.linear_gradient(side === "left" ? 270 : 90, `${color}00`, color);
  return globalThis.window
    .paint_path(rect, gradient)
    .absolute()
    .top(0)
    .h_full()
    .w(Math.min(28, width))
    .when(side === "left", (el) => el.left(MORE_WIDTH + GAP))
    .when(side === "right", (el) => el.right(MORE_WIDTH + GAP));
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) =>
  (s ?? "")
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "")
    .replace(/^\[ [!.] \] /, "")
    .trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : (prog ?? "Terminal");
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling =
    live &&
    live !== lead.terminal &&
    live !== prog &&
    !path &&
    !live.includes("@") &&
    live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.scroll = ScrollHandle.new();
    if (props()?.hidden) {
      this.menu = new Set(props().hidden);
      this.focus = cx.focus_handle();
      this.focus.focus();
      // Only watch for shortcuts opening another overlay while the menu is up.
      this.watchFocus = cx.timer.every(75, () => {
        if (!this.focus.is_focused() || !window().active) closeOverlay(props().overlay);
      });
      return;
    }
    this.pressed = null;
    this.pinScroll = ScrollHandle.new();
    this.ids = [];
    this.tabsWidth = Infinity;
    this.stripWidth = Infinity;
    this.widths = new Map();
    this.hidden = { left: [], right: [] };
    try {
      this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    } catch {
      this.panels = {};
    }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels))
      this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    if (!checking())
      cx.spawn(async (cx) => {
        for (;;) {
          if ((await nextCommand()) !== "reveal") continue;
          // Picking the current tab after scrolling it away doesn't change its ID.
          this.selected = null;
          cx.notify();
        }
      });
  }

  close() {
    this.watchFocus?.cancel();
    this.measuring?.cancel();
  }

  // scroll_to_item takes effect on the next frame. Resizing can trigger another
  // reveal, so measure after the last size change, not the first.
  measure(cx) {
    this.measuring?.cancel();
    if (!this.ids.length) return;
    this.measuring = cx.timer.after(50, (cx) => {
      this.measuring = null;
      const next = this.overflow();
      if (JSON.stringify(next) !== JSON.stringify(this.hidden)) {
        this.hidden = next;
        cx.notify();
      }
    });
  }

  overflow() {
    const zoom = settings().zoom;
    const content = this.scroll.content_size().width;
    const next = { left: [], right: [] };
    // Remove both buttons as soon as the tabs fit without them.
    if (this.ids.length < 2 || !this.stripWidth || content <= this.stripWidth / zoom + 1)
      return next;
    if (this.widths.size < this.ids.length) return this.hidden;

    const start = this.scroll.offset().x;
    const end = start + this.scroll.viewport_size().width;
    // GPUI rounds gaps at fractional zoom. A fraction per tab adds up across a long row.
    const widths = this.ids.map((id) => this.widths.get(id) / zoom);
    const gap = (content - widths.reduce((a, b) => a + b, 0)) / (widths.length - 1);
    let x = 0;
    for (const [i, width] of widths.entries()) {
      // Fade only the clipped portion, never the active tab beside it.
      if (x < start - 1) {
        next.left.push(this.ids[i]);
        if (x + width > start) next.fadeLeft = x + width - start;
      }
      if (x + width > end + 1) {
        next.right.push(this.ids[i]);
        if (x < end) next.fadeRight = end - x;
      }
      x += width + gap;
    }
    return next;
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe,
      now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0)
      Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : (body?.active ?? null);
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id;
      this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null,
          want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) {
            run("layout.select", { stack: "panel-body", child: want });
            run("layout.show", { id: "panel" });
          } else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  renderMenu(t, tabs, contents) {
    const close = () => closeOverlay(props().overlay);
    this.selected ??= tabs[0]?.id;
    const at = tabs.findIndex((tab) => tab.id === this.selected);
    if (at < 0) {
      close();
      return div();
    }
    const pick = (id) => {
      close();
      if (id === props().selected) run("pbogut-tab-bar.reveal");
      else run("tab.select", { id });
    };
    return v_flex()
      .id("hidden-tabs")
      .track_focus(this.focus)
      .size_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .overflow_y_scrollbar()
      .mode("hover")
      .track_scroll(this.scroll)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down_out(close)
      .on_key_down(({ keystroke }, cx) => {
        if (keystroke === "escape") close();
        else if (keystroke === "enter") pick(this.selected);
        else {
          const down = keystroke === "down" || keystroke === "ctrl-j";
          if (!down && keystroke !== "up" && keystroke !== "ctrl-k") return;
          const index = tabs.findIndex((tab) => tab.id === this.selected);
          const next = (index + (down ? 1 : -1) + tabs.length) % tabs.length;
          this.selected = tabs[next].id;
          this.scroll.scroll_to_item(next);
          cx.notify();
        }
        cx.stop_propagation();
      })
      .children(
        tabs.map((tab, i) => {
          const row = h_flex()
            .id(`hidden-tab-${tab.id}`)
            .h(MENU_ROW)
            .px(8)
            .gap(7)
            .rounded(7)
            .items_center()
            .flex_none()
            .text_color(t.foreground)
            .when(i === at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .cursor_pointer()
            .on_click(() => pick(tab.id));
          return contents(row, tab);
        }),
      );
  }

  render(cx) {
    const t = theme();
    const space = spaces().find((p) => p.active);
    const shown = space?.tabs ?? [];
    const selected = shown.find((tab) => tab.active)?.id;
    const { pinned, scrolling } = tabGroups(shown);
    const active = scrolling.findIndex((tab) => tab.active);
    const activePin = pinned.findIndex((tab) => tab.active);
    const leads = new Map();
    const tasks = new Map();
    const labels = new Map(
      terminals()
        .filter((t) => t.labels?.["pbogut.task"])
        .map((t) => [t.address, t.labels]),
    );
    const allPanes = panes();
    for (const p of allPanes) {
      if (!leads.has(p.tab) || (p.program?.agent && !leads.get(p.tab).program?.agent))
        leads.set(p.tab, p);
      if (labels.has(p.terminal)) tasks.set(p.tab, labels.get(p.terminal));
    }
    const contents = (row, c, ink = t.muted, pinWidth = Infinity) => {
      const lead = leads.get(c.id);
      const program = lead?.program;
      const task = tasks.get(c.id),
        state = task?.["pbogut.task.state"];
      const spinning = task
        ? state === "running" && task["pbogut.task.progress"] === "true"
        : c.status === "working";
      const finished = state === "success" || state === "failed";
      // Keep the slot number and task status ahead of the optional icons.
      // Compact pins use 12px icons and a 4px gap.
      let room = pinWidth - (spinning || finished ? 16 : 0);
      const dot = (c.status === "blocked" || c.status === "done") && room >= 28;
      if (dot) room -= 10;
      const zoomed = c.zoomed && room >= 44;
      if (zoomed) room -= 16;
      const icon = room >= 60 && program?.icon;
      let name = room < 60 ? roleOf(c.name) : label(c, lead);
      if (room < 40) name = name.replace(/^shell/, "sh");
      if (room < 28) name = name.replace(/^oc-/, "o").replace(/^sh-/, "s");
      return row
        .when(Boolean(icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(c.active || this.menu ? 1 : 0.6)
              .child(program.tint ? svg(icon).size(14).text_color(ink) : image(icon).size(14)),
          ),
        )
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(zoomed, (el) =>
          el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)),
        )
        .when(spinning, (el) =>
          el.child(
            svg("mods/workspace-chrome/spinner.svg")
              .size(12)
              .flex_none()
              .text_color(t.working)
              .spin(900),
          ),
        )
        .when(finished, (el) =>
          el.child(
            div()
              .text_color(state === "success" ? t.ansi2 : t.ansi1)
              .child(state === "success" ? "✓" : "✗"),
          ),
        )
        .when(dot, (el) => el.child(div().size(6).flex_none().rounded(3).bg(t[c.status])));
    };
    if (this.menu) {
      const tabs =
        selected === props().selected ? scrolling.filter((tab) => this.menu.has(tab.id)) : [];
      return this.renderMenu(t, tabs, contents);
    }
    if (activePin >= 0 && (selected !== this.selected || activePin !== this.activePin))
      this.pinScroll.scroll_to_item(activePin);
    this.activePin = activePin;
    // Only the second group contributes to the overflow menus and scroll indices.
    const ids = scrolling.map((tab) => tab.id);
    if (
      selected !== this.selected ||
      ids.length !== this.ids.length ||
      ids.some((id, i) => id !== this.ids[i])
    ) {
      this.selected = selected;
      this.ids = ids;
      const live = new Set(ids);
      for (const id of this.widths.keys()) if (!live.has(id)) this.widths.delete(id);
      this.hidden = {
        left: this.hidden.left.filter((id) => live.has(id)),
        right: this.hidden.right.filter((id) => live.has(id)),
      };
      if (active >= 0) this.scroll.scroll_to_item(active);
      this.measure(cx);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, action) =>
      div()
        .id(id)
        .size(28)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click(action)
        .child(icon);
    const more = (side, hidden) => {
      const count = hidden.length;
      return button(`more-${side}`, side === "left" ? `‹ ${count}` : `${count} ›`, () => {
        const current = this.overflow()[side];
        if (current.length) openMenu(current, selected);
      })
        .w(MORE_WIDTH)
        .h(22)
        .rounded(11)
        .bg(t.raised)
        .text_size(11.5)
        .font_medium()
        .accessibility_label(`${count} more tabs on the ${side}`)
        .cursor_pointer();
    };
    // Leave room for an ordinary tab and its counts even when a shortcut is active.
    const zoom = settings().zoom;
    const split = pinned.length > 0 && scrolling.length > 0;
    const counts = Math.min(2, Math.max(0, scrolling.length - 1));
    const reserve = scrolling.length ? 110 + counts * (MORE_WIDTH + GAP) : 0;
    const available = Math.max(0, this.tabsWidth / zoom - (split ? 1 + 2 * GAP : 0));
    // At the minimum readable width, the pins can scroll independently.
    const pinBudget = Math.max(Math.min(70, available / 3), available - reserve);
    const maxPin = Math.max(
      MIN_PIN,
      Math.floor((pinBudget + GAP) / Math.max(1, pinned.length)) - GAP,
    );
    const sides = active < 0 ? 0 : Number(active > 0) + Number(active < scrolling.length - 1);
    const maxTab = Math.max(0, this.stripWidth / zoom - sides * (MORE_WIDTH + GAP));
    const visible = allPanes.filter((p) => p.tab === selected);
    const pane = visible.length === 1 ? visible[0] : visible.find((p) => p.zoomed);
    const background = pane?.program_background ?? t.background;
    const foreground = pane?.program_background ? inkOn(background) : t.foreground;
    const item = (c, i, group) => {
      const pin = group === pinned;
      const ink = c.active ? foreground : t.muted;
      const limit = pin ? maxPin : maxTab;
      const narrow = c.active ? limit < 145 : pin && limit < 94;
      const curved = c.active && limit >= 110;
      const width = limit - (curved ? RADIUS * 2 : 0);
      const constrained = pin || c.active || scrolling.length === 1;
      const padding = narrow ? (limit < 54 || c.active ? 4 : 7) : 13;
      const gap = narrow ? 4 : 7;
      const row = h_flex()
        .id(`tab-${c.id}`)
        .h(TAB_HEIGHT)
        .px(padding)
        .gap(gap)
        .rounded_b(RADIUS)
        .items_center()
        .flex_none()
        .text_size(12.5)
        .text_color(ink)
        .when(c.active, (el) => el.bg(background).font_medium())
        .when(constrained, (el) => el.tooltip(label(c, leads.get(c.id))))
        .when(constrained && Number.isFinite(width), (el) => el.max_w(width))
        .when(!c.active, (el) => el.hover((s) => s.bg(t.hover)))
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = c.id;
          if (e.click_count === 2) run("tab.rename", { id: c.id });
        })
        .on_mouse_up("left", () => {
          const from = this.pressed;
          this.pressed = null;
          if (from && from !== c.id && group.some((tab) => tab.id === from))
            run("tab.move", { id: from, index: shown.indexOf(c) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({
            mod: "menu",
            kind: "popup",
            width: 200,
            props: { tab: "tab", target: { id: c.id, space: space.id } },
          });
        });
      const close = c.active && limit >= (pin ? 56 : 65);
      const pinWidth = pin ? width - 2 * padding - (close ? 12 + gap : 0) : Infinity;
      const tab = contents(row, c, ink, pinWidth).when(close, (el) =>
        el.child(
          div()
            .id(`close-${c.id}`)
            .flex_none()
            .accessibility_label("Close tab")
            .tooltip("Close tab")
            .text_color(pane?.program_background ? ink : t.dim)
            .hover((s) => s.text_color(ink))
            .on_mouse_down("left", stop)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              run("tab.close", { id: c.id });
            })
            .child(svg("mods/pane/close.svg").size(12)),
        ),
      );
      // Include both curves in the scroll target and overflow measurements.
      return h_flex()
        .id(`${pin ? "pin" : "tab"}-slot-${c.id}`)
        .items_start()
        .flex_none()
        .on_size_change(({ width }, cx) => {
          if (pin) {
            if (i <= activePin) {
              this.pinScroll.scroll_to_item(activePin);
              cx.notify();
            }
            return;
          }
          this.widths.set(c.id, width);
          if (i <= active) {
            this.scroll.scroll_to_item(active);
            cx.notify();
          }
          this.measure(cx);
        })
        .when(curved, (el) => el.child(shoulder("left", background)))
        .child(tab)
        .when(curved, (el) => el.child(shoulder("right", background)));
    };
    const root = layout(),
      sidebar = find(root, "sidebar"),
      w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding =
      w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
        ? Math.max(
            10,
            (root.traffic_lights[0] + 64) / settings().zoom -
              (sidebar?.hidden ? 0 : (sidebar?.size?.px ?? 0)),
          )
        : 10;
    const panel = find(root, "panel"),
      body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const room = (this.rowWidth ?? Infinity) / zoom - lightsPadding - 10;
    const tabRoom = room - 28 - GAP - pinned.length * (MIN_PIN + GAP);
    const compact = tabRoom < 490;
    const icons = Number(enabled.includes("files")) + Number(enabled.includes("changes"));
    const showPanels = tabRoom >= reserve + icons * (32 + GAP);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex()
        .id(`panel-${id}`)
        .accessibility_label(label)
        .when(compact, (el) => el.tooltip(label))
        .h(28)
        .px(9)
        .gap(6)
        .flex_none()
        .items_center()
        .rounded(7)
        .text_size(12.5)
        .when(on, (el) => el.bg(t.selected))
        .text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else {
            run("layout.select", { stack: "panel-body", child: id });
            run("layout.show", { id: "panel" });
          }
        })
        .child(svg(icon).size(14))
        .when(!compact, (el) => el.child(label));
    };
    const groups = h_flex()
      .id("tab-groups")
      .flex_1()
      .min_w(0)
      .h_full()
      .items_center()
      .gap(GAP)
      .on_size_change(({ width }, cx) => {
        this.tabsWidth = width;
        cx.notify();
      })
      .when(pinned.length > 0, (el) =>
        el.child(
          h_flex()
            .id("pinned-tabs")
            .flex_none()
            .h_full()
            .items_center()
            .gap(GAP)
            .when(Number.isFinite(pinBudget), (row) => row.max_w(pinBudget))
            .overflow_x_scroll()
            .track_scroll(this.pinScroll)
            .on_size_change((_size, cx) => {
              if (activePin >= 0) {
                this.pinScroll.scroll_to_item(activePin);
                cx.notify();
              }
            })
            .children(pinned.map(item)),
        ),
      )
      .when(split, (el) => el.child(div().flex_none().w(1).h(18).bg(t.border)));
    if (scrolling.length) {
      groups.child(
        h_flex()
          .id("tab-strip")
          .relative()
          .flex_1()
          .min_w(0)
          .h_full()
          .items_center()
          .gap(GAP)
          .on_size_change(({ width }, cx) => {
            this.stripWidth = width;
            if (active >= 0) this.scroll.scroll_to_item(active);
            this.measure(cx);
            cx.notify();
          })
          .when(this.hidden.left.length > 0, (el) => el.child(more("left", this.hidden.left)))
          .child(
            h_flex()
              .id("tab-scroll")
              .flex_1()
              .min_w(0)
              .h_full()
              .items_center()
              .gap(GAP)
              .overflow_x_scroll()
              .track_scroll(this.scroll)
              .on_size_change(({ width }, cx) => {
                // Reveal a visible selection if a count takes its space. Don't
                // pull it back when the user scrolled it out of view.
                const shrank = width < this.viewportWidth;
                this.viewportWidth = width;
                const { left, right } = this.hidden;
                const offscreen = left.includes(selected) || right.includes(selected);
                if (shrank && active >= 0 && !offscreen) {
                  this.scroll.scroll_to_item(active);
                  cx.notify();
                }
                this.measure(cx);
              })
              .children(scrolling.map(item)),
          )
          .when(this.hidden.right.length > 0, (el) => el.child(more("right", this.hidden.right)))
          .when(Boolean(this.hidden.fadeLeft), (el) =>
            el.child(fade("left", this.hidden.fadeLeft, t.chrome)),
          )
          .when(Boolean(this.hidden.fadeRight), (el) =>
            el.child(fade("right", this.hidden.fadeRight, t.chrome)),
          ),
      );
    }
    return h_flex()
      .id("tab-row")
      .size_full()
      .min_w(0)
      .px(10)
      .pl(lightsPadding)
      .pb(7)
      .gap(GAP)
      .items_center()
      .bg(t.chrome)
      .on_size_change(({ width }, cx) => {
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e) => {
        if (e.pressed_button !== "left") this.pressed = null;
      })
      .on_mouse_up("left", () => {
        this.pressed = null;
      })
      .on_scroll_wheel((e, cx) => {
        this.wheel(e);
        this.measure(cx);
      })
      .child(groups)
      .child(
        button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), () =>
          openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }),
        )
          .accessibility_label("New tab")
          .tooltip("New tab"),
      )
      .when(showPanels && enabled.includes("files"), (el) =>
        el.child(panelButton("files", "Files", "mods/files/file.svg")),
      )
      .when(showPanels && enabled.includes("changes"), (el) =>
        el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")),
      );
  }
}
