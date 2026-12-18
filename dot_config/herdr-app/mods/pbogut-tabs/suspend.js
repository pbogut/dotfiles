import {
  appHome, exec, home, machines, notify, panes, readTextFile, run, setShared, shared, spaces, window,
} from "herdr";
import { isProject, loadProjectConfig, machinePaths, PROJECT_SPACES } from "./project.js";
import { commandFor } from "./roles.js";
import { clearSnooze, saveSuspension, setSnooze, snoozes, suspended, tabPlan } from "./snooze-state.js";

const SELECTION = "pbogut.spaces.restore-selection";

function current(id) {
  const space = spaces().find((s) => s.id === id);
  if (!space || !machines().some((m) => m.name === (space.machine ?? null) && m.layout === "ready"))
    throw new Error("The space is no longer available.");
  return space;
}

// Use the App's reply to identify the exact tab, including unnamed and
// duplicate shell tabs. run("tab.new") does not return an ID.
async function newTab(space, options) {
  const result = await exec("env", [
    `HERDR_APP_HOME=${appHome()}`, "herdr-app", "do", "tab.new",
    JSON.stringify({ space, focus: false, ...options }),
  ]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || "Tab creation failed.");
  const { tab } = JSON.parse(result.stdout);
  if (typeof tab !== "string" || !tab) throw new Error("Herdr did not return a tab ID.");
  return tab;
}

function placeholder(space, id) {
  return space.tabs.some((tab) => tab.id === id && tab.panes === 1) &&
    panes().some((p) => p.tab === id && p.mod === "pbogut-spaces");
}

// A dev process may exit when its containers stop. Never close another tab
// or a newly added split in its place.
function checkTabs(space, approved, except) {
  const tabs = tabPlan(space).filter((tab) => tab.id !== except);
  if (tabs.some((tab) => !approved.some((old) =>
    old.id === tab.id && old.name === tab.name && tab.panes.every((p) => old.panes.includes(p)),
  ))) throw new Error("Tabs changed. Check the space and try again.");
  return tabs;
}

async function configFor(space, paths) {
  if (!isProject(space, shared(PROJECT_SPACES))) return {};
  return loadProjectConfig(space.folder, exec, readTextFile, `${paths.appHome}/herdr-project.json`, space.machine);
}

export default class Suspension {
  constructor() {
    this.busy = new Set();
    this.failed = new Set();
    this.selection = new Map(shared(SELECTION) ?? []);
  }

  start(id, request, cx) {
    if (this.busy.has(id)) return;
    this.busy.add(id);
    cx.spawn(async (cx) => {
      try {
        const space = current(id);
        const saved = suspended()[id];
        if (request && !saved) await this.suspend(space, request);
        if (!request && saved) await this.restore(space, saved);
        this.failed.delete(id);
      } catch (error) {
        if (!request) this.failed.add(id);
        notify({
          title: request ? "Could not suspend space" : "Could not restore tabs",
          body: String(error.message ?? error), level: "error",
        });
      } finally {
        this.busy.delete(id);
        cx.notify();
      }
    });
  }

