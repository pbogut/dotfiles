import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, notify, panes, run, setShared, spaces, theme } from "herdr";
import SnoozeCalendar from "./snooze-calendar.js";
import { assignHints } from "./hints.js";
import { openSnoozePicker } from "./open-snooze.js";
import {
  SNOOZES, RETURNED, confirmSnooze, isSnoozed, setSnooze, snoozeKey, snoozes, suspended, wake,
} from "./snooze-state.js";
export { openSnoozePicker, RETURNED, isSnoozed, snoozes };

export function refreshSnoozes(entries, now, viewedKey) {
  let nextWake = Infinity;
  let changed = false;
  for (const [key, until] of Object.entries(entries)) {
    if (Number.isFinite(until)) {
      if (until > now) {
        nextWake = Math.min(nextWake, until);
        continue;
      }
      entries[key] = RETURNED;
      changed = true;
    }
    if (entries[key] === RETURNED && key === viewedKey) {
      delete entries[key];
      changed = true;
    }
  }
  if (changed) setShared(SNOOZES, entries);
  return nextWake;
}

export const returnBell = (t, size) =>
  div()
    .flex_none()
    .tooltip("Back from snooze")
    .accessibility_label("Back from snooze")
    .child(svg("mods/pbogut-spaces/bell.svg").size(size).text_color(t.done));

export const snoozeClock = (t, size) =>
  svg("mods/pbogut-spaces/clock.svg").size(size).flex_none().text_color(t.muted);

export const sleepIcon = (t, size) =>
  div().flex_none().tooltip("Suspended").accessibility_label("Suspended")
    .child(svg("mods/pbogut-spaces/moon.svg").size(size).text_color(t.accent));

export function snoozeTooltip(until) {
  if (until === null) return "Snoozed until you unsnooze it";
  return Number.isFinite(until) ? `Snoozed until ${localTime(until)}` : null;
}

