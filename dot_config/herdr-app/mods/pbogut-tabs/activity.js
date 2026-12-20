import { agents, focused, machines, shared, window } from "herdr";
import { isProject, PROJECT_SPACES } from "./project.js";
import { suspended } from "./snooze-state.js";

const STORAGE = "pbogut.projects.activity";

export default class ProjectActivity {
  constructor() {
    this.working = new Map();
    try {
      this.records = JSON.parse(localStorage.getItem(STORAGE));
    } catch {}
    if (!this.records || typeof this.records !== "object" || Array.isArray(this.records))
      this.records = {};
  }

  record(id, at, reason) {
    const entry = this.records[id];
    if (!entry || entry.lastUsed >= at) return;
    entry.lastUsed = at;
    entry.reason = reason;
    this.changed = true;
  }

  // Measure on departure. Passing through a space doesn't start a timer or write to disk.
  leave(now) {
    if (this.visit && now - this.visit.start >= 30000)
      this.record(this.visit.id, now, "focus");
    this.visit = null;
  }

  save() {
    if (!this.changed) return;
    localStorage.setItem(STORAGE, JSON.stringify(this.records));
    this.changed = false;
  }

  update(spaces, busy) {
    const now = Date.now();
    const ready = new Set(machines().filter(m => m.layout === "ready").map(m => m.name));
    const marked = shared(PROJECT_SPACES), asleep = suspended();
    const projects = new Set();
    let active;
    for (const space of spaces) {
      const { id, machine = null } = space;
      if (!ready.has(machine) || !isProject(space, marked) || asleep[id]) continue;
      projects.add(id);
      if (!Number.isFinite(this.records[id]?.lastUsed)) {
        this.records[id] = { machine, lastUsed: now, reason: "first-seen" };
        this.changed = true;
      }
      if (space.active && window()?.active && !busy(id)) active = space;
    }
    // Missing spaces on an offline machine may still be open.
    for (const [id, entry] of Object.entries(this.records)) {
      if (projects.has(id) || !ready.has(entry?.machine ?? null)) continue;
      delete this.records[id];
      this.changed = true;
    }

    if (this.visit?.id !== active?.id) this.leave(now);
    if (active) {
      const tab = active.tabs.find(t => t.active)?.id;
      const focus = focused();
      const pane = focus?.space === active.id && focus.tab === tab ? focus.pane : null;
      const prev = this.visit;
      if (prev?.tab && tab && prev.tab !== tab) this.record(active.id, now, "tab");
      else if (prev?.pane && pane && prev.pane !== pane) this.record(active.id, now, "pane");
      this.visit = { id: active.id, start: prev?.start ?? now, tab, pane };
    }

    // A second agent can start even while the space's overall status stays blocked.
    const working = new Map();
    for (const agent of agents()) {
      if (!projects.has(agent.space) || agent.status !== "working") continue;
      working.set(agent.address, agent.since);
      if (!this.working.has(agent.address) || this.working.get(agent.address) !== agent.since)
        this.record(agent.space, Math.min(now, agent.since ?? now), "agent");
    }
    this.working = working;
    this.save();
  }
}
