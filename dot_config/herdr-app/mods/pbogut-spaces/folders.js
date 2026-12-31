// Absolute rules match a directory and its descendants. Relative rules match a
// sequence of directory components anywhere, independent of a machine's home.
export const DEFAULT_FOLDERS = { folders: ["work", "personal"], fallback: "other", rules: [] };
export const SNOOZED = "snoozed";
export const folderNames = (config) => [...config.folders, config.fallback, SNOOZED];
export const ASSIGNMENTS = "pbogut.folders.assignments";
export const assignmentKey = (machine, directory) =>
  directory ? JSON.stringify([machine ?? null, directory.replace(/\/+$/, "")]) : null;
export const spaceAssignmentKey = (machine, id) => JSON.stringify([machine ?? null, "space", id]);

export function parseFolders(text) {
  if (text === null) return DEFAULT_FOLDERS;
  const config = JSON.parse(text);
  const name = (value) => typeof value === "string" && value.trim() === value && value.length > 0;
  if (
    !config ||
    !Array.isArray(config.folders) ||
    !config.folders.every(name) ||
    !name(config.fallback)
  ) {
    throw new Error("Expected folders as names and a fallback folder name.");
  }
  const names = [...config.folders, config.fallback];
  if (names.includes(SNOOZED)) throw new Error(`"${SNOOZED}" is reserved for snoozed spaces.`);
  if (new Set(names).size !== names.length) throw new Error("Folder names must be unique.");
  if (
    !Array.isArray(config.rules) ||
    !config.rules.every(
      (rule) =>
        rule &&
        name(rule.path) &&
        rule.path !== "/" &&
        !rule.path.includes("//") &&
        names.includes(rule.folder) &&
        !rule.path
          .split("/")
          .some((part) => part === "." || part === ".." || part === "~" || part.includes("*")),
    )
  ) {
    throw new Error(
      "Each rule needs a directory path and a configured folder. Use paths without ~, wildcards or dot segments.",
    );
  }
  return {
    ...config,
    rules: config.rules.map((rule) => ({ ...rule, path: rule.path.replace(/\/+$/, "") })),
  };
}

export function matchFolder(root, config) {
  const path = (root || "").replace(/\/+$/, "");
  let best;
  for (const rule of config.rules) {
    const matches = rule.path.startsWith("/")
      ? path === rule.path || path.startsWith(`${rule.path}/`)
      : `/${path}/`.includes(`/${rule.path}/`);
    if (matches && (!best || rule.path.length > best.path.length)) best = rule;
  }
  return best?.folder ?? config.fallback;
}

// Creation saves the verified checkout before space.new returns its ID.
// Only preview a unique, newly marked project on the parent's machine.
// An ordinary shell at the same path can arrive before the project marker.
function matchChildren(rows, live, forks) {
  const records = new Map();
  const opening = rows.filter(r => r.opening && r.w.folder);
  for (const record of Object.values(forks ?? {})) {
    if (record.space) {
      records.set(record.space, record);
      if (!live.has(record.space)) {
        const row = opening.find(r => r.w.id === record.space);
        if (row) row.waiting = record;
      }
      continue;
    }
    const parent = live.get(record.parentSpace);
    if (!parent || !opening.length) continue;
    const matches = ({ w }) => (w.machine ?? null) === (parent.w.machine ?? null) &&
      w.folder?.replace(/\/+$/, "") === record.folder;
    const candidates = opening.filter(matches);
    if (!candidates.length) continue;
    const marked = rows.filter(r => live.has(r.w.id) && matches(r));
    if (!marked.length) {
      for (const row of candidates) row.waiting = record;
    }
    if (marked.length === 1 && marked[0].opening) records.set(marked[0].w.id, record);
  }
  return records;
}

// Undefined means Git is still loading. Null is a failed lookup.
function compatibleCheckout(checkout, repo, identity) {
  return checkout === undefined || (checkout !== null && checkout.repo === repo &&
    (checkout.identity === undefined || checkout.identity === identity));
}

