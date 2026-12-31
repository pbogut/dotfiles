import {
  appHome, exec, home, machines, notify, panes, readTextFile, run, setShared, shared, spaces, terminals, window,
} from "herdr";
import { isProject, loadProjectConfig, machinePaths, PROJECT_SPACES } from "./project.js";
import { commandFor } from "./roles.js";
import { editorsClean } from "./idle.js";
import { bareId } from "./project-state.js";
import { RETURNED, clearSnooze, saveSuspension, setSnooze, snoozes, suspended, tabPlan } from "./snooze-state.js";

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

// Never close a tab or split that appeared after confirmation.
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
  constructor(documents, activity) {
    this.documents = documents;
    this.activity = activity;
    this.busy = new Map();
    this.missing = new Set();
    this.selection = new Map(shared(SELECTION) ?? []);
  }

  start(id, request, cx, idle, background = false) {
    const active = this.busy.get(id);
    if (active) {
      // The placeholder offers Wake up while the hook is still stopping services.
      if (!request) {
        active.background = active.wake ? active.background && background : background;
        active.wake = true;
      }
      return;
    }
    const job = { wake: false, restoring: !request, idle };
    this.busy.set(id, job);
    cx.spawn(async (cx) => {
      try {
        const claim = await this.documents.claim(current(id), !request, cx);
        try {
          const space = current(id);
          const saved = suspended()[id];
          if (request && !saved) await this.suspend(space, request, cx, idle, claim);
          if (!request && saved) await this.restore(space, saved, claim, cx, background);
        } finally {
          await claim.release();
        }
      } catch (error) {
        notify({
          title: request ? "Could not suspend space" : "Could not restore tabs",
          body: String(error.message ?? error), level: "error",
        });
      } finally {
        this.busy.delete(id);
        if (request && job.wake) this.start(id, null, cx, undefined, job.background);
        cx.notify();
      }
    });
  }

  async suspend(space, { key, until, tabs: approved }, cx, idle, claim) {
    const { id } = space;
    // Omitted: suspend in place. Null: snooze indefinitely.
    if (until !== undefined && until !== null && (!Number.isFinite(until) || until <= Date.now()))
      throw new Error("The snooze deadline has passed.");
    // A tab can disappear during setup while its terminal is still stopping.
    const ids = new Set(space.tabs.map((t) => t.id));
    const addresses = new Set(panes().filter((p) => ids.has(p.tab) && p.terminal).map((p) => p.terminal));
    const before = snoozes()[key];
    const paths = await machinePaths(space.machine, exec, { home: home(), appHome: appHome() });
    const { suspend } = await configFor(space, paths);
    const ready = current(id);
    if (idle && !idle.valid(ready)) return;
    const tabs = checkTabs(ready, approved);
    if (!tabs.length || tabs.length !== approved.length) throw new Error("Tabs changed. Try again.");
    const child = Object.values(shared("pbogut.projects.forks") ?? {}).find(f => f.space === id);
    if (child) {
      for (const item of tabs) {
        const job = item.name === "oc-task" ? child.assignment : item.name === "oc-integrate" ? child.integration : null;
        if (!job?.session) continue;
        const live = panes().filter(p => p.tab === item.id).map(p => p.terminal);
        if (terminals().some(t => live.includes(t.address) && t.state === "live" &&
            t.labels?.["pbogut.oc.session"] === job.session)) {
          item.childSession = job.session;
          item.folder = space.folder;
        }
      }
    }
    // Keep the space alive when its last terminal closes.
    const bare = bareId(id, space.machine);
    const tab = await newTab(id, { name: "Suspended", mod: "pbogut-spaces", props: { suspendedSpace: bare } });
    const record = { key, tab, tabs, machine: space.machine ?? null };
    let closing = false;
    try {
      // Another device must be able to recover the plan before any terminal exits.
      saveSuspension(id, record);
      await claim.commit();
      if (suspended()[id]?.tab !== tab) throw new Error("The saved tabs changed.");
      // Make the editor check the last async operation before closing programs.
      if (idle && !(await editorsClean(space, paths.appHome, idle.editors))) return;
      const live = current(id);
      if (!placeholder(live, tab) || (until !== undefined && before !== snoozes()[key]))
        throw new Error("The space or its snooze changed during suspension.");
      if (idle && !idle.valid(live, tab)) return;
      const remaining = checkTabs(live, tabs, tab);
      if (until !== undefined) setSnooze(key, until);
      closing = true;
      for (const original of remaining) run("tab.close", { id: original.id, confirmed: true });
    } finally {
      const live = spaces().find((s) => s.id === id);
      if (!closing && live && (live.tabs.length > 1 || !placeholder(live, tab))) {
        claim.cancel(tab);
        if (suspended()[id]?.tab === tab) saveSuspension(id, null);
        if (placeholder(live, tab)) run("tab.close", { id: tab });
      }
    }

    if (!suspend) {
      // Keep the claim until another client's Wake up can safely recreate
      // the original tabs, even when there is no hook to wait for.
      await this.waitForClose(id, ids, new Set(), cx);
      return;
    }

    try {
      await this.waitForClose(id, ids, addresses, cx);
      const live = current(id);
      if (live.tabs.length !== 1 || !placeholder(live, tab))
        throw new Error("The space changed before the suspend hook could run.");
      const result = await exec("bash", [
        `${paths.appHome}/mods/pbogut-tabs/suspend.sh`, suspend.directory, suspend.script,
      ], { cwd: space.folder, on: space.machine ?? null, timeout: 600000 });
      if (result.code !== 0)
        throw new Error(result.stderr.trim() || result.stdout.trim() || `Suspend exited ${result.code}.`);
    } catch (error) {
      notify({ title: "Suspend hook failed", body: String(error.message ?? error), level: "error" });
    }
  }

  // tab.close queues a request. The layout and the core can update separately.
  async waitForClose(id, ids, addresses, cx) {
    const job = this.busy.get(id);
    let timer;
    try {
      await new Promise((resolve, reject) => {
        job.closing = { ids, addresses, resolve };
        timer = cx.timer.after(15000, () => reject(new Error("Timed out waiting for tabs and terminals to close.")));
        cx.notify();
      });
    } finally {
      delete job.closing;
      timer.cancel();
    }
  }

  async restore(space, saved, claim, cx, background) {
    const { id } = space;
    const paths = await machinePaths(space.machine, exec, { home: home(), appHome: appHome() });
    const config = saved.tabs.some((item) => item.role === "dev") ? await configFor(space, paths) : {};
    for (const item of saved.tabs) {
      const live = current(id);
      // Partial restores and interruptions can leave some tabs in place.
      if (live.tabs.some((tab) => tab.id === item.id)) continue;
      // Reattach only. The original task must never be submitted on wake.
      const argv = /^ses_[0-9a-f-]{36}$/.test(item.childSession)
        ? ["env", "-u", "HERDR_ENV", "opencode", "--session", item.childSession]
        : item.role && commandFor(item.role, live, paths.appHome, paths.home, config.dev);
      item.id = await newTab(id, {
        name: item.role || item.name || undefined,
        folder: item.folder || undefined,
        argv: argv ? ["exec", ...argv] : undefined,
      });
      saveSuspension(id, saved);
      await claim.commit();
    }
    const live = current(id);
    if (!live.tabs.some((tab) => tab.id !== saved.tab))
      throw new Error("No restored tab stayed open. Use Wake up to retry.");
    if (placeholder(live, saved.tab)) {
      run("tab.close", { id: saved.tab });
      // Other clients resume sorting when the snapshot disappears. Keep it
      // until the layout confirms the close, so a failed close is retryable.
      await this.waitForClose(id, new Set([saved.tab]), new Set(), cx);
      current(id);
    }
    const selected = saved.tabs.find((item) => item.active);
    if (selected && !background) {
      this.selection.set(id, { tab: selected.id, machine: saved.machine });
      setShared(SELECTION, [...this.selection]);
    }
    // A queued wake can finish before either client has dropped the previous
    // idle timestamp. Publish the new one along with the completed restore.
    if (isProject(space, shared(PROJECT_SPACES))) this.activity.wake(space);
    saveSuspension(id, null);
  }

  update(closer, cx) {
    const saved = suspended();
    if (!Object.keys(saved).length && !this.selection.size && !this.busy.size) return;
    const live = spaces();
    for (const [id, { closing, idle }] of this.busy) {
      const space = live.find((s) => s.id === id);
      if (idle && space?.active) idle.cancelled = true;
      if (!closing) continue;
      if (space?.tabs.some((t) => closing.ids.has(t.id))) continue;
      if (terminals().some((t) => t.state === "live" && closing.addresses.has(t.address))) continue;
      closing.resolve();
    }
    const ready = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name));
    const schedule = snoozes();
    for (const [id, record] of Object.entries(saved)) {
      if (this.busy.has(id) || closer.busy(id) || !ready.has(record.machine)) continue;
      const space = live.find((s) => s.id === id);
      if (!space) {
        // A remote layout can briefly omit the whole space while replacing
        // its last terminal with the placeholder. Recheck before deleting
        // another client's recovery plan and snooze.
        const machine = record.machine;
        if (this.missing.has(id) || this.documents.busy({ id, machine })) continue;
        this.missing.add(id);
        cx.timer.after(2000, (cx) => {
          this.missing.delete(id);
          if (spaces().some(s => s.id === id) || suspended()[id]?.tab !== record.tab ||
              !this.documents.ready(machine) || this.documents.busy({ id, machine }) ||
              !machines().some(m => m.name === machine && m.layout === "ready") ||
              this.busy.has(id) || closer.busy(id)) return;
          saveSuspension(id, null);
          clearSnooze(record.key);
          cx.notify();
        });
        continue;
      }
      // Viewing a returned space clears its bell even with the sidebar hidden.
      const until = schedule[record.key];
      const returned = until === RETURNED || (Number.isFinite(until) && until <= Date.now());
      if (returned && space.active && window()?.active) clearSnooze(record.key);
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
