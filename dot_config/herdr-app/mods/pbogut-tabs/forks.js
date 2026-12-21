import { appHome, exec, home, openOverlay, run, setShared, shared, spaces } from "herdr";
import { folderKey, isProject, machinePaths } from "./project.js";
import { bareId, fields } from "./project-state.js";

const changed = "The child worktree list changed. Reopen New child worktree to check the destination.";
const records = value => [...Object.values(value.forks ?? {}), ...Object.values(value.pendingForks ?? {})];

export async function handleFork(command, documents) {
  const [action, payload] = command.split("@");
  const request = action === "create-child-worktree" ? JSON.parse(decodeURIComponent(payload)) : null;
  const target = request?.space ?? payload;
  const space = spaces().find(s => target === undefined ? s.active : s.id === target);
  if (!space?.folder || !isProject(space, shared(fields.projects)))
    throw new Error("Open a Git project to create a child worktree.");
  const on = space.machine ?? null;
  const paths = await machinePaths(on, exec, { home: home(), appHome: appHome() });
  const helper = async (...args) => {
    const result = await exec(`${paths.home}/.scripts/herdr-app-child-worktree`, args, {
      cwd: space.folder, on, timeout: 600_000,
    });
    if (result.code !== 0) throw new Error(result.stderr.trim() || "Child worktree helper failed.");
    return JSON.parse(result.stdout);
  };
  const parent = request ? request.parent : await helper("inspect");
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
    existing = await helper("prepare", JSON.stringify({ parent, name }));
    // Reserve the destination on the owning Core before Git can change it.
    // A competing client may have won since the preview or during a version retry.
    await documents.sync(on, value => {
      if (records(value).some(f => f.folder === existing.folder)) throw new Error(changed);
      value.pendingForks = { ...value.pendingForks, [existing.folder]: existing };
    });
  }
  const fork = await helper("create", JSON.stringify({ parent, name, existing }));
  const key = on ? `${on}/${fork.id}` : fork.id;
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
  const project = { machine: on, folder: fork.folder, label: fork.branch, fork: key, parentSpace: space.id };
  run(`pbogut-tabs.project@${encodeURIComponent(JSON.stringify(project))}`);
}

// Only link a verified launch to the exact project chosen by the controller.
export function attachFork(project, space) {
  const records = shared(fields.forks);
  const record = records?.[project.fork];
  if (!record || !project.parentSpace || record.folder !== folderKey(space.folder)) return;
  if (record.space === space.id && record.parentSpace === project.parentSpace) return;
  setShared(fields.forks, {
    ...records,
    [project.fork]: { ...record, space: space.id, parentSpace: project.parentSpace },
  });
}