const pad = (value) => String(value).padStart(2, "0");
export function localTime(timestamp) {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function tabList(tabs, t) {
  return v_flex()
    .id("snooze-tabs").h(Math.min(168, tabs.length * 24)).flex_none().overflow_y_scrollbar()
    .children(tabs.map(({ name, role, active }, index) =>
      h_flex().h(24).px(6).rounded(4).items_center().gap(12)
        .when(active, (el) => el.bg(t.selected).tooltip("Focused on wake"))
        .child(div().flex_1().truncate()
          .when(active, (el) => el.font_semibold().text_color(t.accent))
          .child(name || `Tab ${index + 1}`))
        .child(div().text_size(12).text_color(t.muted).child(
          role?.startsWith("oc-") ? "Resume conversation" :
          !role || role.startsWith("shell") ? "Fresh shell" : "Restart program",
        )),
    ));
}

export class ConfirmSnooze {
  constructor(props, cx) {
    this.request = props.confirmSnooze;
    this.overlay = props.overlay;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(action) {
    if (this.closed) return;
    this.closed = true;
    closeOverlay(this.overlay);
    const { id, key, until, tabs } = this.request;
    if (action === "escape" || !spaces().some((s) => s.id === id)) return;
    if (Number.isFinite(until) && until <= Date.now())
      return notify({ title: "The snooze time has passed. Choose a new time.", level: "info" });
    if (action === "k") setSnooze(key, until);
    else run(`pbogut-tabs.suspend@${encodeURIComponent(JSON.stringify({ id, key, until, tabs }))}`);
  }

  render() {
    const t = theme();
    const { tabs, until, name, key } = this.request;
    const suspendOnly = until === undefined;
    const deadline = suspendOnly ? snoozes()[key] : until;
    const choices = [
      ["c", suspendOnly ? "Suspend" : "Suspend and snooze"],
      ...(suspendOnly ? [] : [["k", "Just snooze (keep tabs running)"]]),
      ["escape", "Cancel"],
    ];
    return v_flex()
      .id("confirm-snooze").track_focus(this.handle).w_full().p(16).gap(6)
      .bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((event, cx) => {
        cx.stop_propagation();
        const key = event.keystroke ?? event.key;
        if (!event.is_held && choices.some(([action]) => action === key)) this.choose(key);
      })
      .child(div().font_semibold().truncate().child(`${suspendOnly ? "Suspend" : "Snooze"} ${name}?`))
      .child(div().text_color(t.muted).child(
        deadline === null || deadline > Date.now() ? snoozeTooltip(deadline)
          : "Stays in this folder. Choose Wake up to reopen tabs.",
      ))
      .child(tabList(tabs, t))
      .child(div().text_color(t.blocked).child("Suspending stops jobs and discards unsaved edits and splits."))
      .child(div().text_color(t.muted).child("The optional suspend script runs after terminals stop."))
      .children(choices.map(([key, title]) =>
        h_flex().id(`snooze-${key}`).h(28).px(8).gap(8).rounded(5).items_center()
          .cursor_pointer().hover((el) => el.bg(t.hover)).on_click(() => this.choose(key))
          .child(div().w(30).text_color(t.accent).child(key === "escape" ? "Esc" : key.toUpperCase()))
          .child(title),
      ));
  }
}

export class Suspended {
  constructor(id, cx) {
    this.id = id;
    this.handle = cx.focus_handle();
  }

  wakeButton(space, saved, t) {
    const active = () => panes().some(p => p.focused && p.tab === saved.tab && p.mod === "pbogut-spaces");
    const restore = () => wake(space.id);
    return h_flex().id("snooze-wake").items_center().justify_between()
      .rounded(6).px(12).py(8).bg(t.selected).cursor_pointer()
      .hover((el) => el.bg(t.hover)).on_click(restore)
      .track_focus(this.handle)
      // Herdr retains the pane between visits. Focus after the button is laid out each time.
      .on_size_change(() => {
        if (active()) this.handle.focus();
      })
      .on_key_down((event, cx) => {
        if (event.keystroke !== "w" || event.is_held || !active()) return;
        cx.stop_propagation();
        restore();
      })
      .child("Wake up")
      .child(div().px(4).rounded(3).border_1().border_color(t.border)
        .text_size(11).text_color(t.accent).child("w"));
  }

  render() {
    // Mod props keep the creator's ID. Resolve the visible placeholder in
    // this window, where the machine prefix may be different or absent.
    const t = theme(), plans = suspended(), live = spaces();
    const space = live.find(s => s.active && s.tabs.some(tab => tab.active && plans[s.id]?.tab === tab.id))
      ?? live.find(s => s.id === this.id);
    const saved = plans[space?.id];
    const until = saved && snoozeTooltip(snoozes()[saved.key]);
    return v_flex().size_full().items_center().justify_center().text_color(t.foreground)
      .child(v_flex().w(360).gap(12).text_size(14)
        .child(div().text_size(20).font_semibold().truncate().child(space?.name || "Suspended"))
        .when(saved, (el) => el
          .child(div().text_color(t.muted).child(until || "Suspended"))
          .child(tabList(saved.tabs, t))
          .child(this.wakeButton(space, saved, t))));
  }
}

export class SnoozePicker {
  constructor(props, cx) {
    this.spaceId = props.snooze.id;
    this.overlay = props.overlay;
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    this.morning = tomorrow.setHours(9, 0, 0, 0);
    if (props.custom) {
      this.custom = new SnoozeCalendar(localTime(this.morning).slice(0, 10), 9, 0);
      // Tab otherwise moves native focus out of the dialog.
      cx.bind_keys([
        { keystroke: "tab", action: "snooze-next-field", context: "SnoozeCalendar" },
        { keystroke: "shift-tab", action: "snooze-prev-field", context: "SnoozeCalendar" },
      ]);
    }
    this.options = [
      "Until I unsnooze it",
      "In 1 hour",
      `Tomorrow morning · ${localTime(this.morning)}`,
      "Pick a date and time",
    ];
    this.hints = assignHints(this.options);
  }

  save(until, cx) {
    if (until !== null && !(until > Date.now())) {
      this.error = "Choose a valid future date and time.";
      cx.notify();
      return;
    }
    const space = spaces().find((s) => s.id === this.spaceId);
    closeOverlay(this.overlay);
    if (!space) return;
    if (suspended()[space.id]) setSnooze(snoozeKey(space), until);
    else confirmSnooze(space, until);
  }

  choose(index, cx) {
    if (index === 3) {
      closeOverlay(this.overlay);
      openSnoozePicker(this.spaceId, true);
      return;
    }
    this.save([null, Date.now() + 60 * 60 * 1000, this.morning][index], cx);
  }

  render() {
    const t = theme();
    const panel = v_flex()
      .id("snooze-picker")
      .track_focus(this.handle)
      .w_full()
      .p(12)
      .gap(4)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(13)
      .when(this.custom, (el) =>
        el.key_context("SnoozeCalendar")
          .on_action("snooze-next-field", (_event, cx) => this.cycleField(1, cx))
          .on_action("snooze-prev-field", (_event, cx) => this.cycleField(-1, cx)),
      )
      .on_key_down((event, cx) => {
        if (event.key === "escape") closeOverlay(this.overlay);
        else if (this.custom) {
          if (event.key === "enter") this.save(this.custom.timestamp(), cx);
          else if (this.custom.navigate(event.keystroke ?? event.key)) this.error = null;
          else return;
        } else if (event.key === "enter") this.choose(this.at, cx);
        else if (event.key === "down" || event.keystroke === "ctrl-j")
          this.at = (this.at + 1) % this.options.length;
        else if (event.key === "up" || event.keystroke === "ctrl-k")
          this.at = (this.at + this.options.length - 1) % this.options.length;
        else {
          const index = this.options.findIndex((label) => this.hints[label] === event.keystroke);
          if (index < 0 || event.is_held) return;
          this.choose(index, cx);
        }
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().px(8).py(4).font_semibold().child("Snooze until"));
    if (this.custom) {
      return panel
        .child(this.custom.render(t, (cx) => {
          this.error = null;
          cx.notify();
        }))
        .child(
          div().text_size(11).text_color(t.muted)
            .child("Tab: date / hour / minute · Arrows: adjust · Enter: snooze"),
        )
        .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
        .child(
          div()
            .id("snooze-save")
            .px(8)
            .py(6)
            .rounded(6)
            .cursor_pointer()
            .bg(t.selected)
            .on_click((_event, cx) => this.save(this.custom.timestamp(), cx))
            .child("Snooze"),
        );
    }
    return panel.children(
      this.options.map((label, index) =>
        h_flex()
          .id(`snooze-choice-${index}`)
          .items_center()
          .gap(8)
          .px(8)
          .py(6)
          .rounded(6)
          .cursor_pointer()
          .when(index === this.at, (el) => el.bg(t.selected))
          .hover((el) => el.bg(t.hover))
          .on_click((_event, cx) => this.choose(index, cx))
          .child(
            div().px(4).rounded(3).border_1().border_color(t.border).text_color(t.accent)
              .child(this.hints[label].toUpperCase()),
          )
          .child(label),
      ),
    );
  }

  cycleField(step, cx) {
    this.custom.cycleField(step);
    cx.stop_propagation();
    cx.notify();
  }
}
