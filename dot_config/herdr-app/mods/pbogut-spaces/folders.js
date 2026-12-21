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

// Explicit children follow their originating project, even in a .bare repository
// where all checkouts are siblings. Never infer a relationship from a branch name.
export function nestWorktrees(rows, forks, projects) {
  const live = new Map(rows.filter(r => projects?.[r.w.id]).map(r => [r.w.id, r]));
  const children = new Map();
  for (const record of Object.values(forks ?? {})) {
    const child = live.get(record.space);
    if (!child || child.w.folder?.replace(/\/+$/, "") !== record.folder ||
        !child.checkout || child.checkout.identity !== record.identity) continue;
    child.worktree = record;
    const parent = live.get(record.parentSpace);
    if (!parent || parent === child || (parent.w.machine ?? null) !== (child.w.machine ?? null) ||
        parent.w.folder?.replace(/\/+$/, "") !== record.parentProject ||
        !parent.checkout || parent.checkout.identity !== record.parentIdentity ||
        parent.checkout.branch !== record.parentBranch ||
        parent.checkout.repo !== JSON.stringify([parent.w.machine ?? null, record.commonDir])) continue;
    child.parentName = parent.w.name;
    // Snoozing one space leaves the other in its original folder.
    if (parent.folder !== child.folder) continue;
    const key = JSON.stringify([parent.w.machine ?? null, record.parentIdentity, record.parentBranch]);
    child.childOf = key;
    parent.childrenKey = key;
    children.set(child.w.id, parent.w.id);
  }

  // Keep the normal Git grouping for other linked worktrees. A linked checkout
  // with children gets its own top-level row so the children stay one level deep.
  const mains = new Map();
  for (const r of rows) {
    if (r.g && !r.g.linked && !r.worktree && !mains.has(r.group)) mains.set(r.group, r.w.id);
  }
  const roots = [], groups = new Map();
  for (const r of rows) {
    const parent = r.worktree ? children.get(r.w.id)
      : r.g?.linked && !r.childrenKey && mains.get(r.group);
    if (!parent) roots.push(r);
    else {
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(r);
    }
  }
  return roots.flatMap(r => {
    const kids = groups.get(r.w.id) ?? [];
    // Keep explicit children together, ahead of any ordinary linked worktrees.
    if (r.childrenKey) kids.sort((a, b) => Number(!!b.childOf) - Number(!!a.childOf));
    return [{ ...r, tree: null }, ...kids.map((k, i) => ({ ...k, tree: i === kids.length - 1 ? "└─" : "├─" }))];
  });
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
