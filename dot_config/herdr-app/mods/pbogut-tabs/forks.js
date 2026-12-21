import { appHome, exec, home, openOverlay, run, shared, spaces } from "herdr";
import { folderKey, isProject, machinePaths } from "./project.js";
import { bareId, fields, translate } from "./project-state.js";

const changed = "The child worktree list changed. Reopen New child worktree to check the destination.";
const records = value => [...Object.values(value.forks ?? {}), ...Object.values(value.pendingForks ?? {})];
const openProject = project => run(`pbogut-tabs.project@${encodeURIComponent(JSON.stringify(project))}`);

async function helper(paths, on, cwd, ...args) {
  const result = await exec(`${paths.home}/.scripts/herdr-app-child-worktree`, args, {
    cwd, on, timeout: 600_000,
  });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Child worktree helper failed.");
  return JSON.parse(result.stdout);
}

function parentOf(record) {
  return {
    identity: record.parentIdentity, commonDir: record.commonDir,
    branch: record.parentBranch, folder: record.parentFolder,
  };
}

function sameCheckout(record, checkout) {
  return record.identity === checkout.identity && record.commonDir === checkout.commonDir &&
    record.folder === checkout.folder;
}

async function checkParent(record, paths, on) {
  const checkout = await helper(paths, on, record.parentProject, "inspect");
  if (!sameCheckout(parentOf(record), checkout) || checkout.branch !== record.parentBranch)
    throw new Error(`The parent worktree changed. Check ${record.parentBranch} at ${record.parentFolder}.`);
}

// A queued project can change while other requests finish or space.new is in flight.
export async function verifyParent(project, paths, documents) {
  const on = project.machine ?? null;
  const value = await documents.sync(on);
  const record = value.forks?.[project.parentOf];
  if (!paths || !record || record.parentProject !== project.folder)
    throw new Error("The parent worktree link changed. Try Go to parent again.");
  await checkParent(record, paths, on);
}

export async function goToParent(space, documents) {
  if (!space?.folder || !isProject(space, shared(fields.projects)))
    throw new Error("Select a child worktree.");
  const on = space.machine ?? null;
  const value = await documents.sync(on);
  const folder = folderKey(space.folder);
  const id = bareId(space.id, on);
  let record = Object.values(value.forks ?? {}).find(f => f.folder === folder);
  if (!record) throw new Error("Select a child worktree.");
  const paths = await machinePaths(on, exec, { home: home(), appHome: appHome() });
  // The user can navigate before the background retry sees the new layout.
  if (record.space !== id) {
    if (await attachWorktree(space, paths, documents) === "retry")
      throw new Error("Waiting for the child worktree layout. Try Go to parent again.");
    record = (await documents.sync(on)).forks?.[record.id];
    if (record?.space !== id || record.folder !== folder)
      throw new Error(`Could not verify the child worktree at ${folder}.`);
  }
  if (await helper(paths, on, record.folder, "identity") !== record.identity)
    throw new Error(`The child worktree changed. Check ${record.folder}.`);
  await checkParent(record, paths, on);
  const parent = spaces().find(s => (s.machine ?? null) === on && bareId(s.id, on) === record.parentSpace &&
    folderKey(s.folder) === record.parentProject && isProject(s, shared(fields.projects)));
  if (parent) run("space.select", { id: parent.id });
  else openProject({ machine: on, folder: record.parentProject, label: record.parentBranch, parentOf: record.id });
}

