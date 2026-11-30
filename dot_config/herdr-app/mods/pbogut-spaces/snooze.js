import { div, svg } from "gpui-kit";
import { Input, InputState, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, setShared, shared, spaces, theme } from "herdr";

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

function parseLocalTime(text) {
  const match = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(text);
  if (!match) return NaN;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const timestamp = new Date(year, month - 1, day, hour, minute).getTime();
  // Reject normalized dates like February 30 and local times skipped by DST.
  return localTime(timestamp) === text ? timestamp : NaN;
}

export function openSnoozePicker(id, key) {
  openOverlay({
    mod: "pbogut-spaces",
    kind: "dialog",
    width: 400,
    height: 240,
    props: { snooze: { id, key } },
  });
}

export class SnoozePicker {
  constructor(props, cx) {
    this.target = props.snooze;
    this.overlay = props.overlay;
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    this.morning = tomorrow.setHours(9, 0, 0, 0);
    this.options = [
      "Until I unsnooze it",
      "In 1 hour",
      `Tomorrow morning · ${localTime(this.morning)}`,
      "Pick a date and time…",
    ];
  }

  save(until, cx) {
    if (until !== null && !(until > Date.now())) {
      this.error = "Enter a valid future date and time.";
      cx.notify();
      return;
    }
    if (spaces().some((s) => s.id === this.target.id)) setSnooze(this.target.key, until);
    closeOverlay(this.overlay);
  }

  choose(index, cx) {
    if (index === 3) {
      this.input = InputState.new({ value: localTime(this.morning) });
      this.input.on("submit", (_event, cx) => this.submit(cx));
      this.input.focus();
      cx.notify();
      return;
    }
    this.save([null, Date.now() + 60 * 60 * 1000, this.morning][index], cx);
  }

  submit(cx) {
    this.save(parseLocalTime(this.input.value().trim()), cx);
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
      .on_key_down((event, cx) => {
        if (event.key === "escape") closeOverlay(this.overlay);
        else if (this.input) return;
        else if (event.key === "enter") this.choose(this.at, cx);
        else if (event.key === "down" || event.keystroke === "ctrl-j")
          this.at = (this.at + 1) % this.options.length;
        else if (event.key === "up" || event.keystroke === "ctrl-k")
          this.at = (this.at + this.options.length - 1) % this.options.length;
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().px(8).py(4).font_semibold().child("Snooze until"));
    if (this.input) {
      return panel
        .child(div().px(8).text_color(t.muted).child("Local date and time · YYYY-MM-DD HH:mm"))
        .child(Input.new(this.input).h(36).px(8).rounded(6).border(1).border_color(t.accent))
        .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
        .child(
          div()
            .id("snooze-save")
            .px(8)
            .py(6)
            .rounded(6)
            .cursor_pointer()
            .bg(t.selected)
            .on_click((_event, cx) => this.submit(cx))
            .child("Snooze"),
        );
    }
    return panel.children(
      this.options.map((label, index) =>
        div()
          .id(`snooze-choice-${index}`)
          .px(8)
          .py(6)
          .rounded(6)
          .cursor_pointer()
          .when(index === this.at, (el) => el.bg(t.selected))
          .hover((el) => el.bg(t.hover))
          .on_click((_event, cx) => this.choose(index, cx))
          .child(label),
      ),
    );
  }
}
