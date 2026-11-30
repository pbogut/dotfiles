import { div } from "gpui-kit";
import { CalendarState, h_flex, v_flex } from "gpui-base";

const months = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const weekdays = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const fields = ["date", "hour", "minute"];
const pad = (n) => String(n).padStart(2, "0");

export default class SnoozeCalendar {
  constructor(day, hour, minute) {
    this.calendar = CalendarState.new();
    this.hour = hour;
    this.minute = minute;
    this.selectDay(day);
  }

  selectDay(day) {
    this.calendar.set_value(day);
    // A selection in a neighbouring month should also turn the page.
    const [year, month] = day.split("-").map(Number);
    const offset = (year - this.calendar.year()) * 12 + month - this.calendar.month();
    if (offset < 0) this.calendar.prev_month();
    if (offset > 0) this.calendar.next_month();
    this.field = "date";
  }

  moveDay(days) {
    const day = new Date(this.calendar.value());
    day.setUTCDate(day.getUTCDate() + days);
    this.selectDay(day.toISOString().slice(0, 10));
  }

  moveMonth(months) {
    const day = new Date(this.calendar.value());
    const month = day.getUTCMonth() + months;
    const last = new Date(Date.UTC(day.getUTCFullYear(), month + 1, 0));
    day.setUTCMonth(month, Math.min(day.getUTCDate(), last.getUTCDate()));
    this.selectDay(day.toISOString().slice(0, 10));
  }

  stepTime(field, delta) {
    const limit = field === "hour" ? 24 : 60;
    this[field] = (this[field] + delta + limit) % limit;
    this.field = field;
  }

  timestamp() {
    const [year, month, day] = this.calendar.value().split("-").map(Number);
    const d = new Date(year, month - 1, day, this.hour, this.minute);
    // During a spring clock change the requested local time might not exist.
    if (d.getDate() !== day || d.getHours() !== this.hour || d.getMinutes() !== this.minute)
      return NaN;
    return d.getTime();
  }

  cycleField(step) {
    this.field = fields[(fields.indexOf(this.field) + step + fields.length) % fields.length];
  }

  navigate(key) {
    if (this.field !== "date" && (key === "up" || key === "down")) {
      this.stepTime(this.field, key === "up" ? 1 : -1);
    } else if (this.field === "date") {
      const days = { left: -1, right: 1, up: -7, down: 7 };
      if (Object.hasOwn(days, key)) this.moveDay(days[key]);
      else if (key === "pageup" || key === "pagedown")
        this.moveMonth(key === "pageup" ? -1 : 1);
      else return false;
    } else return false;
    return true;
  }

  render(t, change) {
    const calendar = this.calendar;
    const weeks = calendar.month_days()[0];
    const selected = calendar.value();
    const button = (id, label, text, action) =>
      h_flex()
        .id(id).role("button").accessibility_label(label)
        .h(26).px(8).items_center().justify_center().rounded(4)
        .cursor_pointer().hover((el) => el.bg(t.hover))
        .on_click((_event, cx) => {
          action();
          change(cx);
        })
        .child(text);
    const time = (field, label) =>
      h_flex()
        .items_center().gap(3)
        .border_1().rounded(5).border_color(this.field === field ? t.accent : t.border)
        .child(button(`${field}-less`, `Decrease ${field}`, "−", () => this.stepTime(field, -1)))
        .child(div().text_color(t.foreground).child(`${pad(this[field])} ${label}`))
        .child(button(`${field}-more`, `Increase ${field}`, "+", () => this.stepTime(field, 1)));
    const dayCell = (day) =>
      button(`day-${day}`, day, String(Number(day.slice(8))), () => this.selectDay(day))
        .flex_1()
        .text_color(day.slice(0, 7) === selected.slice(0, 7) ? t.foreground : t.dim)
        .when(day === selected, (el) => el.bg(t.selected)
          .when(this.field === "date", (cell) => cell.border_1().border_color(t.accent)));
    return v_flex()
      .gap(3)
      .child(
        h_flex().items_center().justify_between()
          .child(button("month-prev", "Previous month", "‹", () => this.moveMonth(-1)))
          .child(div().font_semibold().child(`${months[calendar.month() - 1]} ${calendar.year()}`))
          .child(button("month-next", "Next month", "›", () => this.moveMonth(1))),
      )
      .child(
        h_flex().children(weeks[0].map((day) =>
          h_flex().flex_1().justify_center().text_color(t.muted)
            .child(weekdays[new Date(day).getUTCDay()]),
        )),
      )
      .children(weeks.map((week) => h_flex().children(week.map(dayCell))))
      .child(
        h_flex().mt(6).items_center().justify_between()
          .child(div().text_color(t.muted).child("Local time"))
          .child(time("hour", "h")).child(time("minute", "min")),
      );
  }
}
