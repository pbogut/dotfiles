// Space-only version of Herdr 0.1.16's Apache-2.0 context menu, with the
// repository folder reset added. Rendered by this mod when opened as a popup.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces,
  panes,
  exec,
  run,
  closeOverlay,
  openOverlay,
  theme,
  keys,
  shared,
  setShared,
} from "herdr";
import { ASSIGNMENTS } from "./folders.js";
import { openSnoozePicker } from "./snooze.js";
import { KEEP_AWAKE, confirmSnooze, isSnoozed, snoozes, suspended, unsnooze, wake } from "./snooze-state.js";

export class FolderFilter {
  constructor(props, cx) {
    this.names = props.folderFilter;
    this.hints = props.folderHints;
    this.prefix = "";
    this.overlay = props.overlay;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  toggle(name) {
    this.prefix = "";
    const hidden = new Set(shared("pbogut.folders.hidden") ?? []);
    if (hidden.has(name)) hidden.delete(name);
    else hidden.add(name);
    setShared("pbogut.folders.hidden", [...hidden]);
  }

  render() {
    const t = theme(),
      hidden = new Set(shared("pbogut.folders.hidden") ?? []);
    const names = this.names;
    return v_flex()
      .id("folder-filter")
      .w_full()
      .p(5)
      .bg(t.popover)
      .track_focus(this.handle)
      .on_key_down((event, cx) => {
        cx.stop_propagation();
        const key = event.keystroke;
        if (key === "escape") return closeOverlay(this.overlay);
        if (event.is_held) return;
        if (key === "backspace") this.prefix = this.prefix.slice(0, -1);
        else if (key?.length === 1) {
          const next = this.prefix + key;
          const match = names.find((name) => this.hints[name] === next);
          if (match !== undefined) this.toggle(match);
          else this.prefix = names.some((name) => this.hints[name].startsWith(next)) ? next : "";
        } else return;
        cx.notify();
      })
      .child(div().px(8).py(4).text_size(11).text_color(t.muted).child("Show folders"))
      .child(
        v_flex()
          .id("filter-options")
          .h(Math.min(302, names.length * 28))
          .flex_none()
          .overflow_y_scrollbar()
          .children(
            names.map((name) => {
              const on = !hidden.has(name);
              const hint = this.hints[name];
              return h_flex()
                .id(`filter-${name}`)
                .role("check_box")
                .checked(on)
                .accessibility_label(name)
                .h(28)
                .flex_none()
                .px(8)
                .gap(8)
                .items_center()
                .rounded(5)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click(() => this.toggle(name))
                .child(
                  h_flex()
                    .size(14)
                    .flex_none()
                    .items_center()
                    .justify_center()
                    .border_1()
                    .rounded(3)
                    .border_color(on ? t.accent : t.muted)
                    .when(on, (el) =>
                      el.child(
                        svg("mods/workspace-chrome/check.svg").size(12).text_color(t.accent),
                      ),
                    ),
                )
                .child(div().flex_1().truncate().text_size(13).text_color(t.foreground).child(name))
                .child(
                  div()
                    .px(4)
                    .rounded(3)
                    .border_1()
                    .text_size(11)
                    .text_color(hint.startsWith(this.prefix) ? t.accent : t.dim)
                    .border_color(t.border)
                    .child(hint.toUpperCase()),
                );
            }),
          ),
      );
  }
}

// Enter confirms ordinary removal. Require a deliberate choice for data loss.
export class ForceRemoval {
  constructor(props, cx) {
    this.request = props.forceRemoval;
    this.overlay = props.overlay;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(force) {
    if (this.closed) return;
    this.closed = true;
    closeOverlay(this.overlay);
    if (force) run(this.request.command, {});
  }

  render() {
    const t = theme();
    const { folder, branch, target, warnings, detail } = this.request;
    const button = (id, label, force) =>
      h_flex().id(id).h(32).px(12).rounded(6).items_center().cursor_pointer()
        .bg(t.raised).hover(el => el.bg(t.hover)).text_color(force ? t.blocked : t.foreground)
        .on_click(() => this.choose(force)).child(label);
    return v_flex()
      .id("force-removal").track_focus(this.handle).size_full().min_h(0)
      .p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .on_key_down((event, cx) => {
        cx.stop_propagation();
        if (event.is_held) return;
        if (event.key === "escape") this.choose(false);
        else if (event.keystroke === "f") this.choose(true);
      })
      .child(div().text_size(15).font_semibold().child("Force remove worktree and branch?"))
      .child(div().flex_1().min_h(0).overflow_y_scrollbar()
        .child(`${folder}\nDelete local branch ${branch}.\n` +
          (target ? `Merge target: ${target}\n` : "") + `\n${warnings.join("\n")}`))
      .child(div().text_color(t.muted).child(detail))
      .child(div().text_color(t.blocked).child("This discards local changes. You may lose unmerged commits."))
      .child(h_flex().justify_end().gap(8)
        .child(button("cancel", "Cancel · Esc", false))
        .child(button("force-remove", "Force remove · F", true)));
  }
}

export default class SpaceMenu {
  constructor(props, cx) {
    this.target = props.spaceMenu;
    this.overlay = props.overlay;
    this.at = 0;
    this.inGit = false;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const space = spaces().find((s) => s.id === this.target.id);
    const tabs = new Set((space?.tabs ?? []).map((tab) => tab.id));
    const folder = panes().find((pane) => tabs.has(pane.tab) && pane.cwd)?.cwd || space?.folder;
    // Native worktree actions follow the terminal. Child worktrees use the project folder.
    const folders = new Set([folder]);
    if (shared("pbogut.projects.spaces")?.[space?.id]) folders.add(space.folder);
    for (const cwd of folders) {
      if (!cwd) continue;
      cx.spawn(async (cx) => {
        try {
          const top = await exec("git", ["rev-parse", "--show-toplevel"], {
            cwd,
            on: space.machine,
          });
          if (cwd === space.folder) this.projectGit = top.code === 0;
          const common = await exec(
            "git",
            ["rev-parse", "--path-format=absolute", "--git-common-dir"],
            { cwd, on: space.machine },
          );
          if (top.code === 0 && common.code === 0) {
            const linked = common.stdout.trim() !== `${top.stdout.trim()}/.git`;
            if (cwd === space.folder) this.projectLinked = linked;
            if (cwd === folder) this.git = linked ? "linked" : "main";
          }
        } catch {}
        cx.notify();
      });
    }
  }

