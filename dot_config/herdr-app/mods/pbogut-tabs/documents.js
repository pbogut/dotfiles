import { appHome, exec, machines, notify, run, setShared, shared, spaces } from "herdr";
import { adoptWorktreeKeys, bareId, equal, fields, merge, translate } from "./project-state.js";

const helper = () => `${appHome()}/mods/pbogut-tabs/documents.mjs`;
const available = on => machines().some(m => m.name === on && m.layout === "ready");

async function request(params) {
  // Linux limits each argument separately. A Core document can be 1 MiB.
  const chunks = JSON.stringify(params).match(/[\s\S]{1,24000}/gu);
  const result = await exec("node", [helper(), ...chunks]);
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Core document request failed.");
  return JSON.parse(result.stdout);
}

const entriesFor = (field, activity) => field === "activity" ? activity.records : shared(fields[field]);

function cache(on, activity) {
  const data = {};
  for (const field of Object.keys(fields)) {
    data[field] = translate(field, entriesFor(field, activity), on, null);
  }
  return data;
}

function publish(on, activity, data) {
  for (const [field, key] of Object.entries(fields)) {
    const entries = entriesFor(field, activity);
    const before = translate(field, entries, on, null);
    if (equal(before, data[field] ?? {})) continue;
    const next = { ...entries };
    for (const id of Object.keys(translate(field, before, null, on))) delete next[id];
    Object.assign(next, translate(field, data[field], null, on));
    if (field === "activity") activity.replace(next);
    else setShared(key, next);
  }
}

// Import existing clients independently. A newly connected client may reach
// the core before the one that saved the suspended tabs.
function migrate(on, local) {
  const live = spaces().filter(s => (s.machine ?? null) === on);
  const prefix = on ? `${on}/` : "";
  for (const field of ["projects", "names", "activity", "suspended"]) {
    for (const id of Object.keys(local[field])) {
      const space = live.find(s => s.id === prefix + id);
      if (!space || (field === "suspended" &&
        !space.tabs.some(t => t.id === prefix + local[field][id].tab))) delete local[field][id];
    }
  }
}

// Other clients must be able to recognize the automatic name by the time
// the corresponding layout change arrives. Only the writer sends the command.
function rename(on, before, after) {
  for (const [id, intent] of Object.entries(after ?? {})) {
    if (!intent?.to || equal(before?.[id], intent)) continue;
    const target = on ? `${on}/${id}` : id;
    const space = spaces().find(s => s.id === target && (s.machine ?? null) === on);
    if (!space || (space.named === false ? "" : space.name) !== intent.from) continue;
    if (equal(shared(fields.names)?.[target], intent))
      run("space.rename", { id: target, name: intent.to });
  }
}

export class MachineDocument {
  constructor(on, activity) {
    this.on = on;
    this.activity = activity;
    this.key = `pbogut.projects.synced:${JSON.stringify(on)}`;
    this.cancelKey = `${this.key}:cancelled`;
    // Keep the last acknowledged values to distinguish offline changes
    // from a stale cache, including after a restart.
    this.base = null;
    try {
      this.base = JSON.parse(localStorage.getItem(this.key) ?? "null");
    } catch {}
  }

  local() {
    return cache(this.on, this.activity);
  }

  // Both the save and the cleanup can lose their replies. Keep the exact
  // claim and placeholder until a read or a versioned write confirms cleanup.
  cancel(id, token, tab) {
    const pending = JSON.parse(localStorage.getItem(this.cancelKey) ?? "{}");
    pending[id] = { token, tab };
    localStorage.setItem(this.cancelKey, JSON.stringify(pending));
    this.refresh = true;
  }

  sync(refresh = false, change) {
    const write = () => this.write(refresh, change);
    const task = this.pending ? this.pending.then(write, write) : write();
    const tail = this.pending = task.finally(() => {
      if (this.pending === tail) this.pending = null;
    });
    return tail;
  }

  async write(refresh, change) {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (this.disconnected || !available(this.on)) throw new Error("Machine unavailable.");
      const cancelled = Object.entries(JSON.parse(localStorage.getItem(this.cancelKey) ?? "{}"));
      const current = refresh || cancelled.length || !this.snapshot ? await request({ on: this.on }) : this.snapshot;
      if (this.disconnected) throw new Error("Machine disconnected.");
      const core = current.value ?? {};
      if (typeof core !== "object" || Array.isArray(core))
        throw new Error("Unexpected pbogut-projects document.");
      const start = this.local();
      const local = this.base ? start : this.local();
      if (!this.base) migrate(this.on, local);
      const value = merge(this.base, local, core);
      adoptWorktreeKeys(value, spaces(), this.on);
      for (const [id, { token, tab }] of cancelled) {
        if (value.busy?.[id]?.token !== token) continue;
        if (value.suspended?.[id]?.tab === tab) delete value.suspended[id];
        value.busy = { ...value.busy };
        delete value.busy[id];
      }
      if (change) await change(value);
      let version = current.version;
      if (!equal(value, core)) {
        const reply = await request({ on: this.on, version, value });
        if (reply.conflict) {
          refresh = true;
          continue;
        }
        version = reply.version;
      }
      if (this.disconnected || !available(this.on)) throw new Error("Machine disconnected.");
      this.snapshot = { version, value };
      this.base = Object.fromEntries(Object.keys(fields).map(k => [k, value[k] ?? {}]));
      // Another mod may have changed a setting while the write was in flight.
      publish(this.on, this.activity, merge(start, this.local(), value));
      const state = JSON.stringify(this.base);
      if (localStorage.getItem(this.key) !== state) localStorage.setItem(this.key, state);
      if (cancelled.length) {
        const pending = JSON.parse(localStorage.getItem(this.cancelKey));
        for (const [id, { token }] of cancelled)
          if (pending[id]?.token === token) delete pending[id];
        localStorage.setItem(this.cancelKey, JSON.stringify(pending));
      }
      rename(this.on, core.names, value.names);
      this.reported = false;
      return;
    }
    throw new Error("Project settings kept changing. Try again.");
  }
}

