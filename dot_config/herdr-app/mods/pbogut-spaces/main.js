// Workspace spaces: project names and initials, worktrees under their checkout,
// grouped by machine when more than one is known. The right side shows the
// terminal's current branch without its date prefix, plus ahead/behind counts.
// Click to switch, right-click for its menu, drag to reorder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  run,
  openOverlay,
  exec,
  hc,
  appHome,
  readTextFile,
  theme,
  shared,
  setShared,
  watchFolder,
  window,
  layout,
  checking,
  nextCommand,
  notify,
  props,
} from "herdr";
import {
  ASSIGNMENTS,
  SNOOZED,
  assignmentKey,
  spaceAssignmentKey,
  DEFAULT_FOLDERS,
  folderNames,
  parseFolders,
  matchFolder,
  nestWorktrees,
  orderFolders,
} from "./folders.js";
import SpaceMenu, { FolderFilter, ForceRemoval } from "./menu.js";
import {
  RETURNED, ConfirmSnooze, Suspended, SnoozePicker, isSnoozed, openSnoozePicker, refreshSnoozes,
  returnBell, sleepIcon, snoozeClock, snoozeTooltip, snoozes,
} from "./snooze.js";
import { snoozeKey, suspended, unsnooze } from "./snooze-state.js";
import SpacePicker from "./picker.js";
import { configuredName, machinePaths, projectDefinition, readDefinition } from "./definition.js";
import { projectLabel } from "./projects.js";
import { available } from "./availability.js";
import { status as agentStatus } from "./agent-appearance.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
const shortBranch = (branch) => branch.replace(/^\d{4}-\d{2}-\d{2}-(?=.)/, "");
const projectKey = (s) => JSON.stringify([s.machine ?? null, s.folder]);
const isProject = (s) => shared("pbogut.projects.spaces")?.[s.id] === true;
const childFolds = "pbogut.worktrees.folded";
const SPACE_WAIT = 1500;
const CHILD_PREVIEW = 5000;

// Set only real space positions. Both arrays use native indexes.
function moveSpaces(order, target) {
  for (let i = 0; i < target.length; i++) {
    if (order[i] === target[i]) continue;
    const from = order.indexOf(target[i]);
    run("space.move", { id: target[i], index: i + 1 });
    order.splice(i, 0, order.splice(from, 1)[0]);
  }
}

// Reorder only the spaces in the list, retaining all other native slots.
function inSlots(order, desired) {
  const ids = new Set(desired);
  let i = 0;
  const next = order.map(id => ids.has(id) ? desired[i++] : id);
  return i === desired.length ? next : order;
}

function foldedGroups(key) {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) ?? "[]"));
  } catch {
    return new Set();
  }
}

function rollUpTip(child) {
  if (!child?.archived && !child?.operation && child?.lastRollUp?.state === "rolled-up")
    return child.lastRollUp.childTip;
}

// Keep paths on the owning machine. Only scan the checkout if the rolled-up
// commit is still current and the recorded parent branch still contains it.
const checkRollUp = `
  test "$(git rev-parse --verify HEAD)" = "$1" &&
  git --no-replace-objects merge-base --is-ancestor HEAD "$2" &&
  changes=$(git --no-optional-locks status --porcelain --untracked-files=normal --ignore-submodules=none) &&
  test -z "$changes"
`;

// Keep the specific reason in the tooltip. The row only shows the action needed.
const operationProgress = {
  "waiting-for-parent": ["Waiting for parent", "blocked"],
  "restoring-parent": ["Restore parent changes", "blocked"],
  "parent-conflicts": ["Local changes need resolution", "blocked"],
  "retry-limit": ["Retry limit", "blocked"],
  "needs-verification": ["Review and verify", "blocked"],
  "verification-failed": ["Checks failed", "blocked"],
  stopped: ["Needs you", "blocked"],
  rebasing: ["Rebasing", "working"],
  verified: ["Verified", "working"],
};

function progress(child, status, checkout) {
  if (!child) return [];
  if (child.archived) return ["Archived"];
  if (child.operation?.state === "parent-conflicts" && child.operation.head)
    return ["Rolled up, local changes need resolution", "blocked"];
  if (status === "blocked") return ["Needs you", "blocked"];
  const jobs = [child.assignment, child.integration];
  if (jobs.some(job => ["occupied", "failed"].includes(job?.state))) return ["Handoff failed", "blocked"];
  if (child.operation?.retryLimit || child.operation?.state === "retry-limit") return operationProgress["retry-limit"];
  if (child.operation?.state === "retrying") return [`Roll-up retry ${child.operation.retries}/50`, "working"];
  if (status === "working") return ["Working", "working"];
  if (child.operation) return operationProgress[child.operation.state] ?? [];
  if (child.assignment?.state === "opening") return ["Setup", "working"];
  if (jobs.some(job => job?.state === "starting")) return ["Starting", "working"];
  if (checkout?.rolledUpTip && checkout.rolledUpTip === rollUpTip(child)) return ["Rolled up", "rolled-up"];
  return [];
}

function worktreeIndicator(t, status) {
  return status === "rolled-up"
    ? div().flex_none().text_size(12).text_color(t.ansi2).child("✓")
    : agentStatus(t, { status }, true);
}

function worktreeTip({ worktree: child, snooze, g: git }, state) {
  const tip = snoozeTooltip(snooze);
  if (!child) return tip;
  const current = git?.branch && git.branch !== child.branch ? `Terminal branch: ${git.branch}` : null;
  return [child.branch, child.folder, `Parent: ${child.parentBranch}`, child.parentFolder, child.purpose,
    current, state, child.operation?.reason,
    ["occupied", "failed"].includes(child.assignment?.state) && "Close oc-task and reload the project to retry.",
    ["occupied", "failed"].includes(child.integration?.state) && "Close oc-integrate and retry the same action.", tip]
    .filter(Boolean).join("\n");
}

function projectName(common, folder, fallback = "") {
  const repo = common.replace(/\/+$/, "").replace(/\/\.(git|bare)$/, "");
  return repo ? base(repo).replace(/\.git$/, "") : base(folder || "") || fallback;
}

// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    if (props()?.suspendedSpace) {
      this.popup = new Suspended(props().suspendedSpace, cx);
      return;
    }
    if (props()?.confirmSnooze) {
      this.popup = new ConfirmSnooze(props(), cx);
      return;
    }
    if (props()?.folderFilter) {
      this.popup = new FolderFilter(props(), cx);
      return;
    }
    if (props()?.spaceMenu) {
      this.popup = new SpaceMenu(props(), cx);
      return;
    }
    if (props()?.forceRemoval) {
      this.popup = new ForceRemoval(props(), cx);
      return;
    }
    if (props()?.snooze) {
      this.popup = new SnoozePicker(props(), cx);
      return;
    }
    if (props()?.overlay) {
      this.popup = new SpacePicker(props(), cx);
      return;
    }
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.worktrees = new Map(); // project key -> child record, or null for a parent only
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    this.projects = new Map(); // configured machine/folder -> { name, root, directory }
    this.nameTargets = new Map();
    this.projectReloads = new Set();
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.overFolder = null;
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (
        !this.reconnecting ||
        typeof this.reconnecting !== "object" ||
        Array.isArray(this.reconnecting)
      )
        this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch {
      this.reconnecting = {};
    }
    this.folded = foldedGroups("machines.folded");
    this.foldersFolded = foldedGroups("pbogut.folders.folded");
    this.childrenFolded = foldedGroups(childFolds);
    this.showEmptyFolders = localStorage.getItem("pbogut.folders.show-empty") === "true";
    this.folderConfig = DEFAULT_FOLDERS;
    if (!checking() && !shared("pbogut.folders.snoozed-initialized")) {
      const hidden = new Set(shared("pbogut.folders.hidden") ?? []);
      hidden.add(SNOOZED);
      setShared("pbogut.folders.hidden", [...hidden]);
      setShared("pbogut.folders.snoozed-initialized", true);
    }
    if (!checking()) {
      this.reloadFolders(cx);
      cx.timer.every(5000, (cx) => this.reloadFolders(cx));
      this.refreshMachines(cx);
      cx.timer.every(15000, (cx) => this.refreshMachines(cx));
      // Refresh Git only when needed (see `due`).
      cx.timer.every(250, (cx) => this.checkNew(cx));
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command === "toggle-children") {
            const active = this.ordered().find(row => row.w.active);
            if (active?.childrenKey) this.toggleChildren(active.childrenKey, cx);
            else notify({ title: "Select a parent worktree with open children", level: "info" });
            continue;
          }
          if (!command.startsWith("reload@")) continue;
          try {
            const project = JSON.parse(decodeURIComponent(command.slice(7)));
            if (!project.folder?.startsWith("/")) continue;
            this.projectReloads.add(projectKey(project));
            this.refreshProjects(spaces().filter(available().space), cx);
          } catch {}
        }
      });
    }
  }

  close() {
    if (props()?.sidebarPicker) run(`pbogut-keys.closed-${props().overlay}`);
  }

  reloadFolders(cx) {
    if (this.readingFolders) return;
    this.readingFolders = true;
    cx.spawn(async (cx) => {
      const before = JSON.stringify([this.folderConfig, this.folderError]);
      try {
        this.folderConfig = parseFolders(await readTextFile(`${appHome()}/folders.json`));
        this.folderError = null;
      } catch (error) {
        this.folderError = `folders.json: ${error.message ?? error}`;
      } finally {
        this.readingFolders = false;
      }
      if (before !== JSON.stringify([this.folderConfig, this.folderError])) cx.notify();
    });
  }

  folderFor(space) {
    if (isSnoozed(snoozes()[snoozeKey(space)])) return SNOOZED;
    return this.homeFolder(space);
  }

  homeFolder(space) {
    const chosen = (shared(ASSIGNMENTS) ?? {})[this.folderKey(space)];
    if (chosen !== SNOOZED && folderNames(this.folderConfig).includes(chosen)) return chosen;
    return matchFolder(
      this.projects.get(projectKey(space))?.root ?? space.folder,
      this.folderConfig,
    );
  }

  folderKey(space) {
    return isProject(space)
      ? assignmentKey(space.machine, this.projects.get(projectKey(space))?.directory)
      : spaceAssignmentKey(space.machine, space.id);
  }

  assignFolder(space, folder, cx) {
    const snooze = snoozeKey(space);
    if (folder === SNOOZED) {
      openSnoozePicker(space.id);
      return;
    }
    if (this.homeFolder(space) === folder && unsnooze(snooze)) return;
    const project = isProject(space);
    if (!folderNames(this.folderConfig).includes(folder) || (project && !space.folder)) return;
    cx.spawn(async (cx) => {
      try {
        let key = this.folderKey(space);
        if (project && !key) {
          const result = await exec(
            "git",
            ["rev-parse", "--path-format=absolute", "--git-common-dir"],
            {
              cwd: space.folder,
              on: space.machine ?? null,
            },
          );
          if (result.code !== 0 && !/not a git repository/i.test(result.stderr)) {
            throw new Error(result.stderr || "Could not find project root.");
          }
          const directory = (
            result.code === 0 ? result.stdout.replace(/\n$/, "") : space.folder
          ).replace(/\/+$/, "");
          if (!directory) throw new Error("Could not find project root.");
          key = assignmentKey(space.machine, directory);
          this.projectReloads.add(projectKey(space));
        }
        // A drop that finishes after its space closed or changed identity is stale.
        if (
          !spaces().some(
            (s) =>
              s.id === space.id && projectKey(s) === projectKey(space) && isProject(s) === project,
          )
        )
          return;
        setShared(ASSIGNMENTS, { ...(shared(ASSIGNMENTS) ?? {}), [key]: folder });
        unsnooze(snooze);
        this.foldersFolded.delete(JSON.stringify([space.machine ?? null, folder]));
        localStorage.setItem("pbogut.folders.folded", JSON.stringify([...this.foldersFolded]));
        cx.notify();
      } catch (error) {
        notify({
          title: "Could not move space",
          body: String(error.message ?? error),
          level: "error",
        });
      }
    });
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces().filter(available().space);
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (now >= this.nextWake || sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now))
      cx.notify();
  }

  // Every space needs its Git root for folder matching. Only marked projects
  // read names from herdr-project.json; ordinary spaces keep Herdr's live name.
  refreshProjects(sp, cx) {
    if (this.refreshingProjects) return;
    const keys = new Set(sp.filter((s) => s.folder).map(projectKey));
    const projectKeys = new Set(sp.filter((s) => s.folder && isProject(s)).map(projectKey));
    for (const key of this.projects.keys()) if (!keys.has(key)) this.projects.delete(key);
    for (const key of this.projectReloads) if (!keys.has(key)) this.projectReloads.delete(key);
    const due = [...keys].filter(
      (key) =>
        !this.projects.has(key) ||
        this.projectReloads.has(key) ||
        (projectKeys.has(key) && !this.projects.get(key).nameLoaded),
    );
    if (!due.length) return;
    const saved = shared("pbogut.projects.names") ?? {};
    const untracked = new Set(
      sp.filter((s) => isProject(s) && !Object.hasOwn(saved, s.id)).map(projectKey),
    );
    this.refreshingProjects = true;
    cx.spawn(async (cx) => {
      let next = 0;
      await Promise.all(
        Array.from({ length: Math.min(AT_ONCE, due.length) }, async () => {
          while (next < due.length) {
            const key = due[next++];
            const [on, cwd] = JSON.parse(key);
            const reload = this.projectReloads.delete(key);
            const entry = { ...this.projects.get(key), nameLoaded: projectKeys.has(key) };
            try {
              const r = await exec(
                "git",
                ["rev-parse", "--path-format=absolute", "--git-common-dir"],
                { cwd, on },
              );
              if (r.code !== 0 && !/not a git repository/i.test(r.stderr))
                throw new Error(r.stderr || "Could not find project root.");
              const common = r.code === 0 ? r.stdout.replace(/\n$/, "") : "";
              const fallback = projectName(common, cwd);
              entry.directory = (common || cwd).replace(/\/+$/, "");
              entry.root = (common || cwd).replace(/\/+$/, "").replace(/\/\.(git|bare)$/, "");
              entry.name ??= fallback;
              if (entry.nameLoaded) {
                let paths;
                const configHome = async () =>
                  (paths ??= await machinePaths(on, exec, { appHome: appHome() })).appHome;
                const definition = await projectDefinition(
                  common,
                  cwd,
                  exec,
                  readTextFile,
                  async () => `${await configHome()}/herdr-project.json`,
                  on,
                );
                let name = configuredName(definition?.config);
                if (!name && !common.endsWith("/.bare")) {
                  // Regular repos and plain folders also support a local, name-only override.
                  const local = await readDefinition(
                    `${entry.root}/herdr-project.json`,
                    readTextFile,
                    on,
                  );
                  name = configuredName(local?.config);
                }
                entry.name = name || fallback;
                if (untracked.has(key)) {
                  // Only the exact picker label is safe to adopt on first use.
                  try {
                    const path = `${await configHome()}/mods/pbogut-projects/projects.json`;
                    const config = JSON.parse(await readTextFile(path, { on }));
                    if (config?.root?.startsWith("/")) entry.pickerName = projectLabel(cwd, config);
                  } catch {
                    // Missing settings leave an existing named space alone.
                  }
                }
              }
              if (reload) {
                for (const [otherKey, other] of this.projects) {
                  if (JSON.parse(otherKey)[0] === on && other.root === entry.root)
                    other.name = entry.name;
                }
              }
            } catch (error) {
              // Keep the last name until an explicit reload succeeds.
              if (reload)
                notify({
                  title: "Could not reload project name",
                  body: String(error.message ?? error),
                  level: "error",
                });
            }
            this.projects.set(key, entry);
          }
        }),
      );
      this.refreshingProjects = false;
      cx.notify();
    });
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    // Group marked projects by their configured checkout even after a shell cd.
    for (const s of sp) if (s.folder && isProject(s)) keys.add(projectKey(s));
    // A project can be both a child and a parent. Keep its own roll-up record.
    const forks = Object.values(shared("pbogut.projects.forks") ?? {});
    const linked = new Map(forks.map(f => [f.parentSpace, null]));
    for (const child of forks) linked.set(child.space, child);
    // An interrupted creation may never get a space ID on Core. Check the
    // candidate too, so Git can reject a replacement at the same path.
    for (const row of this.sidebarRows ?? [])
      if (row.pendingLink && !linked.has(row.w.id)) linked.set(row.w.id, null);
    const projects = new Map();
    for (const space of sp) {
      if (!space.folder || !linked.has(space.id)) continue;
      const key = projectKey(space);
      keys.add(key);
      projects.set(key, linked.get(space.id));
    }
    for (const k of Object.keys(this.git))
      if (!keys.has(k)) {
        delete this.git[k];
        delete this.checked[k];
        this.unsure.delete(k);
      }
    const repos = new Set(
      Object.values(this.git)
        .filter(Boolean)
        .map((g) => g.repo),
    );
    for (const [repo, pending] of this.watching)
      if (!repos.has(JSON.stringify([null, repo]))) {
        this.watching.delete(repo);
        pending.cancel();
      }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    // A remote roll-up changes the parent and its other children's counts too.
    for (const [key, child] of projects) {
      const previous = this.worktrees.get(key);
      if (previous === undefined || previous?.id !== child?.id || rollUpTip(child) !== rollUpTip(previous) ||
          child?.operation?.state !== previous?.operation?.state ||
          child?.lastUpdate?.childTip !== previous?.lastUpdate?.childTip) due.add(key);
      if (child?.lastRollUp && child.lastRollUp.childTip !== previous?.lastRollUp?.childTip)
        this.sameRepo(key, keys).forEach(k => due.add(k));
    }
    this.worktrees = projects;
    for (const [id, k] of Object.entries(at))
      if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane])
        this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false)
        for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      // Saving in an editor need not touch Git's refs or end a command.
      const active = sp.find(s => s.active);
      const editing = active && projectKey(active);
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        const interval = k === editing && rollUpTip(projects.get(k)) ? 5000 : FALLBACK;
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > interval)
          due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0)
          this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return (
      machine?.state === "unreachable" &&
      /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "")
    );
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = (this.reconnecting[name] ??= { machine, removed: false });
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ask = async (args) => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try {
              error = JSON.parse(r.stdout || r.stderr).error?.message;
            } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
            while (next < keys.length) await this.check(keys[next++], cx);
          }),
        );
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    try {
      // Start with ref-only reads. Only a past roll-up needs a worktree scan.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // A bare repository also has no checked-out branch. Retry other errors.
        if (!/not a git repository|must be run in a work tree/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else {
          this.git[key] = null;
          this.unsure.delete(key);
        }
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""),
        repo = common.stdout.replace(/\n$/, "");
      const counts = async ref => {
        const result = await exec("git", ["rev-list", "--left-right", "--count", `HEAD...${ref}`, "--"], { cwd, on });
        const [ahead, behind] = result.code === 0 ? result.stdout.trim().split(/\s+/).map(Number) : [0, 0];
        return { ahead, behind };
      };
      const [branch, upstream] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        counts("@{upstream}"),
      );
      const name = repo.endsWith("/.git")
        ? base(repo.slice(0, -5))
        : base(repo).replace(/\.git$/, "");
      const info = {
        name,
        branch:
          branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)",
        ...upstream,
        repo: JSON.stringify([on, repo]),
        linked: repo !== `${top}/.git`,
      };
      if (this.worktrees.has(key)) {
        const child = this.worktrees.get(key);
        const parent = child && info.branch === child.branch && repo === child.commonDir
          ? `refs/heads/${child.parentBranch}` : null;
        const [result, relative] = await both(
          exec("sh", ["-c", 'exec "$HOME/.scripts/herdr-app-child-worktree" identity'], { cwd, on }),
          parent ? counts(parent) : null,
        );
        info.identity = result.code === 0 ? JSON.parse(result.stdout) : null;
        if (parent && info.identity === child.identity) {
          // Ordinary spaces at the same path still compare against their upstream.
          info.parentCounts = relative;
          const tip = rollUpTip(child);
          if (tip) {
            const check = await exec("sh", ["-c", checkRollUp, "herdr", tip, parent], { cwd, on });
            if (check.code === 0) info.rolledUpTip = tip;
          }
        }
      }
      this.git[key] = info;
      this.unsure.delete(key);
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    const child = Object.values(shared("pbogut.projects.forks") ?? {}).some(f => f.space === w.id);
    openOverlay({
      mod: "pbogut-spaces",
      kind: "popup",
      width: child ? 360 : 240,
      height: child ? 590 : 400,
      props: { spaceMenu: { id: w.id, folderKey: this.folderKey(w), snoozeKey: snoozeKey(w) } },
    });
  }

  orderingDue(now) {
    return (
      this.ordering &&
      now - this.ordering.at >= 1000 &&
      machines().some((m) => !m.name && m.layout === "ready")
    );
  }

  // Mobile reads the space name from core, not the sidebar's display rows.
  syncProjectNames(sp, ps) {
    if (checking()) return;
    const saved = shared("pbogut.projects.names") ?? {};
    const updates = {};
    for (const w of sp) {
      if (!w.folder || !isProject(w)) continue;
      const project = this.projects.get(projectKey(w));
      const key = where(w, ps);
      if (!project?.nameLoaded || !project.name || !(key in this.git) || this.unsure.has(key))
        continue;
      const branch = this.git[key]?.branch;
      const name = branch ? `${project.name} · ${shortBranch(branch)}` : project.name;
      // Picker labels and older confirmed names are strings. Null means manual.
      const previous = saved[w.id];
      const expected = previous === undefined ? project.pickerName : (previous?.to ?? previous?.name ?? previous);
      const current = w.named === false ? "" : w.name;
      const last = this.nameTargets.get(w.id);
      if (previous?.to && current === previous.from) {
        if (Date.now() - previous.at < 1000) continue;
        updates[w.id] = { ...previous, at: Date.now() };
        continue;
      }
      if (current && current !== expected) {
        // The confirmation may beat the layout to this window. Once we've
        // seen the new name, a rename back to the old one is a manual edit.
        if (previous === null) continue;
        if (last?.current !== expected && (current === previous?.from || current === last?.current)) {
          this.nameTargets.set(w.id, { current, name });
          continue;
        }
        updates[w.id] = null;
        continue;
      }
      this.nameTargets.set(w.id, { current, name });
      // Don't undo a peer's rename using an unchanged local Git result.
      if (current !== name && (!current || last?.name !== name))
        updates[w.id] = { from: current, to: name, at: Date.now() };
      else if (previous?.to) updates[w.id] = { from: previous.from, name: current };
      else if (previous === undefined) updates[w.id] = current;
    }
    // The tab controller issues the rename after Core accepts this intent.
    if (Object.keys(updates).length)
      setShared("pbogut.projects.names", { ...saved, ...updates });
  }

  adoptAssignments(sp) {
    const saved = { ...shared(ASSIGNMENTS) };
    if (!Object.keys(saved).length) return;
    let changed = false;
    for (const space of sp) {
      const old = spaceAssignmentKey(space.machine, space.id);
      if (!Object.hasOwn(saved, old) || !isProject(space)) continue;
      const key = this.folderKey(space);
      if (!key) continue; // Wait for the Git common directory.
      saved[key] ??= saved[old];
      delete saved[old];
      changed = true;
    }
    if (changed) setShared(ASSIGNMENTS, saved);
  }

  // Spaces in folder order, with child worktrees under their recorded parent.
  // Updating core order also makes numbered and next/previous shortcuts agree.
  ordered() {
    const sp = spaces().filter(available().space),
      ps = panes();
    this.syncProjectNames(sp, ps);
    this.adoptAssignments(sp);
    const now = Date.now();
    const entries = snoozes();
    const saved = suspended();
    const viewed = window()?.active && sp.find((w) => w.active);
    this.nextWake = refreshSnoozes(entries, now, viewed && snoozeKey(viewed));
    const list = sp.map((w, i) => {
      if (!this.shown.has(w.id)) this.born[w.id] ??= now;
      const born = this.born[w.id];
      const opening = born !== undefined;
      const location = where(w, ps);
      const g = this.git[location] ?? null;
      const snooze = entries[snoozeKey(w)];
      const folder = isSnoozed(snooze) ? SNOOZED : this.homeFolder(w);
      const key = projectKey(w);
      return { w, i, g, opening, expired: opening && now - born >= CHILD_PREVIEW,
        gitReady: location in this.git, folderPending: !this.projects.has(key),
        checkout: this.unsure.has(key) ? null : this.git[key], folder, snooze,
        asleep: !!saved[w.id], group: g && JSON.stringify([g.repo, folder]) };
    });
    const projects = shared("pbogut.projects.spaces");
    const nested = nestWorktrees(list, shared("pbogut.projects.forks"), projects);
    for (const { w, waiting, pendingLink, worktree, gitReady, expired } of nested) {
      const born = this.born[w.id];
      if (born === undefined) continue;
      if (worktree || expired || (!waiting && (gitReady || now - born >= SPACE_WAIT)))
        this.shown.add(w.id);
      // Stop previewing on timeout, but preserve native sibling order until
      // the outstanding link is confirmed or rejected.
      if (pendingLink || waiting) {
        if (!expired) this.nextWake = Math.min(this.nextWake, born + CHILD_PREVIEW);
      } else if (this.shown.has(w.id)) delete this.born[w.id];
    }
    const out = orderFolders(nested, this.folderConfig);
    // Only the owner may auto-sort its block. Herdr always puts local spaces
    // first, so these indexes don't depend on any retained remote layouts.
    const order = sp.filter((w) => !w.machine).map((w) => w.id);
    const sorted = out.filter(r => !r.w.machine && !r.holdOrder).map(r => r.w.id);
    const target = sorted.length === order.length ? sorted : inSlots(order, sorted);
    const key = JSON.stringify([order, target]);
    // Missing one checkout can split a project temporarily. Don't save that
    // partial grouping over the user's branch order.
    const pending = list.some(({ w, pendingLink, waiting, expired }) => {
      if (w.machine) return false;
      if (pendingLink || waiting) return !expired;
      return w.folder && projects?.[w.id] && (!(projectKey(w) in this.git) || this.unsure.has(projectKey(w)));
    });
    if (pending || order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      this.ordering = { key, at: Date.now() };
      moveSpaces(order, target);
    }
    return out.map((r, i) => {
      const [state, indicator] = progress(r.worktree, r.w.status, r.checkout);
      const counts = (r.worktree && r.checkout?.parentCounts) ?? r.g;
      return { ...r, i, counts, indicator, worktreeProgress: state, worktreeTip: worktreeTip(r, state) };
    }).filter((r) => this.shown.has(r.w.id));
  }

  toggleChildren(key, cx) {
    if (!this.childrenFolded.delete(key)) this.childrenFolded.add(key);
    localStorage.setItem(childFolds, JSON.stringify([...this.childrenFolded]));
    cx.notify();
  }

  // Reveal a switched-to space even when its machine, folder or parent was folded.
  // Folding the current group by hand remains possible until selection changes.
  revealFolder(rows) {
    const active = rows.find((row) => row.w.active);
    const folder = active && JSON.stringify([active.w.machine ?? null, active.folder]);
    const key = active && JSON.stringify([active.w.id, folder, active.project, active.ancestors]);
    if (key === this.folderSelection) return;
    this.folderSelection = key;
    if (!active) return;
    const folded = this.childrenFolded.size;
    if (active.project) this.childrenFolded.delete(active.project);
    for (const ancestor of active.ancestors) this.childrenFolded.delete(ancestor);
    if (folded !== this.childrenFolded.size)
      localStorage.setItem(childFolds, JSON.stringify([...this.childrenFolded]));
    if (this.foldersFolded.delete(folder))
      localStorage.setItem("pbogut.folders.folded", JSON.stringify([...this.foldersFolded]));
    if (this.folded.delete(active.w.machine ?? null))
      localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
  }

  dragRow(id) {
    return id && this.sidebarRows.find(r => r.w.id === id || r.project === id);
  }

  visible(row) {
    return !this.childrenFolded.has(row.project) && !row.ancestors.some(key => this.childrenFolded.has(key));
  }

  dropMarker() {
    if (!this.pressed || !this.over || this.pressed === this.over) return;
    const source = this.dragRow(this.pressed), target = this.dragRow(this.over);
    if (!source || !target) return;
    const down = source.i < target.i;
    let id = this.over;
    if (target.project && source.project !== target.project) {
      const last = down && this.sidebarRows.findLast(r => r.project === target.project && this.visible(r));
      id = last ? last.w.id : target.project;
    }
    return { id, down };
  }

  moveRows(source, target) {
    const order = spaces().map(s => s.id);
    if (source.project === target.project) {
      const index = order.indexOf(target.w.id);
      if (index !== -1) run("space.move", { id: source.w.id, index: index + 1 });
      return;
    }
    // A remote layout can interleave the worktrees of different projects.
    // Reorder the displayed blocks first, then use just this folder's slots.
    const blocks = new Map();
    for (const r of this.sidebarRows) {
      if ((r.w.machine ?? null) !== (source.w.machine ?? null) || r.folder !== source.folder) continue;
      if (r.holdOrder && r !== source && r !== target) continue;
      const key = r.project ?? r.w.id;
      if (!blocks.has(key)) blocks.set(key, []);
      blocks.get(key).push(r.w.id);
    }
    const keys = [...blocks.keys()];
    const from = keys.indexOf(this.pressed), to = keys.indexOf(target.project ?? target.w.id);
    keys.splice(to, 0, keys.splice(from, 1)[0]);
    moveSpaces(order, inSlots(order, keys.flatMap(key => blocks.get(key))));
  }

  draggable(el, row, t, header = false) {
    const id = header ? row.project : row.w.id;
    const accepts = from => {
      if (!from || (from.pendingLink && !from.expired) || (row.pendingLink && !row.expired) ||
          (from.w.machine ?? null) !== (row.w.machine ?? null) || from.folder !== row.folder) return false;
      if (from.project === row.project) return !header && this.pressed !== row.project;
      return !from.project || this.pressed === from.project;
    };
    return el.relative()
      .when(this.pressed === id && this.over !== id, el => el.opacity(0.5))
      .when(this.marker?.id === id, el => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(this.marker.down, line => line.bottom(0))
          .when(!this.marker.down, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = this.over = id;
        this.overFolder = null;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const over = this.pressed === id || accepts(this.dragRow(this.pressed)) ? id : null;
        if (this.over !== over || this.overFolder !== null) {
          this.over = over;
          this.overFolder = null;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.dragRow(this.pressed);
        if (this.pressed === id) {
          if (header) this.toggleChildren(row.project, cx);
          else run("space.select", { id });
        } else if (accepts(from)) this.moveRows(from, row);
        this.pressed = this.over = this.overFolder = null;
        cx.notify();
      });
  }

  projectHeader(row, t, collapsed) {
    const { w, project } = row;
    const folded = this.childrenFolded.has(project);
    const name = this.name(w);
    const header = this.draggable(h_flex(), row, t, true)
      .id(`project-${project}`)
      .h(30).flex_none().items_center().gap(9).px(collapsed ? 0 : 8).rounded(8)
      .cursor_pointer().hover(s => s.bg(t.hover))
      .tooltip(name)
      .child(this.tile(this.icon(w, null, t)))
      .when(!collapsed, el => el
        .child(div().flex_1().truncate().font_semibold().text_color(t.foreground).child(name))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`)
          .size(12).flex_none().text_color(t.muted)));
    return collapsed ? railCell(header) : header;
  }

  foldered(rows, machine, t, collapsed, draw) {
    const items = [];
    let activeAt = -1;
    const hidden = shared("pbogut.folders.hidden") ?? [];
    for (const folder of folderNames(this.folderConfig)) {
      if (hidden.includes(folder)) continue;
      const mine = rows.filter((row) => row.folder === folder);
      if (!mine.length && !this.showEmptyFolders) continue;
      const id = JSON.stringify([machine, folder]);
      const folded = this.foldersFolded.has(id);
      const target = this.pressed !== null && this.overFolder === id;
      const header = h_flex()
        .id(`folder-${id}`)
        .h(24)
        .flex_none()
        .mt(4)
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .rounded(6)
        .text_size(11)
        .font_semibold()
        .text_color(t.muted)
        .cursor_pointer()
        .when(target, (el) => el.bg(t.selected).border(1).border_color(t.accent))
        .when(!target, (el) => el.hover((s) => s.bg(t.hover)))
        .tooltip(`${folder} (${mine.length})`)
        .when(collapsed, (el) => el.w(RAIL_CELL).justify_center())
        .on_mouse_move((_event, cx) => {
          const source = spaces().find((s) => s.id === this.pressed);
          const over = source && (source.machine ?? null) === machine ? id : null;
          if (this.pressed !== null && (this.overFolder !== over || this.over !== null)) {
            this.overFolder = over;
            this.over = null;
            cx.notify();
          }
        })
        .on_mouse_up("left", (_event, cx) => {
          cx.stop_propagation();
          const from = this.pressed;
          const source = spaces().find((s) => s.id === from);
          this.pressed = null;
          this.over = null;
          this.overFolder = null;
          if (from !== null) {
            if (source && (source.machine ?? null) === machine)
              this.assignFolder(source, folder, cx);
          } else {
            folded ? this.foldersFolded.delete(id) : this.foldersFolded.add(id);
            localStorage.setItem("pbogut.folders.folded", JSON.stringify([...this.foldersFolded]));
          }
          cx.notify();
        })
        .child(svg("mods/workspace-chrome/folder.svg").size(12).flex_none())
        .when(!collapsed, (el) =>
          el
            .child(div().flex_1().truncate().child(folder))
            .child(div().flex_none().text_color(t.dim).font_normal().child(String(mine.length)))
            .child(
              svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`)
                .size(11)
                .flex_none(),
            ),
        );
      items.push(collapsed ? railCell(header) : header);
      if (!folded) {
        let previous;
        for (const row of mine) {
          if (row.project && row.project !== previous)
            items.push(this.projectHeader(row, t, collapsed));
          previous = row.project;
          if (!this.visible(row)) continue;
          if (this.isSelected(row.w)) activeAt = items.length;
          items.push(draw(row));
        }
      }
    }
    return { items, activeAt };
  }

  // The rows, under machine headers, then folder headers.
  grouped(t, collapsed) {
    const rows = this.ordered();
    this.sidebarRows = rows;
    this.marker = this.dropMarker();
    this.publishRows(rows, t);
    this.revealFolder(rows);
    this.hintTargets = [];
    const draw = (r) => {
      this.hintTargets.push(r.w.id);
      return collapsed ? this.compact(r, t) : this.row(r, t);
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [
      ...new Set([
        ...machines().map((m) => m.name).filter(Boolean),
        ...this.machines.map((m) => m.name),
        ...Object.keys(this.reconnecting),
      ]),
    ].sort();
    const loading = (m) => {
      const layout = machines().find((k) => k.name === m)?.layout;
      return (
        layout === "loading" ||
        (!layout && this.machines.some((k) => k.name === m && k.state === "connected")) ||
        spaces().some((s) => (s.machine ?? null) === m && !this.shown.has(s.id))
      );
    };
    const loadingRow = (m) =>
      h_flex()
        .id(`machine-loading-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .items_center()
        .when(collapsed, (el) => el.justify_center())
        .text_size(12)
        .text_color(t.dim)
        .child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      const group = this.foldered(rows, null, t, collapsed, draw);
      this.activeAt = group.activeAt;
      return group.items;
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find((k) => k.name === m) ?? repair?.machine;
      const layout = machines().find((k) => k.name === m)?.layout;
      const connected = !m || layout === "ready";
      const rebuilt = !connected && (this.rebuilt(machine) || !!repair);
      const status = layout === "loading" ? "Loading…" : machine?.state === "needs_login"
        ? "needs login" : machine?.state === "needs_update" ? "needs update" : "disconnected";
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`)
        .size(13)
        .flex_none();
      const badge = div()
        .absolute()
        .right(-3)
        .bottom(-2)
        .size(6)
        .rounded(3)
        .border_1()
        .border_color(t.chrome)
        .bg(connected ? t.ansi2 : t.dim);
      const head = h_flex()
        .id(`machine-${m ?? "local"}`)
        .h(26)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .text_size(11)
        .text_color(t.dim)
        .when(collapsed, (el) =>
          el
            .mt(4)
            .w(RAIL_CELL)
            .justify_center()
            .rounded(6)
            .tooltip(m ? `${m} · ${connected ? "connected" : status}` : "This computer"),
        )
        .when(connected, (el) =>
          el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => {
            folded ? this.folded.delete(m) : this.folded.add(m);
            localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
            cx.notify();
          }),
        )
        .when(connected && machine?.keeps_running_after_logout === false, (el) =>
          el.child(
            div()
              .id(`machine-logout-${m}`)
              .flex_none()
              .text_color(t.blocked)
              .tooltip("Agents stop when you disconnect. Click for the fix.")
              .on_click((_e, cx) => {
                cx.stop_propagation();
                openOverlay({ mod: "machine-add", kind: "dialog", width: 560 });
              })
              .child("⚠"),
          ),
        )
        .when(!collapsed, (el) => el.child(icon))
        .when(collapsed, (el) =>
          el.child(
            div()
              .relative()
              .flex_none()
              .child(icon)
              .when(Boolean(m), (el) => el.child(badge)),
          ),
        )
        .when(!collapsed, (el) =>
          el
            .child(
              div()
                .flex_1()
                .truncate()
                .child(m ?? "This computer"),
            )
            .when(!connected && !rebuilt, (el) =>
              el.child(div().flex_none().child(status)),
            )
            .when(rebuilt, (el) =>
              el.child(
                h_flex()
                  .flex_none()
                  .gap(3)
                  .items_center()
                  .child(
                    div()
                      .max_w(140)
                      .truncate()
                      .child(repair?.error || "rebuilt ·"),
                  )
                  .child(
                    div()
                      .id(`machine-connect-${m}`)
                      .text_color(repair?.error ? t.blocked : t.muted)
                      .hover((s) => s.text_color(t.foreground))
                      .tooltip(
                        repair?.error ||
                          "This machine was rebuilt or replaced. Click to connect to the new one.",
                      )
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        this.reconnect(machine, cx);
                      })
                      .child(repair?.busy ? "Connecting…" : "Connect"),
                  ),
              ),
            )
            .when(connected, (el) =>
              el.child(
                div()
                  .id(`machine-add-${m ?? "local"}`)
                  .flex_none()
                  .px(4)
                  .rounded(4)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    run("space.new", { machine: m ?? "" });
                  })
                  .child("+"),
              ),
            )
            .child(
              div()
                .size(6)
                .rounded(3)
                .flex_none()
                .bg(connected ? t.ansi2 : t.dim),
            )
            .when(connected, (el) =>
              el.child(
                svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`)
                  .size(11)
                  .flex_none(),
              ),
            ),
        );
      const cell = collapsed ? railCell : (el) => el;
      if (!connected) {
        before += 1;
        return [cell(head)];
      }
      const empty = h_flex()
        .id(`machine-new-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .rounded(7)
        .text_size(12)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, (el) =>
          el
            .w(RAIL_CELL)
            .rounded(6)
            .justify_center()
            .tooltip(`New space on ${m ?? "this computer"}`)
            .child(
              h_flex()
                .size(18)
                .rounded(5)
                .border_1()
                .border_color(t.dim)
                .items_center()
                .justify_center()
                .child(svg("mods/workspace-chrome/plus.svg").size(10)),
            ),
        )
        .when(!collapsed, (el) =>
          el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"),
        );
      const group = folded
        ? { items: [], activeAt: -1 }
        : this.foldered(mine, m, t, collapsed, draw);
      const items = [
        cell(head),
        ...group.items,
        ...(!folded && !mine.length ? [loading(m) ? loadingRow(m) : cell(empty)] : []),
      ];
      if (group.activeAt >= 0) this.activeAt = before + 1 + group.activeAt;
      before += items.length;
      return items;
    });
  }

  name(w) {
    return isProject(w)
      ? (this.projects.get(projectKey(w))?.name ?? projectName("", w.folder, w.name))
      : w.name;
  }

  icon(w, tree, t) {
    if (tree) return { svg: "mods/workspace-chrome/branch.svg" };
    const color = (shared("space.colors") ?? {})[w.id] ?? "ansi6";
    return {
      initial: [...this.name(w)][0]?.toUpperCase() ?? "?",
      color: color.startsWith("#") ? color : (MARK[color] ?? t[color]),
    };
  }

  tile(icon) {
    return h_flex().size(18).flex_none().rounded(5).bg(icon.color)
      .items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff")
      .child(icon.initial);
  }

  // Give the picker and agents the sidebar's resolved order and labels, before folding.
  publishRows(rows, t) {
    const folders = { names: folderNames(this.folderConfig), fallback: this.folderConfig.fallback };
    if (JSON.stringify(shared("pbogut.spaces.folders")) !== JSON.stringify(folders)) {
      setShared("pbogut.spaces.folders", folders);
    }
    const remote = [...new Set(rows.map((r) => r.w.machine).filter(Boolean))].sort();
    const snapshot = [null, ...remote].flatMap((machine) =>
      rows
        .filter((r) => (r.w.machine ?? null) === machine)
        .map(({ w, g, checkout, counts, tree, folder, snooze, worktree, worktreeProgress,
          worktreeTip, worktreeSearchText, ancestors, project, parentSpaceId, registered }) => {
          const icon = this.icon(w, null, t);
          const marked = isProject(w);
          const projectCounts = (worktree && checkout?.parentCounts) ?? checkout;
          return {
            id: w.id,
            name: this.name(w),
            projectId: project,
            parentSpaceId,
            color: icon.color,
            canCreateChild: !!(marked && w.folder && checkout?.branch && checkout.branch !== "(detached)" &&
              (!registered || (worktree && !worktree.archived && !worktree.operation &&
                checkout.identity === worktree.identity && checkout.branch === worktree.branch))),
            projectGit: marked && (checkout || worktree) ? {
              branch: checkout?.branch ?? worktree?.branch ?? "",
              ahead: projectCounts?.ahead ?? 0,
              behind: projectCounts?.behind ?? 0,
            } : undefined,
            ...(worktree ? {
              childName: worktree.name,
              worktreeProgress,
              depth: ancestors.length,
              worktreeSearchText,
              worktreeTip,
            } : {}),
            folder,
            ...(snooze === RETURNED ? { returned: true } : {}),
            ...(isSnoozed(snooze) ? { snoozeTip: snoozeTooltip(snooze) } : {}),
            tree,
            icon: tree ? this.icon(w, tree, t) : icon,
            branch: g?.branch ?? "",
            ahead: counts?.ahead ?? 0,
            behind: counts?.behind ?? 0,
          };
        }),
    );
    if (JSON.stringify(shared("pbogut.spaces.rows")) !== JSON.stringify(snapshot)) {
      setShared("pbogut.spaces.rows", snapshot);
    }
  }

  // The full Git branch remains available on hover; only its display is shortened.
  gitTail({ g, counts = g, worktree }, t, showBranchTooltip, shownBranch) {
    const raw = g?.branch ?? "(detached)";
    const branch = shortBranch(raw);
    const arrows = [];
    if (counts.ahead > 0) arrows.push(div().flex_none().text_color(t.ansi2).child(`↑${counts.ahead}`));
    if (counts.behind > 0) arrows.push(div().flex_none().text_color(t.ansi1).child(`↓${counts.behind}`));
    return h_flex()
      .flex_auto()
      .min_w(worktree ? 0 : SIDE_MIN)
      .overflow_hidden()
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.branch ?? t.dim)
      .children(worktree ? arrows.reverse() : arrows)
      .when(g && raw !== shownBranch, el => el.child(
        div()
          .min_w(0)
          .truncate()
          .when(showBranchTooltip, (el) => el.tooltip(raw))
          .child(branch),
      ));
  }

  isSelected(w) {
    return this.hintState ? this.hintState.selected === w.id : w.active;
  }

  row(row, t) {
    const { w, g, checkout, project, tree, snooze, asleep, worktree, childrenKey, ancestors } = row;
    const tip = row.worktreeTip;
    const on = this.isSelected(w);
    // Outside the parent group, keep the parent prefix on the left so that
    // children with the same short name are still distinguishable.
    const branch = worktree?.branch ?? (project ? checkout?.branch : null);
    const name = worktree && tree ? worktree.name : branch ? shortBranch(branch) : this.name(w);
    const nested = tree || project;
    const icon = this.icon(w, nested, t);
    const folded = this.childrenFolded.has(childrenKey);
    const depth = (ancestors?.length ?? 0) + (project ? 1 : 0);
    const indent = nested ? 22 + Math.min(60, Math.max(0, depth - 1) * 12) : 0;
    return this.draggable(v_flex(), row, t)
      .id(`space-${w.id}`)
      .when(tip, (el) => el.tooltip(tip))
      .px(8)
      .h(rowHeight({ tree: nested }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(worktree ? 5 : 9)
          .items_center()
          .when(Boolean(nested), (el) =>
            el.pl(indent).child(svg(icon.svg).size(13).flex_none().text_color(t.dim)),
          )
          .when(!nested, el => el.child(this.tile(icon)))
          .child(
            div()
              .flex_initial()
              .min_w(worktree ? 24 : SIDE_MIN)
              .truncate()
              .when(!tip, (el) => el.tooltip(branch ? `${branch}\n${w.folder}` : w.folder || w.name))
              .text_color(worktree?.archived ? t.dim : t.foreground)
              .child(name),
          )
          .when(asleep, (el) => el.child(sleepIcon(t, 14)))
          .when(isSnoozed(snooze), (el) => el.child(snoozeClock(t, 13)))
          .when(snooze === RETURNED, (el) => el.child(returnBell(t, 13)))
          .child(g || row.counts ? this.gitTail(row, t, !tip, branch) : div().flex_1())
          .when(row.indicator, el => el.child(worktreeIndicator(t, row.indicator)))
          .when(childrenKey, el => el.child(
            h_flex()
              .id(`toggle-children-${w.id}`)
              .size(20)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(5)
              .cursor_pointer()
              .tooltip(folded ? "Show child worktrees" : "Hide child worktrees")
              .hover(s => s.bg(t.hover))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_mouse_up("left", (_e, cx) => {
                cx.stop_propagation();
                if (this.pressed !== null) {
                  this.pressed = this.over = this.overFolder = null;
                  cx.notify();
                  return;
                }
                this.toggleChildren(childrenKey, cx);
              })
              .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`)
                .size(12).text_color(t.muted)),
          )),
      )
      .when(Boolean(this.hintState?.hints[w.id]), (el) =>
        el.child(this.hintBadge(w.id, indent + 8, t)),
      );
  }

  hintBadge(id, left, t) {
    const { hints, prefix } = this.hintState;
    const color = hints[id].startsWith(prefix) ? t.accent : t.dim;
    return h_flex()
      .absolute()
      .left(left)
      .top(4)
      .h(18)
      .min_w(18)
      .px(2)
      .rounded(4)
      .bg(t.surface)
      .border_1()
      .border_color(color)
      .items_center()
      .justify_center()
      .font_family("JetBrainsMono Nerd Font Mono")
      .text_size(12)
      .font_bold()
      .text_color(color)
      .whitespace_nowrap()
      .child(hints[id].toUpperCase());
  }

  compact(row, t) {
    const { w, i, snooze, asleep } = row;
    const tip = row.worktreeTip;
    return railCell(
      this.draggable(h_flex(), row, t)
        .id(`space-${w.id}`)
        .w(RAIL_CELL)
        .h(26)
        .rounded(6)
        .justify_center()
        .items_center()
        .when(this.isSelected(w), (el) => el.bg(t.selected))
        .when(!this.isSelected(w), (el) => el.hover((s) => s.bg(t.hover)))
        .on_mouse_down("right", () => this.menu(w))
        .child(
          div()
            .text_color(w.active ? t.foreground : t.muted)
            .child(String(i + 1)),
        )
        .when(asleep, el => el.child(div().absolute().right(0).top(0).child(sleepIcon(t, 11))))
        .when(!asleep && row.indicator, el => el.child(worktreeIndicator(t, row.indicator)))
        .when(!asleep && !row.indicator && !row.worktree?.archived, el =>
          el.child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))))
        .when(isSnoozed(snooze), (el) => el.child(div().absolute().left(0).top(0).child(snoozeClock(t, 10))))
        .when(snooze === RETURNED, (el) =>
          el.child(div().absolute().left(0).top(0).child(returnBell(t, 10))),
        )
        .when(Boolean(this.hintState?.hints[w.id]), (el) => el.child(this.hintBadge(w.id, 4, t))),
    ).when(tip, (el) => el.tooltip(tip));
  }

  render(cx) {
    if (checking()) return div();
    if (this.popup) return this.popup.render(cx);
    const t = theme();
    const collapsed = narrow();
    const names = folderNames(this.folderConfig);
    const hidden = shared("pbogut.folders.hidden") ?? [];
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    this.refreshProjects(sp.filter(available().space), cx);
    const ids = new Set(sp.map((p) => p.id));
    const kept = Object.fromEntries(
      Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)),
    );
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[p.id] = palette.reduce((best, c) => (uses(c) < uses(best) ? c : best));
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const hints = shared("pbogut.sidebar.hints");
    this.hintState = hints?.mode === "spaces" ? hints : null;
    const list = this.grouped(t, collapsed);
    if (JSON.stringify(this.hintTargets) !== JSON.stringify(shared("pbogut.spaces.hintTargets"))) {
      setShared("pbogut.spaces.hintTargets", this.hintTargets);
    }
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find((p) => this.isSelected(p))?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .child(
        h_flex()
          .h(31)
          .pl(16)
          .pr(10)
          .items_center()
          .justify_between()
          .text_size(11.5)
          .text_color(t.dim)
          .when(collapsed, (el) => el.pl(0).pr(0).justify_center())
          .when(!collapsed, (el) => el.child("Spaces"))
          .when(!collapsed && Boolean(this.folderError), (el) =>
            el.child(div().px(4).text_color(t.blocked).tooltip(this.folderError).child("!")),
          )
          .when(!collapsed, (el) =>
            el.child(
              h_flex()
                .flex_1()
                .justify_end()
                .items_center()
                .child(
                  h_flex()
                    .id("space-folder-filter")
                    .size(24)
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .cursor_pointer()
                    .text_color(names.some((name) => hidden.includes(name)) ? t.accent : t.muted)
                    .tooltip("Filter folders (Ctrl+G, F)")
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click(() => run("pbogut-keys.folder-filter-at-pointer"))
                    .child(svg("mods/pbogut-spaces/filter.svg").size(14)),
                )
                .child(
                  div()
                    .id("space-empty-folders")
                    .size(26)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(6)
                    .text_color(this.showEmptyFolders ? t.foreground : t.dim)
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .tooltip(this.showEmptyFolders ? "Hide empty folders" : "Show empty folders")
                    .on_click((_event, cx) => {
                      this.showEmptyFolders = !this.showEmptyFolders;
                      localStorage.setItem(
                        "pbogut.folders.show-empty",
                        JSON.stringify(this.showEmptyFolders),
                      );
                      cx.notify();
                    })
                    .child(svg("mods/workspace-chrome/folder.svg").size(14)),
                ),
            ),
          )
          .child(
            div()
              .id("new-project")
              .size(26)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("New project (Ctrl+G, Shift+C)")
              .on_click(() => run("pbogut-tabs.new-project"))
              .child(svg("mods/workspace-chrome/plus.svg").size(14)),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .px(collapsed ? 0 : 8)
          .pb(14)
          .overflow_y_scrollbar()
          .mode("always")
          .track_scroll(this.scroll)
          // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
          .on_size_change((_size, cx) => {
            if (this.activeAt >= 0) {
              this.scroll.scroll_to_item(this.activeAt);
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            this.pressed = null;
            this.over = null;
            this.overFolder = null;
            cx.notify();
          })
          .children(list),
      );
  }
}