  items() {
    const { id, folderKey, snoozeKey } = this.target;
    const assigned = folderKey && (shared(ASSIGNMENTS) ?? {})[folderKey] !== undefined;
    const project = shared("pbogut.projects.spaces")?.[id] === true;
    if (this.inGit) return [
      ["Back", "back", {}, "back"],
      ["New worktree", "worktree", { space: id, action: "new" }, "git-branch"],
      ["Open worktree", "worktree", { space: id, action: "open" }, "git-branch"],
      ...(!project && this.git === "linked"
        ? [["Remove worktree", "worktree", { space: id, action: "remove" }, "git-branch"]]
        : []),
    ];
    const forks = Object.values(shared("pbogut.projects.forks") ?? {});
    const fork = forks.find(item => item.space === id);
    const asleep = !!suspended()[id];
    const snoozed = isSnoozed(snoozes()[snoozeKey]);
    return [
      ...(assigned ? [["Use matching rules", "folder.reset", {}, "folder"]] : []),
      ["Rename", "space.rename", { id }, "square-pen"],
      ...(project && fork
        ? [["Go to parent", `pbogut-tabs.go-to-parent@${id}`, {}, "git-branch"]]
        : []),
      ...(project && fork && !asleep ? [
        ["Compare with parent", `pbogut-tabs.child-compare@${id}`, {}, "git-branch"],
        ...(fork.archived ? [
          ["Reopen child worktree", `pbogut-tabs.child-reopen@${id}`, {}, "git-branch"],
        ] : fork.operation ? [
          [fork.operation.parentStash ? "Resume restoring parent changes" : "Resume child worktree operation",
            `pbogut-tabs.child-resume@${id}`, {}, "git-branch"],
          ...(!fork.operation.parentStash ? [
            ["Abort child worktree operation", `pbogut-tabs.child-abort@${id}`, {}, "x"],
          ] : []),
        ] : [
          ["Update from parent", `pbogut-tabs.child-update@${id}`, {}, "git-branch"],
          [`Roll up to parent · ${fork.parentBranch}`, `pbogut-tabs.child-roll-up@${id}`, {}, "git-branch"],
          ["Archive child worktree", `pbogut-tabs.child-archive@${id}`, {}, "git-branch"],
        ]),
      ] : []),
      ...(project && !fork?.archived && !fork?.operation && this.projectGit
        ? [["New child worktree", `pbogut-tabs.new-child-worktree@${id}`, {}, "git-branch"]]
        : []),
      ...(project && !asleep && !fork?.archived && !fork?.operation &&
          forks.some(item => item.parentSpace === id && !item.archived)
        ? [["Roll up all children", `pbogut-tabs.child-roll-up-all@${id}`, {}, "git-branch"]]
        : []),
      ...(project && this.projectLinked
        ? [["Remove worktree and branch", `pbogut-tabs.remove-worktree@${id}`, {}, "git-branch"]]
        : []),
      ...(this.git ? [["git", "git", {}, "git-branch"]] : []),
      ...(snoozed && project && asleep ? [["Change snooze", "snooze", {}, "clock"]] : []),
      snoozed ? ["Unsnooze now", "unsnooze", {}, "clock"] : ["Snooze", "snooze", {}, "clock"],
      ...(project ? [
        asleep ? ["Wake up", "wake", {}, "sun"] : ["Suspend", "suspend", {}, "moon"],
        ["Keep awake", "keep-awake", { checked: shared(KEEP_AWAKE)?.[snoozeKey] === true }, "sun"],
      ] : []),
      ["Close", "space.close", { id }, "x"],
    ];
  }

