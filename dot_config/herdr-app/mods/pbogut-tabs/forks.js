import { appHome, exec, home, openOverlay, run, shared, spaces, terminals } from "herdr";
import { folderKey, isProject, machinePaths } from "./project.js";
import { bareId, fields, forkRecords, parentOf, requireLeaf, requireParent, reserveChild, translate } from "./project-state.js";

const changed = "The child worktree list changed. Reopen New child worktree to check the destination.";
const openProject = project => run(`pbogut-tabs.project@${encodeURIComponent(JSON.stringify(project))}`);

async function helper(paths, on, cwd, ...args) {
  const result = await exec(`${paths.home}/.scripts/herdr-app-child-worktree`, args, {
    cwd, on, timeout: 600_000,
  });
  if (result.code !== 0) throw new Error(result.stderr.trim() || "Child worktree helper failed.");
  return JSON.parse(result.stdout);
}

function sameCheckout(record, checkout) {
  return record.identity === checkout.identity && record.commonDir === checkout.commonDir &&
    record.folder === checkout.folder;
}

async function checkParent(record, paths, on) {
  const checkout = await helper(paths, on, record.parentProject, "inspect");
  if (!sameCheckout(parentOf(record), checkout) || checkout.branch !== record.parentBranch)
    throw new Error(`The parent worktree changed. Check ${record.parentBranch} at ${record.parentFolder}.`);
  return checkout;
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

async function resolveParent(space, documents) {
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
      throw new Error("Waiting for the child worktree layout. Try again.");
    record = (await documents.sync(on)).forks?.[record.id];
    if (record?.space !== id || record.folder !== folder)
      throw new Error(`Could not verify the child worktree at ${folder}.`);
  }
  if (await helper(paths, on, record.folder, "identity") !== record.identity)
    throw new Error(`The child worktree changed. Check ${record.folder}.`);
  const checkout = await checkParent(record, paths, on);
  const parent = spaces().find(s => (s.machine ?? null) === on && bareId(s.id, on) === record.parentSpace &&
    folderKey(s.folder) === record.parentProject && isProject(s, shared(fields.projects)));
  return { on, record, parent, checkout, paths };
}

export async function goToParent(space, documents) {
  const { on, record, parent } = await resolveParent(space, documents);
  if (parent) run("space.select", { id: parent.id });
  else openProject({ machine: on, folder: record.parentProject, label: record.parentBranch, parentOf: record.id });
}

// A remote Core may have no window of its own. Exactly one connected viewer
// claims a queued request, then uses the same path as New child worktree.
export async function acceptAssignment(on, record, documents) {
  const space = spaces().find(s => (s.machine ?? null) === on && bareId(s.id, on) === record.parentSpace &&
    folderKey(s.folder) === record.parentProject && isProject(s, shared(fields.projects)));
  if (!space) return;
  let claimed;
  await documents.sync(on, value => {
    const pending = value.pendingForks?.[record.folder];
    claimed = pending?.id === record.id && pending.assignment?.state === "queued";
    if (!claimed) return;
    requireParent(value, parentOf(pending));
    value.pendingForks = { ...value.pendingForks, [record.folder]: {
      ...pending, assignment: { ...pending.assignment, state: "opening" },
    } };
  });
  if (!claimed) return;
  const paths = await machinePaths(on, exec, { home: home(), appHome: appHome() });
  const parent = await helper(paths, on, space.folder, "inspect");
  if (parent.head !== record.baseCommit || parent.identity !== record.parentIdentity ||
      parent.branch !== record.parentBranch) throw new Error("The parent changed. Review New child worktree to retry.");
  const request = { space: space.id, machine: on, parent, name: record.name, reopen: record.id };
  await handleFork(`create-child-worktree@${encodeURIComponent(JSON.stringify(request))}`, documents, { background: true });
}