export default class ProjectDocuments {
  constructor(activity) {
    this.activity = activity;
    this.documents = new Map();
  }

  watch(cx) {
    cx.spawn(async cx => {
      while (!this.closed) {
        try {
          const result = await exec("env", [
            `HERDR_APP_HOME=${appHome()}`, "node", helper(), "watch",
          ], { timeout: 260000 });
          if (result.code === 0) continue;
        } catch {}
        // The helper subscribes again after reconnecting and requests a fresh read.
        await cx.sleep(5000);
      }
    });
  }

  changed(command) {
    const [machine, version] = command.includes("@")
      ? JSON.parse(decodeURIComponent(command.slice(command.indexOf("@") + 1))) : [];
    for (const [on, doc] of this.documents) {
      if (machine === undefined) doc.refresh = true;
      else if (machine === on) doc.version = Math.max(doc.version ?? 0, version);
    }
  }

  ready(on) {
    const doc = this.documents.get(on ?? null);
    return !!doc?.snapshot && !doc.retry;
  }

  layout(on) {
    return request({ on, layout: true });
  }

  async sync(on, change) {
    const doc = this.documents.get(on);
    if (!doc) throw new Error("Project settings are unavailable.");
    await doc.sync(true, change);
    return doc.snapshot.value;
  }

  busy(space) {
    const on = space.machine ?? null;
    const id = bareId(space.id, on);
    return this.documents.get(on)?.snapshot?.value.busy?.[id]?.until > Date.now();
  }

  update(cx) {
    for (const [on, doc] of this.documents) {
      if (available(on)) continue;
      doc.disconnected = true;
      this.documents.delete(on);
    }
    for (const { name: on, layout } of machines()) {
      if (layout !== "ready") continue;
      if (!this.documents.has(on)) this.documents.set(on, new MachineDocument(on, this.activity));
      const doc = this.documents.get(on);
      // Our own doc.set event often arrives before its reply. Once that
      // request finishes, read only if Core has a newer version.
      if (doc.pending || doc.retry) continue;
      const refresh = doc.refresh || doc.version > (doc.snapshot?.version ?? 0);
      if (!refresh && doc.snapshot && equal(doc.base, doc.local())) continue;
      doc.refresh = false;
      doc.version = 0;
      cx.spawn(async cx => {
        try {
          await doc.sync(refresh);
        } catch (error) {
          doc.retry = true;
          doc.refresh = true;
          if (!doc.reported && available(on)) notify({
            title: `Cannot sync projects on ${on ?? "this computer"}`,
            body: String(error.message ?? error), level: "error",
          });
          doc.reported = true;
          await cx.sleep(10000);
          doc.retry = false;
        }
        if (!this.closed && !doc.disconnected) cx.notify();
      });
    }
  }

  // Claim the space before touching its tabs. A crashed client cannot leave
  // the worktree locked forever. Allow for the ten-minute suspend hook.
  async claim(space, waking, cx) {
    const on = space.machine ?? null;
    const id = bareId(space.id, on);
    const doc = this.documents.get(on);
    if (!doc) throw new Error("Project settings are unavailable.");
    const token = `${Date.now()}:${Math.random()}`;
    for (;;) {
      await doc.sync(true, value => {
        const owner = value.busy?.[id];
        if (owner?.until > Date.now()) {
          if (waking && owner.suspending) return;
          throw new Error("Another client is changing this space.");
        }
        value.busy = { ...value.busy, [id]: { token, suspending: !waking, until: Date.now() + 12 * 60000 } };
      });
      if (doc.snapshot.value.busy[id].token === token) break;
      // Wait for the other client's hook. Events update the cached claim;
      // read again after ten seconds even if the notification was missed.
      for (let i = 0; i < 20 && this.busy(space); i++) await cx.sleep(500);
    }
    let cancelled = false;
    const check = value => {
      if (value.busy?.[id]?.token !== token) throw new Error("Another client took over this space.");
    };
    return {
      commit: () => doc.sync(false, check),
      cancel(tab) {
        doc.cancel(id, token, bareId(tab, on));
        cancelled = true;
      },
      release: () => cancelled ? doc.sync(true) : doc.sync(false, value => {
        check(value);
        value.busy = { ...value.busy };
        delete value.busy[id];
      }),
    };
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([...this.documents.values()].map(doc => doc.sync()));
  }
}