  async suspend(space, { key, until, tabs: approved }) {
    const { id } = space;
    // Omitted: suspend in place. Null: snooze indefinitely.
    if (until !== undefined && until !== null && (!Number.isFinite(until) || until <= Date.now()))
      throw new Error("The wake time has passed.");
    const before = snoozes()[key];
    const paths = await machinePaths(space.machine, exec, { home: home(), appHome: appHome() });
    const { suspend } = await configFor(space, paths);
    const tabs = checkTabs(current(id), approved);
    if (!tabs.length || tabs.length !== approved.length) throw new Error("Tabs changed. Try again.");
    // Keep the space alive even if the script stops its last dev terminal.
    const tab = await newTab(id, { name: "Suspended", mod: "pbogut-spaces", props: { suspendedSpace: id } });
    const record = { key, tab, tabs, machine: space.machine ?? null };
    try {
      if (!placeholder(current(id), tab)) throw new Error("The Suspended tab did not appear.");
      if (suspend) {
        const result = await exec("bash", [
          `${paths.appHome}/mods/pbogut-tabs/suspend.sh`, suspend.directory, suspend.script,
        ], { cwd: space.folder, on: space.machine ?? null, timeout: 600000 });
        if (result.code !== 0)
          throw new Error(result.stderr.trim() || result.stdout.trim() || `Suspend exited ${result.code}.`);
      }
      const live = current(id);
      if (!placeholder(live, tab) || (until !== undefined && before !== snoozes()[key]))
        throw new Error("The space or its snooze changed during suspension.");
      const remaining = checkTabs(live, tabs, tab);
      if (until !== undefined) setSnooze(key, until);
      else if (live.active) record.waitForLeave = true;
      saveSuspension(id, record);
      for (const original of remaining) run("tab.close", { id: original.id, confirmed: true });
    } catch (error) {
      const live = spaces().find((s) => s.id === id);
      if (!suspended()[id] && live && placeholder(live, tab)) {
        if (live.tabs.length > 1) run("tab.close", { id: tab });
        else {
          // A failing cleanup script can itself stop the last program.
          // Leave a working Restore button instead of an empty space.
          this.failed.add(id);
          saveSuspension(id, record);
        }
      }
      throw error;
    }
  }

  async restore(space, saved) {
    const { id } = space;
    const paths = await machinePaths(space.machine, exec, { home: home(), appHome: appHome() });
    const config = saved.tabs.some((item) => item.role === "dev") ? await configFor(space, paths) : {};
    for (const item of saved.tabs) {
      const live = current(id);
      // Partial restores and interruptions can leave some tabs in place.
      if (live.tabs.some((tab) => tab.id === item.id)) continue;
      const argv = item.role && commandFor(item.role, live, paths.appHome, paths.home, config.dev);
      item.id = await newTab(id, {
        name: item.role || item.name || undefined,
        folder: item.folder || undefined,
        argv: argv ? ["exec", ...argv] : undefined,
      });
      saveSuspension(id, saved);
    }
    const live = current(id);
    if (!live.tabs.some((tab) => tab.id !== saved.tab))
      throw new Error("No restored tab stayed open. Use Wake up to retry.");
    if (placeholder(live, saved.tab)) run("tab.close", { id: saved.tab });
    const selected = saved.tabs.find((item) => item.active);
    if (selected) {
      this.selection.set(id, { tab: selected.id, machine: saved.machine });
      setShared(SELECTION, [...this.selection]);
    }
    saveSuspension(id, null);
  }

  update(cx, closer) {
    const saved = suspended();
    if (!Object.keys(saved).length && !this.selection.size) return;
    const live = spaces();
    const ready = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name));
    const schedule = snoozes();
    for (const [id, record] of Object.entries(saved)) {
      if (this.busy.has(id) || closer.busy(id) || !ready.has(record.machine)) continue;
      const space = live.find((s) => s.id === id);
      if (!space) {
        saveSuspension(id, null);
        clearSnooze(record.key);
        this.failed.delete(id);
        continue;
      }
      const until = schedule[record.key];
      const scheduled = until === null || until > Date.now();
      // Suspending the current space is not a new visit. Remember this across
      // restarts, but allow a subsequent snooze to set its own wake time.
      if (record.waitForLeave && (!space.active || scheduled)) {
        delete record.waitForLeave;
        saveSuspension(id, record);
      }
      if (scheduled) {
        this.failed.delete(id);
        continue;
      }
      if (space.active && window()?.active && !record.waitForLeave && !this.failed.has(id)) {
        // The sidebar normally handles expiry, but it can be unloaded.
        clearSnooze(record.key);
        this.start(id, null, cx);
      }
    }
    // tab.select also switches spaces. Defer it on a manual background wake.
    for (const [id, { tab, machine }] of this.selection) {
      if (!ready.has(machine)) continue;
      const space = live.find((s) => s.id === id);
      if (space && !space.active && !saved[id]) continue;
      this.selection.delete(id);
      setShared(SELECTION, [...this.selection]);
      if (space?.active && !saved[id] && space.tabs.some((t) => t.id === tab)) run("tab.select", { id: tab });
    }
  }
}