export async function handleFork(command, documents, { background = false, previewName, launch = openProject } = {}) {
  const [action, payload] = command.split("@");
  const request = action === "create-child-worktree" ? JSON.parse(decodeURIComponent(payload)) : null;
  const target = request?.space ?? payload;
  const source = spaces().find(s => target === undefined ? s.active : s.id === target);
  const link = action === "new-sibling-worktree" ? await resolveParent(source, documents) : null;
  if (link && !link.parent)
    throw new Error("Use Go to parent to reopen the parent project, then press Ctrl+G followed by n.");
  const space = link?.parent ?? source;
  if (!space?.folder || !isProject(space, shared(fields.projects)))
    throw new Error("Open a Git project to create a child worktree.");
  const on = space.machine ?? null;
  const paths = link?.paths ?? await machinePaths(on, exec, { home: home(), appHome: appHome() });
  const git = (...args) => helper(paths, on, space.folder, ...args);
  const parent = request ? request.parent : link?.checkout ?? await git("inspect");
  const value = await documents.sync(on);
  const known = forkRecords(value);
  if ((request && request.machine !== on) ||
      !spaces().some(s => s.id === space.id && s.folder === space.folder && (s.machine ?? null) === on &&
        isProject(s, shared(fields.projects))))
    throw new Error("The project closed or moved.");
  const parentSpace = bareId(space.id, on);
  requireParent(value, parent, parentSpace);
  if (!request && previewName === undefined) {
    const children = known.filter(f => f.parentIdentity === parent.identity && f.parentBranch === parent.branch)
      .map(({ id, name, identity, baseCommit }) => ({ id, name, pending: identity ? null : baseCommit }));
    openOverlay({
      mod: "pbogut-projects", kind: "dialog", width: 660, height: 320,
      props: { fork: { space: space.id, machine: on, parent }, children, sibling: !!link },
    });
    return;
  }

  const name = previewName ?? request.name;
  let existing = known.find(f => f.folder === parent.prefix + name);
  if (existing && (existing.parentIdentity !== parent.identity || existing.parentBranch !== parent.branch))
    throw new Error(`Another worktree already uses this folder: ${existing.folder}. Choose a different name.`);
  if (previewName !== undefined) {
    const branch = `${parent.branch}--${name}`;
    const folder = parent.prefix + name;
    let head = existing?.baseCommit ?? parent.head;
    if (existing?.identity) {
      const current = await helper(paths, on, folder, "inspect");
      if (!sameCheckout(existing, current) || current.branch !== branch) throw new Error(changed);
      head = current.head;
    }
    return {
      preview: { branch, folder, head, mode: existing?.identity ? "open" : existing ? "retry" : "create" },
      request: { space: space.id, machine: on, parent, name, reopen: existing?.id,
        confirmation: { folder: space.folder, identity: existing?.identity, baseCommit: existing?.baseCommit } },
    };
  }
  const confirmed = request.confirmation;
  if (confirmed && (confirmed.folder !== space.folder || confirmed.identity !== existing?.identity ||
      confirmed.baseCommit !== existing?.baseCommit)) throw new Error(changed);
  if (existing?.id !== request.reopen) throw new Error(changed);
  if (!existing) {
    // A rebase can start and finish between two Core reads. Validate the
    // preview against Git inside each version attempt, before reserving it.
    await documents.sync(on, async value => {
      requireParent(value, parent, parentSpace);
      if (forkRecords(value).some(f => f.folder === parent.prefix + name)) throw new Error(changed);
      existing = await git("prepare", JSON.stringify({ parent, name }));
      reserveChild(value, parent, existing, parentSpace);
    });
  }
  const fork = await git("create", JSON.stringify({ parent, name, existing }));
  if (fork.assignment && !fork.assignment.task) fork.assignment.state = "created";
  if (!existing.identity) {
    await documents.sync(on, value => {
      requireParent(value, parent);
      if (value.pendingForks?.[fork.folder]?.id !== fork.id || !fork.identity) throw new Error(changed);
      value.pendingForks = { ...value.pendingForks };
      delete value.pendingForks[fork.folder];
      value.forks = {
        ...value.forks,
        [fork.id]: { ...fork, parentProject: folderKey(space.folder), parentSpace },
      };
    });
  }
  const project = { machine: on, folder: fork.folder, label: fork.branch };
  if (!fork.archived && fork.assignment?.task && fork.assignment.state !== "sent") project.assignment = fork.id;
  if (background) project.background = true;
  return launch(project);
}

export function childSession(space, paths, record, action, focus) {
  const request = { child: record.id, parent: record.parentBranch, action, operation: record.operation?.id };
  run("tab.new", {
    name: action === "assignment" ? "oc-task" : "oc-integrate",
    space: space.id, folder: space.folder, focus,
    argv: ["exec", "env", `HERDR_APP_HOME=${paths.appHome}`, `${paths.home}/.scripts/herdr-app-opencode`,
      "--child-worktree", JSON.stringify(request)],
  });
}