// Explicit children follow their originating project, even in a .bare repository
// where all checkouts are siblings. Never infer a relationship from a branch name.
export function nestWorktrees(rows, forks, projects) {
  const live = new Map(rows.filter(r => projects?.[r.w.id]).map(r => [r.w.id, r]));
  const children = new Map();
  const records = matchChildren(rows, live, forks);
  const names = new Map();
  for (const [id, record] of records) {
    const child = live.get(id);
    const parent = live.get(record.parentSpace);
    const sameFolder = child && child.w.folder?.replace(/\/+$/, "") === record.folder;
    if (record.space && sameFolder && child.checkout?.identity && child.checkout.identity === record.identity)
      child.worktree = record;
    if (!parent || parent === child || (child && (parent.w.machine ?? null) !== (child.w.machine ?? null)) ||
        parent.w.folder?.replace(/\/+$/, "") !== record.parentProject) continue;
    const repo = JSON.stringify([parent.w.machine ?? null, record.commonDir]);
    if (!compatibleCheckout(parent.checkout, repo, record.parentIdentity) ||
        (parent.checkout && parent.checkout.branch !== record.parentBranch)) continue;
    if (sameFolder && child.opening && compatibleCheckout(child.checkout, repo, record.identity)) {
      const resolvingFolder = child.folderPending || parent.folderPending;
      if (!record.space || !child.checkout?.identity || !parent.checkout?.identity || resolvingFolder)
        child.pendingLink = record;
      if (!child.expired) {
        child.worktree = record;
        if (resolvingFolder && child.folder !== SNOOZED && parent.folder !== SNOOZED) child.folder = parent.folder;
      }
    }
    if (!parent.checkout?.identity && !(child?.pendingLink && !child.expired)) continue;
    names.set(record, parent.w.name);
    // Snoozing one space leaves the other in its original folder.
    if (!child?.worktree || parent.folder !== child.folder) continue;
    const key = JSON.stringify([parent.w.machine ?? null, record.parentIdentity, record.parentBranch]);
    child.childOf = key;
    parent.childrenKey = key;
    children.set(child.w.id, parent.w.id);
  }

  // Sibling order comes from native positions. While one child is unresolved,
  // moving another past its slot would change that order on confirmation.
  const pendingParents = new Set();
  for (const r of rows) {
    const pending = r.waiting || r.pendingLink;
    if (pending) pendingParents.add(pending.parentSpace);
  }
  if (pendingParents.size) {
    for (const r of rows) {
      const record = r.waiting || records.get(r.w.id);
      if (record && pendingParents.has(record.parentSpace)) r.holdOrder = true;
    }
  }

  // Follow saved links for search even across closed and snoozed spaces.
  function searchText(record) {
    const seen = new Set(), terms = new Set();
    while (record && !seen.has(record)) {
      seen.add(record);
      for (const term of [record.name, record.branch, names.get(record), record.parentBranch, record.parentFolder])
        if (term) terms.add(term);
      const parent = records.get(record.parentSpace);
      if (!parent || parent.identity !== record.parentIdentity || parent.branch !== record.parentBranch ||
          parent.commonDir !== record.commonDir || parent.folder !== record.parentFolder) break;
      record = parent;
    }
    return [...terms].join(" ");
  }

  // Only independent project roots count. A child waiting to reconnect to
  // its parent must not turn a single worktree into a project group.
  const first = new Map();
  for (const r of live.values()) {
    if (!r.checkout?.repo || records.get(r.w.id)?.space || r.worktree) continue;
    const key = JSON.stringify(["project", r.checkout.repo, r.folder]);
    if (!first.has(key)) first.set(key, r);
    else first.get(key).project = r.project = key;
  }

  // Outside a project group keep the usual primary/linked checkout layout.
  const mains = new Map();
  for (const r of rows) {
    if (r.g && !r.g.linked && !r.worktree && !r.project && !mains.has(r.group)) mains.set(r.group, r.w.id);
  }
  const roots = new Map(), groups = new Map();
  for (const r of rows) {
    const parent = r.worktree ? children.get(r.w.id)
      : r.g?.linked && !r.project && !r.childrenKey && mains.get(r.group);
    if (parent) {
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(r);
    } else {
      // Map insertion order puts each project at its first root.
      const key = r.project ?? r.w.id;
      if (!roots.has(key)) roots.set(key, []);
      roots.get(key).push(r);
    }
  }
  const ordered = [], seen = new Set();
  function visit(r, project = null, ancestors = [], tree = null, parentSpaceId = null) {
    if (seen.has(r.w.id)) return;
    seen.add(r.w.id);
    ordered.push({ ...r, project, tree, ancestors, parentSpaceId, registered: records.has(r.w.id),
      worktreeSearchText: r.worktree && searchText(r.worktree) });
    const kids = groups.get(r.w.id) ?? [];
    if (r.childrenKey) kids.sort((a, b) => Number(!!b.childOf) - Number(!!a.childOf));
    kids.forEach((kid, i) => visit(kid, project, kid.childOf ? [...ancestors, kid.childOf] : [],
      i === kids.length - 1 ? "└─" : "├─", r.w.id));
  }
  for (const peers of roots.values()) for (const root of peers) visit(root, root.project);
  // Keep every row reachable even if a damaged document contains a cycle.
  for (const row of rows) visit(row);
  return ordered;
}

// Keep native space indexes in the same order as the foldered sidebar. Retain
// order inside each folder, including the worktree rows already nested together.
export function orderFolders(rows, config) {
  const machines = [...new Set(rows.map((row) => row.w.machine ?? null))];
  return machines.flatMap((machine) => {
    const mine = rows.filter((row) => (row.w.machine ?? null) === machine);
    return folderNames(config).flatMap((folder) => mine.filter((row) => row.folder === folder));
  });
}
