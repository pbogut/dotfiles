// The app qualifies IDs with the viewer's machine alias. The document always
// uses the IDs and paths the owning core sees, even inside a saved tab plan.
export const fields = {
  projects: "pbogut.projects.spaces",
  forks: "pbogut.projects.forks",
  names: "pbogut.projects.names",
  activity: "pbogut.projects.activity",
  suspended: "pbogut.spaces.suspended",
  snoozes: "pbogut.spaces.snoozes",
  keepAwake: "pbogut.projects.keep-awake",
  assignments: "pbogut.folders.assignments",
};

const byPath = new Set(["snoozes", "keepAwake", "assignments"]);
export const bareId = (id, on) => on && id.startsWith(`${on}/`) ? id.slice(on.length + 1) : id;

// Run these checks on the owning Core's document, inside each version retry.
// Space IDs can change or disappear without ending a worktree relationship.
export function parentOf(record) {
  return {
    identity: record.parentIdentity, commonDir: record.commonDir,
    branch: record.parentBranch, folder: record.parentFolder,
  };
}

export function requireParent(value, parent, space) {
  if (space && !value.projects?.[space]) throw new Error("Open the parent project before creating a child.");
  if (Object.entries(value.removals ?? {}).some(([id, job]) => job.request.folder === parent.folder &&
      value.busy?.[id]?.token === job.token && value.busy[id].until > Date.now()))
    throw new Error("The parent worktree is being removed.");
  const same = f => f.folder === parent.folder || (parent.identity && f.identity === parent.identity) ||
    (parent.commonDir && f.commonDir === parent.commonDir && f.branch === parent.branch);
  const matches = Object.values(value.forks ?? {}).filter(same);
  if (Object.values(value.pendingForks ?? {}).some(same)) throw new Error("Finish creating the parent worktree first.");
  if (!matches.length) return;
  const [record] = matches;
  if (matches.length !== 1 || record.folder !== parent.folder || record.identity !== parent.identity ||
      record.branch !== parent.branch || record.commonDir !== parent.commonDir)
    throw new Error(`The registered parent worktree or branch changed. Check ${parent.folder}.`);
  if (record.archived) throw new Error(`Reopen ${record.branch} before using it as a parent.`);
  if (record.operation) throw new Error(`Finish the pending ${record.operation.action} in ${record.branch} first.`);
  if (space && record.space !== space)
    throw new Error("Wait for this child worktree to reconnect to its project space.");
  return record;
}

export const forkRecords = value => [...Object.values(value.forks ?? {}), ...Object.values(value.pendingForks ?? {})];

export function reserveChild(value, parent, record, space) {
  requireParent(value, parent, space);
  if (forkRecords(value).some(f => f.folder === record.folder ||
      (f.commonDir === record.commonDir && f.branch === record.branch)))
    throw new Error("The child worktree list changed. That folder or branch is already reserved.");
  value.pendingForks = { ...value.pendingForks, [record.folder]: record };
}

export function blockingChildren(value, record) {
  const child = f => (record.identity && f.parentIdentity === record.identity) || f.parentFolder === record.folder;
  return [
    ...Object.values(value.forks ?? {}).filter(f => child(f) && !f.archived).map(f => f.branch),
    ...Object.values(value.pendingForks ?? {}).filter(child).map(f => `${f.branch} (pending)`),
  ];
}

export function requireLeaf(value, record) {
  const children = blockingChildren(value, record);
  if (children.length) throw new Error(`Finish these child worktrees first: ${children.join(", ")}.`);
}

// Before it learns the project marker, a viewer can snooze a space by ID.
// Adopt that deadline when the project starts using its worktree key.
export function adoptWorktreeKeys(value, live, on) {
  for (const space of live) {
    if ((space.machine ?? null) !== on || !space.folder) continue;
    const id = bareId(space.id, on);
    if (!value.projects?.[id]) continue;
    const old = JSON.stringify([null, "space", id]);
    const key = JSON.stringify([null, space.folder.replace(/\/+$/, "")]);
    for (const field of ["snoozes", "keepAwake"]) {
      const entries = value[field];
      if (!entries || !Object.hasOwn(entries, old)) continue;
      if (!Object.hasOwn(entries, key)) entries[key] = entries[old];
      delete entries[old];
    }
    if (value.suspended?.[id]?.key === old)
      value.suspended[id] = { ...value.suspended[id], key };
  }
}

// Translate one machine's entries. A viewer can have several machines with
// the same space IDs, paths and tab IDs open at once.
export function translate(field, entries, from, to) {
  const prefix = from ? `${from}/` : "";
  const id = key => (to ? `${to}/` : "") + key.slice(prefix.length);
  const path = key => {
    const [machine, ...parts] = JSON.parse(key);
    if (machine !== from) return;
    if (parts[0] === "space") parts[1] = id(parts[1]);
    return JSON.stringify([to, ...parts]);
  };
  const result = {};
  for (const [key, value] of Object.entries(entries ?? {})) {
    if (byPath.has(field)) {
      const target = path(key);
      if (target) result[target] = value;
      continue;
    }
    if (!key.startsWith(prefix) || key.slice(prefix.length).includes("/")) continue;
    if (field === "forks") {
      result[id(key)] = { ...value, parentSpace: id(value.parentSpace) };
      if (value.space) result[id(key)].space = id(value.space);
    } else if (field === "suspended") {
      result[id(key)] = {
        ...value, machine: to, key: path(value.key), tab: id(value.tab),
        tabs: value.tabs.map(tab => ({ ...tab, id: id(tab.id), panes: tab.panes.map(id) })),
      };
    } else if (field === "activity") result[id(key)] = { ...value, machine: to };
    else result[id(key)] = value;
  }
  return result;
}

// Core can serialize object keys in a different order than the app.
export function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
}

// Apply only the entries changed since the last sync. A first import can
// fill missing entries, but must never overwrite another client's settings.
export function merge(base, local, core) {
  const result = { ...core };
  for (const field of Object.keys(fields)) {
    const before = base?.[field] ?? {}, current = local[field] ?? {};
    const next = { ...core[field] };
    for (const key of new Set([...Object.keys(before), ...Object.keys(current)])) {
      const value = current[key];
      if (equal(value, before[key])) continue;
      if (field === "activity" && value) {
        if (next[key]?.lastUsed >= value.lastUsed) continue;
      } else if (!equal(next[key], before[key])) {
        // An explicit new deadline beats a concurrent expiry of the old one.
        if (!(field === "snoozes" && Number.isFinite(before[key]) &&
          (next[key] === "returned" || next[key] === undefined) &&
          (value === null || Number.isFinite(value)))) continue;
      }
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    if (Object.keys(next).length || core[field]) result[field] = next;
  }
  return result;
}