  choose(index, list = this.items()) {
    // A timer can expire between rendering the menu and handling the click.
    const item = list[index];
    if (!item) return;
    if (item[1] === "git" || item[1] === "back") {
      this.inGit = item[1] === "git";
      this.at = this.inGit ? 1 : this.items().findIndex(row => row[1] === "git");
      return;
    }
    closeOverlay(this.overlay);
    if (item[1] === "folder.reset") {
      const assignments = { ...(shared(ASSIGNMENTS) ?? {}) };
      delete assignments[this.target.folderKey];
      setShared(ASSIGNMENTS, assignments);
    } else if (item[1] === "keep-awake") {
      const { id, snoozeKey } = this.target;
      if (!spaces().some((s) => s.id === id) || shared("pbogut.projects.spaces")?.[id] !== true) return;
      const saved = { ...shared(KEEP_AWAKE) };
      if (item[2].checked) delete saved[snoozeKey];
      else saved[snoozeKey] = true;
      setShared(KEEP_AWAKE, saved);
    } else if (["snooze", "unsnooze", "suspend", "wake"].includes(item[1])) {
      const { id, snoozeKey } = this.target;
      const space = spaces().find((s) => s.id === id);
      if (!space) return;
      if (item[1] === "snooze") openSnoozePicker(id);
      else if (item[1] === "unsnooze") unsnooze(snoozeKey);
      else if (item[1] === "suspend") confirmSnooze(space);
      else wake(id);
    } else if (item[1] === "worktree") {
      openOverlay({
        mod: "worktree",
        kind: "dialog",
        ...(item[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }),
        props: item[2],
      });
    } else run(item[1], item[2]);
  }

  render(cx) {
    const t = theme(),
      list = this.items();
    return v_flex()
      .id("space-menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((event, cx) => {
        if (event.key === "down") this.at = (this.at + 1) % list.length;
        else if (event.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (event.key === "enter" || (event.key === "right" && list[this.at]?.[1] === "git"))
          this.choose(this.at, list);
        else if (this.inGit && event.key === "left") this.choose(0, list);
        else if (event.key === "escape") closeOverlay(this.overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((item, index) => {
          const shortcut = keys().find((key) => key.section === "global" && key.action === item[1]);
          const icons = ["clock", "sun", "moon"].includes(item[3]) ? "pbogut-spaces" : "workspace-chrome";
          return v_flex()
            .when(item[1] === "space.close", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(
              h_flex()
                .id(`space-menu-${index}`)
                .h(31)
                .px(8)
                .gap(9)
                .rounded(7)
                .items_center()
                .text_color(t.foreground)
                .when(index === this.at, (el) => el.bg(t.selected))
                .hover((el) => el.bg(t.hover))
                .on_click((_event, cx) => {
                  this.choose(index, list);
                  if (item[1] === "git" || item[1] === "back") cx.notify();
                })
                .child(
                  (item[3] === "back" ? div().child("‹") : svg(`mods/${icons}/${item[3]}.svg`))
                    .size(14)
                    .flex_none()
                    .text_color(t.muted),
                )
                .child(div().flex_1().min_w(0).truncate().tooltip(item[0]).child(item[0]))
                .when(item[1] === "keep-awake", (el) => el
                  .role("check_box").checked(item[2].checked).accessibility_label(item[0])
                  .when(item[2].checked, (row) => row.child(
                    svg("mods/workspace-chrome/check.svg").size(14).text_color(t.accent),
                  )))
                .child(
                  div()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(item[1] === "git" ? "▸" : shortcut?.keys ?? ""),
                ),
            );
        }),
      );
  }
}