export async function handleFork(command, documents) {
  const [action, payload] = command.split("@");
  const request = action === "create-child-worktree" ? JSON.parse(decodeURIComponent(payload)) : null;
  const target = request?.space ?? payload;
  const space = spaces().find(s => target === undefined ? s.active : s.id === target);
  if (!space?.folder || !isProject(space, shared(fields.projects)))
    throw new Error("Open a Git project to create a child worktree.");
  const on = space.machine ?? null;
  const paths = await machinePaths(on, exec, { home: home(), appHome: appHome() });
  const git = (...args) => helper(paths, on, space.folder, ...args);
  const parent = request ? request.parent : await git("inspect");
  const known = records(await documents.sync(on));
  if ((request && request.machine !== on) ||
      !spaces().some(s => s.id === space.id && s.folder === space.folder && (s.machine ?? null) === on &&
        isProject(s, shared(fields.projects))))
    throw new Error("The project closed or moved.");
  if (known.some(f => f.folder === parent.folder || f.identity === parent.identity))
    throw new Error("Create additional child worktrees from the parent worktree.");
  if (!request) {
    const children = known.filter(f => f.parentIdentity === parent.identity && f.parentBranch === parent.branch)
      .map(({ id, name, identity, baseCommit }) => ({ id, name, pending: identity ? null : baseCommit }));
    openOverlay({
      mod: "pbogut-projects", kind: "dialog", width: 660, height: 320,
      props: { fork: { space: space.id, machine: on, parent }, children },
    });
    return;
  }

  const name = request.name;
  let existing = known.find(f => f.folder === parent.prefix + name);
  if (existing?.id !== request.reopen) throw new Error(changed);
  if (!existing) {
    existing = await git("prepare", JSON.stringify({ parent, name }));
    // Reserve the destination on the owning Core before Git can change it.
    // A competing client may have won since the preview or during a version retry.
    await documents.sync(on, value => {
      if (records(value).some(f => f.folder === existing.folder)) throw new Error(changed);
      value.pendingForks = { ...value.pendingForks, [existing.folder]: existing };
    });
  }
  const fork = await git("create", JSON.stringify({ parent, name, existing }));
  if (!existing.identity) {
    await documents.sync(on, value => {
      if (value.pendingForks?.[fork.folder]?.id !== fork.id || !fork.identity) throw new Error(changed);
      value.pendingForks = { ...value.pendingForks };
      delete value.pendingForks[fork.folder];
      value.forks = {
        ...value.forks,
        [fork.id]: { ...fork, parentProject: folderKey(space.folder), parentSpace: bareId(space.id, on) },
      };
    });
  }
  openProject({ machine: on, folder: fork.folder, label: fork.branch });
}

// A restart or disconnect can interrupt inspection after the controller marks
// a new project space. Recover only unambiguous, marked projects on that Core.
export function unlinkedProjects(on) {
  const known = Object.values(translate("forks", shared(fields.forks), on, null));
  if (!known.length) return [];
  const marked = shared(fields.projects);
  const live = spaces().filter(s => (s.machine ?? null) === on && s.folder && isProject(s, marked));
  const missing = new Set();
  for (const record of known) {
    for (const [folder, id] of [[record.folder, record.space], [record.parentProject, record.parentSpace]]) {
      const candidates = live.filter(s => folderKey(s.folder) === folder);
      if (candidates.length === 1 && bareId(candidates[0].id, on) !== id) missing.add(candidates[0]);
    }
  }
  return missing;
}

// Retry only while the local project is still unique and its Core documents
// disagree. A replacement checkout must never inherit an old relationship.
export async function attachWorktree(space, paths, documents) {
  const on = space.machine ?? null;
  const folder = folderKey(space.folder);
  const id = bareId(space.id, on);
  const needsLink = f => (f.folder === folder && f.space !== id) ||
    (f.parentProject === folder && f.parentSpace !== id);
  if (documents.ready(on) && !Object.values(translate("forks", shared(fields.forks), on, null)).some(needsLink)) return;

  // Use fresh IDs for the comparison below. A peer can open and close a
  // project before this viewer receives its document update.
  const before = await documents.sync(on);
  if (!Object.values(before.forks ?? {}).some(needsLink)) return;
  const unique = (list, machine, marked) => {
    const candidates = list.filter(s => (s.machine ?? null) === machine && s.folder &&
      folderKey(s.folder) === folder && marked?.[bareId(s.id, machine)] === true);
    return candidates.length === 1 && bareId(candidates[0].id, machine) === id;
  };
  if (!unique(spaces(), on, before.projects)) return;
  const layout = await documents.layout(on);
  if (!unique(layout, null, before.projects)) return "retry";
  paths ??= await machinePaths(on, exec, { home: home(), appHome: appHome() });
  const checkout = await helper(paths, on, folder, "inspect");
  let retry;
  await documents.sync(on, value => {
    retry = false;
    if (!unique(spaces(), on, value.projects)) return;
    if (!unique(layout, null, value.projects)) {
      retry = true;
      return;
    }
    for (const [key, record] of Object.entries(value.forks ?? {})) {
      if (!needsLink(record)) continue;
      // Space IDs follow the physical checkouts. Switching branches must
      // never change the recorded child branch or its return target.
      const child = record.folder === folder;
      if (!sameCheckout(child ? record : parentOf(record), checkout)) continue;
      const field = child ? "space" : "parentSpace";
      if (before.forks[key]?.[field] !== record[field]) retry = true;
      else value.forks[key] = { ...record, [field]: id };
    }
  });
  if (retry) return "retry";
}
