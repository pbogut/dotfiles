import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, setShared, shared, spaces, theme } from "herdr";
import SnoozeCalendar from "./snooze-calendar.js";
import { assignHints } from "./hints.js";
import { openSnoozePicker } from "./open-snooze.js";
export { openSnoozePicker };

// null is an indefinite snooze, a timestamp is a scheduled wake, and a
// returned space keeps its bell until the user visits it.
const SNOOZES = "pbogut.spaces.snoozes";
export const RETURNED = "returned";
export const snoozes = () => shared(SNOOZES) ?? {};
export const isSnoozed = (value) => value === null || Number.isFinite(value);
export const setSnooze = (key, value) => setShared(SNOOZES, { ...snoozes(), [key]: value });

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

export function snoozeTooltip(until) {
  if (until === null) return "Snoozed until you unsnooze it";
  return Number.isFinite(until) ? `Wakes ${localTime(until)}` : null;
}

const pad = (value) => String(value).padStart(2, "0");
export function localTime(timestamp) {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export class SnoozePicker {
  constructor(props, cx, snoozeKey) {
    this.spaceId = props.snooze.id;
    this.snoozeKey = snoozeKey;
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
      "Pick a date and time…",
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
    if (space) setSnooze(this.snoozeKey(space), until);
    closeOverlay(this.overlay);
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