export async function childAction(command, space, documents, available) {
  const [action, , operation, child] = command.split("@");
  const batch = action === "child-roll-up-all";
  if (!space?.folder || !isProject(space, shared(fields.projects)))
    throw new Error(batch ? "Select a parent project." : "Select a child worktree.");
  const on = space.machine ?? null;
  const paths = await machinePaths(on, exec, { home: home(), appHome: appHome() });
  if (batch) {
    const request = await helper(paths, on, space.folder, "check-roll-up-all",
      JSON.stringify({ space: bareId(space.id, on) }));
    const live = spaces().find(s => s.id === space.id && s.folder === space.folder && (s.machine ?? null) === on);
    if (!live || !isProject(live, shared(fields.projects)) || !available(live))
      throw new Error("Open the parent project and wait for setup to finish.");
    const token = encodeURIComponent(JSON.stringify(request));
    if (!operation) {
      openOverlay({
        mod: "confirm", kind: "dialog", width: 540, height: 215,
        props: {
          title: "Roll up all children",
          detail: `Review ${request.count} worktree${request.count === 1 ? "" : "s"} under ${request.branch}, children before their parents.\n` +
            "Skip blocked worktrees. Archive integrated nested children and keep direct children active.",
          command: { name: `pbogut-tabs.${action}@${space.id}@${token}` },
        },
      });
      return;
    }
    if (operation !== token) throw new Error("The parent or child list changed. Confirm again.");
    run("tab.new", {
      name: "Roll up all children", space: live.id, folder: live.folder, focus: live.active,
      argv: ["exec", "env", `HERDR_APP_HOME=${paths.appHome}`, `${paths.home}/.scripts/herdr-app-opencode`,
        "--roll-up-all", JSON.stringify(request)],
    });
    return;
  }
  const value = await documents.sync(on);
  const record = Object.values(value.forks ?? {}).find(f =>
    f.space === bareId(space.id, on) && f.folder === folderKey(space.folder));
  const live = spaces().find(s => s.id === space.id && s.folder === space.folder);
  if (!record || !live || !isProject(live, shared(fields.projects))) throw new Error("Select a child worktree.");
  if (!available(live)) throw new Error("Wake the project and wait for setup or teardown to finish.");
  if (action === "child-compare") {
    run("tab.new", {
      space: space.id, folder: space.folder, name: "Compare with parent", focus: live.active,
      argv: ["exec", "env", `HERDR_APP_HOME=${paths.appHome}`, `${paths.home}/.scripts/herdr-app-opencode`,
        "--compare-child"],
    });
    return;
  }
  const op = record.operation;
  requireLeaf(value, record);
  if (action === "child-archive" || action === "child-reopen") {
    const archive = action === "child-archive";
    if (op) throw new Error("Finish or abort the pending operation first.");
    if (archive === !!record.archived || (child && child !== record.id))
      throw new Error("Check the child worktree and its archive status.");
    if (!child) {
      openOverlay({
        mod: "confirm", kind: "dialog", width: 480, height: 190,
        props: {
          title: `${archive ? "Archive" : "Reopen"} ${record.name}?`,
          detail: archive
            ? `Allow ${record.parentBranch} to integrate once all children are archived. Keep this checkout and its tabs.`
            : `Make ${record.branch} active again. This blocks integration of ${record.parentBranch}.`,
          command: { name: `pbogut-tabs.${action}@${space.id}@@${record.id}` },
        },
      });
      return;
    }
    return helper(paths, on, record.folder, archive ? "archive" : "reopen", JSON.stringify({ child }));
  }
  if (record.archived) throw new Error(`Reopen ${record.branch} before integrating it.`);
  if (action === "child-abort") {
    if (!op) throw new Error("No pending operation to abort.");
    if (op.parentStash) throw new Error("Resume restoring parent changes first.");
    if (!operation) {
      openOverlay({
        mod: "confirm", kind: "dialog", width: 470, height: 190,
        props: {
          title: `Abort ${op.action} in ${record.name}?`,
          detail: "Aborting a rebase discards pending conflict resolutions. A completed rebase keeps its rewritten commits.",
          command: { name: `pbogut-tabs.child-abort@${space.id}@${op.id}@${record.id}` },
        },
      });
      return;
    }
    if (operation !== op.id || child !== record.id) throw new Error("The operation changed. Compare again.");
    return helper(paths, on, record.folder, "abort", JSON.stringify({ operation }));
  }
  if (action === "child-resume" && !op) throw new Error("No pending operation to resume.");
  if (action !== "child-resume" && op) throw new Error("Use Resume or Abort for the pending operation.");
  const job = record.integration;
  if (job && terminals().some(t => t.state === "live" && (t.machine ?? null) === on &&
      ((job.state === "starting" && t.labels?.["herdr.tab"] === job.tab && bareId(t.address, on) === job.owner) ||
       (t.foreground?.pid && t.labels?.["pbogut.oc.session"] === job.session &&
        t.labels["pbogut.oc.session-pid"] === String(t.foreground.pid)))))
    throw new Error("An integration tab is open. Continue there or close it before starting a new session.");
  const intent = op?.action ?? (action === "child-update" ? "update" : "roll-up");
  if (intent === "roll-up" && !child) {
    openOverlay({
      mod: "confirm", kind: "dialog", width: 480, height: 180,
      props: {
        title: op?.parentStash ? "Restore parent changes" : "Roll up to parent",
        detail: op?.parentStash
          ? `Resume restoring local changes in ${record.parentBranch}. Leave the branch at its current commit.`
          : `${record.branch} → ${record.parentBranch}\nReview and verify in OpenCode before advancing the parent.`,
        command: { name: `pbogut-tabs.${action}@${space.id}@${op?.id ?? ""}@${record.id}` },
      },
    });
    return;
  }
  if (child && (child !== record.id || (operation || undefined) !== op?.id))
    throw new Error("The operation changed. Compare again.");
  childSession(live, paths, record, intent, live.active);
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
