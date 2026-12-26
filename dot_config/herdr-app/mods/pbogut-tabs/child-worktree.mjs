// Runs on the owning machine, from the child root. Core IDs are already local.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, openSync, readdirSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { core } from "./recovery.mjs";
import { blockingChildren, forkRecords, parentOf, requireLeaf, requireParent } from "./project-state.js";

const name = "pbogut-projects";
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const locks = [];
const retryLimit = 50;
class Retry extends Error {}
const wait = () => new Promise(resolve => setTimeout(resolve, 10_000));

// Keep the locks in a waiting process if the helper dies during a Git update.
// Neither the command nor background programs started by its hooks inherit them.
function run(cwd, argv, output, input) {
  const [command, ...args] = locks.length
    ? ["sh", "-c", '(exec "$@") 3>&- 4>&- 5>&- 6>&-; exit $?', "herdr", ...argv] : argv;
  return execFileSync(command, args, {
    cwd, encoding: "utf8", input, stdio: [input ? "pipe" : "ignore", output, output, ...locks], maxBuffer: 32 * 1024 * 1024,
  });
}

function git(cwd, ...args) {
  return run(cwd, ["git", ...args], "pipe").replace(/\n$/, "");
}

function gitDir(folder) {
  return git(folder, "rev-parse", "--absolute-git-dir");
}

export async function locked(folder, role, run) {
  const fd = openSync(join(gitDir(folder), `herdr-${role}.lock`),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      execFileSync("flock", ["-n", "3"],
        { stdio: ["ignore", "pipe", "pipe", fd] });
    } catch (error) {
      if (error.status === 1) throw new Retry(`Another client is using this ${role} worktree.`);
      throw error;
    }
    locks.push(fd);
    try {
      return await run();
    } finally {
      locks.pop();
    }
  } finally {
    closeSync(fd);
  }
}

function porcelain(folder, quoted = false) {
  return git(folder, "--no-optional-locks", ...(quoted ? ["-c", "core.quotePath=true"] : []),
    "status", "--porcelain=v1", ...(quoted ? [] : ["-z"]),
    "--no-renames", "--untracked-files=all", "--ignore-submodules=none");
}

function changes(folder) {
  const entries = porcelain(folder);
  const tracked = [], untracked = [];
  for (const entry of entries.split("\0").filter(Boolean)) {
    if (entry.startsWith("?? ")) untracked.push(entry.slice(3));
    else tracked.push({ status: entry.slice(0, 2), path: entry.slice(3) });
  }
  return { tracked, untracked };
}

async function relationship(folder = realpathSync(process.cwd())) {
  const { value } = await core("doc.get", { name });
  const records = Object.entries(value?.forks ?? {}).filter(([, r]) => r.folder === folder);
  if (records.length !== 1) throw new Error("Run this at the root of a registered child worktree.");
  const [id, record] = records[0];
  if (id !== record.id || !uuid.test(id) || !oid.test(record.baseCommit) ||
      record.branch !== `${record.parentBranch}--${record.name}` || record.parentFolder === folder ||
      record.commonDir !== git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir") ||
      readFileSync(join(record.commonDir, `herdr-fork-${id}`), "utf8") !== record.identity)
    throw new Error("Invalid child worktree relationship or checkout receipt.");
  const op = record.operation;
  if (op && (!uuid.test(op.id) || !["update", "roll-up"].includes(op.action) ||
      !Number.isSafeInteger(op.attempt) || op.attempt < 1 ||
      !Number.isSafeInteger(op.retries ?? 0) || (op.retries ?? 0) < 0 || op.retries > retryLimit ||
      ![op.base, op.parentTip, op.originalTip, op.childTip ?? op.originalTip].every(tip => oid.test(tip)) ||
      (op.recoveryRef && op.recoveryRef !== `refs/herdr/child-worktrees/${id}/${op.id}/${op.attempt}`)))
    throw new Error("Invalid child worktree operation. Review the saved record.");
  if (op?.parentStash && (op.action !== "roll-up" || !uuid.test(op.parentStash.id) ||
      !["restoring-parent", "parent-conflicts"].includes(op.state) || !oid.test(op.childTip) ||
      (op.parentStash.oid && !oid.test(op.parentStash.oid))))
    throw new Error("Invalid parent stash record. Check the saved changes.");
  return { record, value };
}

// Never overwrite concurrent changes to the space IDs or another child's
// progress. A changed operation or checkout invalidates the caller's claim.
function current(record, value) {
  const live = value?.forks?.[record.id];
  if (!live || ["id", "folder", "branch", "identity", "commonDir", "baseCommit", "parentFolder",
    "parentBranch", "parentIdentity", "operation", "lastUpdate", "lastRollUp", "archived"].some(key =>
    !isDeepStrictEqual(live[key], record[key])))
    throw new Error("The recorded child worktree changed. Compare again before continuing.");
  requireLeaf(value, live);
  requireParent(value, parentOf(live));
  return live;
}

async function changeProjects(change) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { value, version } = await core("doc.get", { name });
    const result = change(value);
    try {
      await core("doc.set", { name, version, value });
      return result;
    } catch (error) {
      // A disconnect can lose the response to a successful write. Only
      // accept the exact proposed record when reconnecting.
      if (error.kind === "disconnected") error.proposed = result;
      if (error.kind !== "conflict") throw error;
    }
  }
  throw new Retry("Project settings kept changing.");
}

async function save(record, operation, extra, validate) {
  const saved = await changeProjects(value => {
    const next = { ...current(record, value), ...extra, operation };
    validate?.();
    if (!operation) delete next.operation;
    if (!next.archived) delete next.archived;
    value.forks[record.id] = next;
    return next;
  });
  delete record.operation;
  delete record.archived;
  Object.assign(record, saved);
}

function pseudoRef(folder, ref) {
  try {
    return git(folder, "rev-parse", "--verify", "--quiet", ref);
  } catch (error) {
    if (error.status !== 1) throw error;
  }
}

function idle(folder, ownRebase = false) {
  const dir = gitDir(folder);
  for (const file of ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD",
    "REVERT_HEAD", "sequencer", "BISECT_START", "index.lock", "HEAD.lock"]) {
    if (ownRebase && file === "rebase-merge") continue;
    const ref = ["CHERRY_PICK_HEAD", "REVERT_HEAD"].includes(file) && pseudoRef(folder, file);
    if (!ref && !existsSync(join(dir, file))) continue;
    // An empty pick leaves both pseudorefs pointing at the sequencer's pick.
    if (ownRebase && file === "CHERRY_PICK_HEAD") {
      const stopped = join(dir, "rebase-merge/stopped-sha");
      if (ref && ref === pseudoRef(folder, "REBASE_HEAD") && existsSync(stopped) &&
          readFileSync(stopped, "utf8").trim() === ref) continue;
    }
    if (file.endsWith(".lock")) throw new Retry(`Git operation in ${folder}: ${file}.`);
    throw new Error(`Git operation in ${folder}: ${file}.`);
  }
}

function ancestor(folder, base, tip) {
  if (!oid.test(base) || !oid.test(tip)) throw new Error("Invalid recorded commit.");
  try {
    git(folder, "merge-base", "--is-ancestor", base, tip);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

function reject(message) {
  throw new Error(message);
}

function visibleIndex(folder, report) {
  const hidden = git(folder, "-c", "core.quotePath=true", "ls-files", "-v")
    .split("\n").filter(line => /^[a-zS] /.test(line));
  if (!hidden.length) return;
  if (!report) throw new Error(`Cannot verify hidden index changes in ${folder}.`);
  report(`Cannot verify hidden index changes in ${folder}: ${JSON.stringify(hidden)}`);
}

function localPaths({ tracked, untracked }) {
  return [...tracked.map(t => t.path), ...untracked];
}

function clean(folder) {
  const files = localPaths(changes(folder));
  if (files.length) throw new Error(`Uncommitted work in ${folder}: ${JSON.stringify(files)}`);
  visibleIndex(folder);
}

// Git can invent paths during a pick: an inferred directory move or a
// file/directory conflict can write files absent from both input trees.
function previewPicks(folder, onto, base, tip, check) {
  for (const pick of git(folder, "rev-list", "--reverse", `${base}..${tip}`).split("\n").filter(Boolean)) {
    let output;
    try {
      output = git(folder, "-c", "merge.directoryRenames=conflict", "merge-tree", "--write-tree",
        "--name-only", "--no-messages", "-z", `--merge-base=${base}`, onto, pick);
    } catch (error) {
      if (error.status !== 1) throw error;
      output = error.stdout;
    }
    const [tree, ...conflicts] = output.split("\0");
    if (!oid.test(tree)) throw new Error("Cannot preview the rebase safely.");
    for (const path of conflicts.filter(Boolean)) check(path, true);
    onto = tree;
    base = pick;
  }
  return onto;
}

// A checkout can replace a directory by a file or vice versa.
function overlaps(paths) {
  const files = new Set(paths.map(path => path.replace(/\/$/, "")));
  const directories = new Set();
  for (const path of files)
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) directories.add(path.slice(0, i));
  return path => {
    let prefix = path;
    while (prefix && !files.has(prefix)) prefix = prefix.substring(0, prefix.lastIndexOf("/"));
    return !!prefix || directories.has(path);
  };
}

// Include ignored files and untracked directories during checkout, replay
// and abort. Git names conflict backups using the current side's label.
function protectFiles(folder, target, series, scan = "directories") {
  const options = scan === "files" ? [] : ["--directory", "--no-empty-directory"];
  if (scan === "ignored") options.push("--ignored", "--exclude-standard");
  const other = git(folder, "ls-files", "--others", ...options, "-z").split("\0").filter(Boolean);
  if (!other.length) return;
  const collision = overlaps(other);
  const backups = new Set();
  for (const path of other)
    for (let i = path.indexOf("~"); i >= 0; i = path.indexOf("~", i + 1)) backups.add(path.slice(0, i));
  const check = (path, conflict = false) => {
    if (collision(path) || (conflict && backups.has(path.substring(0, path.lastIndexOf("~")))))
      throw new Error(`Local files would be overwritten at ${path}.`);
  };
  for (const tree of [target].flat())
    for (const path of git(folder, "ls-tree", "-r", "--name-only", "-z", tree).split("\0").filter(Boolean)) check(path);
  if (series) {
    const { base, originalTip } = series;
    const paths = git(folder, "log", "--format=", "--name-only", "--no-renames", "-z", `${base}..${originalTip}`);
    for (const path of paths.split("\0").filter(Boolean)) check(path);
    previewPicks(folder, target, base, originalTip, check);
  }
}

function privateBranch({ folder, branch }, base, tip) {
  const range = `${base}..${tip}`;
  if (git(folder, "rev-list", "--merges", "-1", range))
    throw new Error("The child worktree contains merge commits. Review its history first.");
  const first = git(folder, "rev-list", "--reverse", range).split("\n")[0];
  const tracked = git(folder, "for-each-ref", "--format=%(upstream)%(push:remotename)", `refs/heads/${branch}`);
  const remotes = git(folder, "for-each-ref", "--format=%(refname)", "refs/remotes");
  if (tracked || remotes.split("\n").some(ref => ref.endsWith(`/${branch}`)) ||
      (first && git(folder, "for-each-ref", `--contains=${first}`, "--format=%(refname)", "refs/remotes")))
    throw new Error("The child branch may be shared. Review it before rewriting history.");
}

function parentHead(record, checkout) {
  const parent = checkout(record.parentFolder);
  if (parent.folder !== record.parentFolder || parent.commonDir !== record.commonDir ||
      parent.identity !== record.parentIdentity || parent.branch !== record.parentBranch)
    throw new Error("The parent worktree or branch changed.");
  return parent.head;
}

function tips(record, checkout) {
  const child = checkout(record.folder);
  if (child.folder !== record.folder || child.commonDir !== record.commonDir ||
      child.identity !== record.identity || child.branch !== record.branch)
    throw new Error("The child worktree or branch changed.");
  return { childTip: child.head, parentTip: parentHead(record, checkout) };
}

function checkHistory({ folder, baseCommit, lastRollUp, lastUpdate }, { childTip, parentTip }) {
  for (const base of new Set([lastRollUp?.childTip ?? baseCommit, lastUpdate?.parentTip ?? baseCommit])) {
    if (!ancestor(folder, base, parentTip) || !ancestor(folder, base, childTip))
      throw new Error("History no longer matches the recorded base or a previous update.");
  }
}

async function lifecycle(record, checkout, action, input) {
  const { folder, archived } = record;
  const closing = action === "archive";
  if ((input.child !== undefined && input.child !== record.id) || closing === !!archived)
    throw new Error("The child worktree or its archive status changed. Compare again.");
  if (record.operation) throw new Error("Finish or abort the pending operation first.");
  const pair = tips(record, checkout);
  // Recheck both tips after reading each Core version. A parent can have
  // completed a rebase since the previous read, including while we were offline.
  await save(record, null, { archived: closing ? pair : null }, () => {
    idle(folder);
    if (!isDeepStrictEqual(tips(record, checkout), pair)) throw new Error("The worktrees moved. Compare again.");
    if (closing) {
      clean(folder);
      if (!ancestor(folder, pair.childTip, pair.parentTip))
        throw new Error(`Integrate ${record.branch} into ${record.parentBranch} before archiving.`);
    } else if (!ancestor(folder, archived.childTip, pair.childTip) ||
               !ancestor(folder, archived.parentTip, pair.parentTip)) {
      throw new Error("History changed since archive. Leave this worktree archived and create a fresh child.");
    }
    checkHistory(record, pair);
  });
  return { state: closing ? "archived" : "reopened", ...pair };
}

// Bare clones need not have origin/HEAD, and a cached symref can be stale.
// Fetch missing objects without updating tracking refs or the user's FETCH_HEAD.
function originDefault(folder) {
  // Bound the whole network process group, including Git's transport, even
  // when the outer shell is holding a worktree lock for the final check.
  // SIGTERM can end Git before a transport holding its output pipes exits.
  const remoteGit = (...args) => run(folder, ["timeout", "-s", "KILL", "12s", "git", ...args], "pipe");
  let branch, tip;
  try {
    const remote = remoteGit("ls-remote", "--symref", "origin", "HEAD");
    branch = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(remote)?.[1];
    tip = /^([0-9a-f]+)\tHEAD$/m.exec(remote)?.[1];
    if (!branch || !oid.test(tip)) throw new Error();
    if (!pseudoRef(folder, `${tip}^{commit}`))
      remoteGit("fetch", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--refmap=", "origin", tip);
    return { branch, tip };
  } catch {
    return { branch, tip: null, advertisedTip: oid.test(tip) ? tip : null };
  }
}

// A checkout recreated outside Herdr can reuse both the branch and path.
// It must pass the regular origin check. Keep the old receipt for cleanup
// only if neither the original checkout nor its space is still in use.
async function staleRegistration(value, child, space) {
  const { value: layout } = await core("doc.get", { name: "herdr-app" });
  const spaces = layout?.spaces ?? [];
  const here = spaces.filter(s => s.folder && existsSync(s.folder) && realpathSync(s.folder) === child.folder);
  if (here.length > 1) throw new Error(`${child.branch} is open in multiple spaces. Close the other spaces first.`);
  if (!child.space || spaces.some(s => s.id === child.space) || here[0]?.id !== space ||
      value.busy?.[child.space]?.until > Date.now() || value.suspended?.[child.space] || value.removals?.[child.space])
    throw new Error(`Check the original project space for ${child.branch} before removing this checkout.`);
  return { id: child.id, identity: child.identity, space: child.space };
}

function nestedRepository(folder) {
  // Bare repositories can own other worktrees. Let find pass the original
  // path bytes to the shell, even when the directory name isn't UTF-8.
  return run(folder, ["find", ".", "-mindepth", "2", "(", "-name", ".git", "-o",
    "-name", "HEAD", "-exec", "sh", "-c",
    'dir=${1%/*}; test -f "$dir/commondir" || { test -d "$dir/objects" && test -d "$dir/refs"; }',
    "herdr", "{}", ";", ")", "-print", "-quit"], "pipe");
}

function checkBranchUse({ commonDir, branch }, rows, except) {
  const ref = `refs/heads/${branch}`;
  if (rows.some(row => row[0] !== except && row.includes(`branch ${ref}`)))
    throw new Error("The branch is checked out elsewhere.");
  // Rebase and bisect detach HEAD. Git's update-ref does not enforce the
  // protection that branch -D normally provides for these operations.
  const linked = join(commonDir, "worktrees");
  const ids = existsSync(linked) ? readdirSync(linked, { encoding: "buffer" }) : [];
  const dirs = ids.map(id => Buffer.concat([Buffer.from(`${linked}/`), id]));
  for (const dir of [Buffer.from(commonDir), ...dirs]) {
    for (const file of ["rebase-merge/head-name", "rebase-apply/head-name", "rebase-merge/update-refs", "BISECT_START"]) {
      const path = Buffer.concat([dir, Buffer.from(`/${file}`)]);
      if (!existsSync(path)) continue;
      const refs = readFileSync(path, "utf8").split("\n");
      if (refs.includes(ref) || (file === "BISECT_START" && refs.includes(branch)))
        throw new Error(`${branch} is in use by a rebase or bisect.`);
    }
  }
}

async function checkRemoval(value, space, { checkout, worktrees, verifyReceipt, verifyCheckoutGone }, { token, offerForce }) {
  const warnings = [];
  // Older viewers only understand a successful check as proof of a merge.
  const warn = offerForce === true ? message => warnings.push(message) : reject;
  const owner = value?.busy?.[space];
  if (value?.projects?.[space] !== true ||
      (token ? owner?.token !== token || owner.until <= Date.now() : owner?.until > Date.now()))
    throw new Error("Open the project and wait for other operations to finish.");
  const rows = worktrees(process.cwd());
  const tree = checkout(process.cwd(), rows);
  const { folder, commonDir, branch, identity, head } = tree;
  const row = rows.find(r => r[0] === `worktree ${folder}`);
  if (row === rows[0] || gitDir(folder) === commonDir)
    throw new Error("Only linked worktrees can be removed.");
  const records = forkRecords(value);
  const dependent = records.find(f => f.parentIdentity === identity || f.parentFolder === folder ||
    (f.commonDir === commonDir && f.parentBranch === branch));
  if (dependent) throw new Error(`Remove child worktree ${dependent.branch} first.`);
  const matches = records.filter(f => f.folder === folder || f.identity === identity || f.space === space ||
    (f.commonDir === commonDir && f.branch === branch));
  const [child] = matches;
  let target, tip, staleChild;
  if (child) {
    if (matches.length !== 1 || value.forks?.[child.id] !== child || child.folder !== folder ||
        child.commonDir !== commonDir || child.branch !== branch || branch !== `${child.parentBranch}--${child.name}`)
      throw new Error(`The registration for ${child.branch} changed. Check the branch and folder.`);
    if (child.operation) throw new Error("Finish or abort the pending operation first.");
    if ((child.assignment?.task && child.assignment.state !== "sent") || child.integration?.state === "starting")
      throw new Error("Finish the pending child worktree handoff first.");
    verifyReceipt(child);
    if (child.identity !== identity) {
      verifyCheckoutGone(child, identity);
      staleChild = await staleRegistration(value, child, space);
    } else if (child.space !== space) throw new Error(`Wait for ${branch} to reconnect to its project space.`);
  }
  if (child && !staleChild) {
    target = child.parentBranch;
    try {
      tip = parentHead(child, checkout);
    } catch {
      tip = null;
      warn(`Cannot verify parent ${target} at ${child.parentFolder}. The parent worktree or branch changed or is missing.`);
    }
  } else {
    const remote = originDefault(folder);
    if (branch === remote.branch) throw new Error("Cannot remove the default branch.");
    target = remote.branch ? `origin/${remote.branch}` : null;
    tip = remote.tip;
    if (!tip) warn(remote.advertisedTip
      ? `Cannot verify the default branch on origin at ${remote.advertisedTip}. Check the remote and connection.`
      : "Cannot verify the default branch on origin. Check the remote and connection.");
  }
  // Refresh after network I/O. A new checkout may be hidden in an ignored directory.
  const latest = worktrees(folder);
  checkBranchUse(tree, latest, `worktree ${folder}`);
  const lock = latest.find(r => r[0] === `worktree ${folder}`)?.find(field => /^locked( |$)/.test(field));
  if (lock) warn(`The worktree is locked${lock === "locked" ? "" : `: ${JSON.stringify(lock.slice(7))}`}.`);
  idle(folder);
  if (offerForce === true) {
    // Keep status codes and Git's byte escapes in the confirmation. Distinct
    // non-UTF-8 paths can otherwise decode to the same replacement character.
    const status = porcelain(folder, true);
    if (status) warn(`Uncommitted work:\n${status}`);
    visibleIndex(folder, warn);
  } else clean(folder);
  if (tip && !ancestor(folder, head, tip)) warn(`${branch} is not merged into ${target}.`);
  if (latest.some(([path]) => path.startsWith(`worktree ${folder}/`)) || nestedRepository(folder))
    throw new Error("Another Git repository is inside this checkout. Move or remove it first.");
  // Compare every path and the entire lock reason. Only the viewer needs text.
  const preview = { ...tree, space, child: staleChild ? null : child?.id ?? null, target, targetTip: tip,
    ...(warnings.length && {
      warningHash: createHash("sha256").update(JSON.stringify(warnings)).digest("hex"),
      ...(!token && { warnings: warnings.map(message => message.length > 500 ? `${message.slice(0, 500)}…` : message) }),
    }),
    ...(lock && { locked: true }),
    ...(staleChild && { staleChild }) };
  // A branch switch during the lookup must stop teardown as well as deletion.
  if (!isDeepStrictEqual(tree, checkout(folder)))
    throw new Error("The checkout changed during the removal check. Check it again.");
  return preview;
}

function removalReceipt({ child, identity, commonDir, staleChild }) {
  if (staleChild) return { ...staleChild, commonDir };
  if (child) return { id: child, identity, commonDir };
}

async function finishRemoval(space, token, removed) {
  const receipt = await changeProjects(value => {
    const job = value?.removals?.[space];
    if (!job || job.token !== token) throw new Error("The removal reservation changed.");
    delete value.removals[space];
    if (value.busy?.[space]?.token === token) delete value.busy[space];
    if (!removed) return;
    const record = removalReceipt(job.request);
    if (record) {
      const live = value.forks?.[record.id];
      if (live?.identity !== record.identity || (record.space && live.space !== record.space))
        throw new Error("The child registration changed.");
      delete value.forks[record.id];
    }
    for (const field of ["projects", "names", "activity", "suspended"]) delete value[field]?.[space];
    const key = JSON.stringify([null, job.project]);
    for (const field of ["snoozes", "keepAwake"]) delete value[field]?.[key];
    return record;
  });
  if (receipt) unlinkSync(join(receipt.commonDir, `herdr-fork-${receipt.id}`));
}

function branchConfig(commonDir, branch) {
  return git(commonDir, "config", "--local", "--name-only", "--list").split("\n")
    .some(key => key.slice(0, key.lastIndexOf(".")) === `branch.${branch}`);
}

// If Core went away after Git finished, only clear the saved reservation.
// Never repeat a hook, worktree removal or ref deletion during recovery.
async function recoverRemoval({ space }, helpers) {
  const { value } = await core("doc.get", { name });
  const job = value?.removals?.[space];
  if (!job) throw new Error("No pending removal for this space.");
  const { commonDir, folder, branch } = job.request;
  if (git(process.cwd(), "rev-parse", "--path-format=absolute", "--git-common-dir") !== commonDir ||
      existsSync(folder) || helpers.worktrees(commonDir).some(row => row[0] === `worktree ${folder}`) ||
      pseudoRef(commonDir, `refs/heads/${branch}`))
    throw new Error("Check the original repository. The worktree and local branch must both be gone.");
  if (branchConfig(commonDir, branch))
    throw new Error(`The local branch.${branch} configuration still exists. Review it before finishing removal.`);
  const receipt = removalReceipt(job.request);
  if (receipt) helpers.verifyReceipt(receipt);
  await finishRemoval(space, job.token, true);
  return { state: "removed", branch };
}

async function removeWorktree({ force = false, warnings, ...request }, helpers) {
  if (force !== false && (force !== true || !request.warningHash))
    throw new Error("Force removal needs a fresh preview of the failed checks.");
  const { space, child, folder, branch, head, commonDir, target, targetTip } = request;
  const token = randomUUID();
  // Serialize with integration, and reserve the checkout on Core so that
  // another client cannot start a child between validation and removal.
  return locked(process.cwd(), "child", async () => {
    const { value: layout } = await core("doc.get", { name: "herdr-app" });
    const live = layout?.spaces?.find(s => s.id === space);
    if (!live?.folder || realpathSync(live.folder) !== folder || live.tabs?.length > 1)
      throw new Error("The space changed or another tab opened. Check the project and try again.");
    await changeProjects(value => {
      if (value?.projects?.[space] !== true || value.busy?.[space]?.until > Date.now() ||
          realpathSync(process.cwd()) !== folder || helpers.checkoutIdentity(folder) !== request.identity)
        throw new Error("The confirmed project changed or is busy. Check it again.");
      // Recovery evidence must outlive the UI lock, which another client
      // can replace after a crash or a disconnect.
      value.removals ??= {};
      if (value.removals[space] && request.identity !== value.removals[space].request.identity)
        throw new Error("An earlier removal was interrupted. Check the original checkout first.");
      value.removals[space] = { token, request, project: live.folder.replace(/\/+$/, "") };
      value.busy ??= {};
      value.busy[space] = { token, until: Date.now() + 600000 };
    });
    let started = false;
    try {
      const { value } = await core("doc.get", { name });
      const current = await checkRemoval(value, space, helpers, { token, offerForce: force });
      if (!isDeepStrictEqual(request, current))
        throw new Error("The confirmed worktree or merge target changed. Check it again.");
      process.chdir(commonDir);
      started = true;
      // Git requires two --force flags to remove a locked worktree.
      const flags = force ? (request.locked ? ["--force", "--force"] : ["--force"]) : [];
      git(commonDir, "worktree", "remove", ...flags, "--", folder);
      // Check both local refs in one transaction. branch -d would check the
      // upstream, which need not be the merge target.
      const ref = `refs/heads/${branch}`;
      checkBranchUse(request, helpers.worktrees(commonDir));
      const verify = child && targetTip ? `verify refs/heads/${target} ${targetTip}\n` : "";
      run(commonDir, ["git", "update-ref", "--no-deref", "--stdin"], "pipe", `${verify}delete ${ref} ${head}\n`);
      if (branchConfig(commonDir, branch))
        git(commonDir, "config", "--local", "--remove-section", `branch.${branch}`);
      await finishRemoval(space, token, true);
    } catch (error) {
      if (started) {
        // Git can fail after unlinking files or the administrative directory.
        // Release the reservation only if the same checkout and preview
        // remain. This cannot tell whether Git removed any ignored files.
        let intact = false;
        try {
          process.chdir(folder);
          const { value } = await core("doc.get", { name });
          const retry = await checkRemoval(value, space, helpers, { token, offerForce: force });
          intact = isDeepStrictEqual(request, retry);
        } catch {}
        if (!intact)
          throw new Error(`Removal interrupted. Check the checkout, local branch ${branch} and Core registration for ${space}: ${error.message}`);
      }
      await finishRemoval(space, token, false);
      throw error;
    }
    return { state: "removed", branch };
  });
}

function compare(record, { parentTip, childTip }, value) {
  const { folder, branch, parentBranch, parentFolder, operation, lastUpdate, lastRollUp } = record;
  const base = git(folder, "merge-base", "--all", parentTip, childTip);
  if (!oid.test(base)) throw new Error("Expected one shared merge base.");
  const commits = git(folder, "log", "--reverse", "--format=%H %s", "-z", `${base}..${childTip}`);
  const result = {
    supportsReviewedTip: true,
    archived: record.archived, blockingChildren: blockingChildren(value, record),
    branch, parentBranch, parentFolder, parentTip, childTip, base, operation, lastUpdate, lastRollUp,
    commits: commits.split("\0").filter(Boolean),
    diff: git(folder, "diff", "--no-color", "--no-ext-diff", "--no-textconv", base, childTip, "--"),
    ...changes(folder),
  };
  if (operation?.recoveryRef && operation.childTip)
    result.rangeDiff = git(folder, "range-diff", "--no-color", `${operation.base}..${operation.originalTip}`,
      `${operation.parentTip}..${operation.childTip}`);
  return result;
}

// Plain head-name, onto and orig-head can also describe a rebase someone
// started by hand. Stamp our own sequencer before it runs its first pick.
function ownedRebase(record) {
  const { operation: op, folder, branch } = record;
  const dir = join(gitDir(folder), "rebase-merge");
  if (!existsSync(dir)) return false;
  const matches = (file, expected) => existsSync(join(dir, file)) &&
    readFileSync(join(dir, file), "utf8").trimEnd() === expected;
  if (!op?.recoveryRef || !matches("herdr-operation", op.id) ||
      !matches("head-name", `refs/heads/${branch}`) || !matches("onto", op.parentTip) ||
      !matches("orig-head", op.originalTip) || git(folder, "rev-parse", `refs/heads/${branch}`) !== op.originalTip ||
      git(folder, "branch", "--show-current"))
    throw new Error("The active rebase does not belong to this operation. Leaving it alone.");
  return true;
}

async function afterRebase(record, checkout) {
  const { folder, operation: op } = record;
  idle(folder);
  const { childTip } = tips(record, checkout);
  const receipt = join(gitDir(folder), `herdr-picks-${op.id}`);
  const picks = existsSync(receipt) && readFileSync(receipt, "utf8").trimEnd();
  if (!picks || !ancestor(folder, op.parentTip, childTip) ||
      picks !== git(folder, "rev-list", "--reverse", `${op.parentTip}..${childTip}`) ||
      picks.split("\n").length !== Number(git(folder, "rev-list", "--count", `${op.base}..${op.originalTip}`)) ||
      git(folder, "rev-list", "-1", "--merges", `${op.parentTip}..${childTip}`))
    throw new Error(`The rebased series changed unexpectedly. Review ${op.recoveryRef} before continuing.`);
  const next = { ...op, state: "needs-verification", childTip };
  await save(record, next);
  return next;
}

async function rebase(record, checkout, resume = false) {
  const { folder, operation: op } = record;
  const marker = `sh -c 'set -C; echo "${op.id}" > "\${1%/*}/herdr-operation"' sh`;
  // An external skip followed by an unrelated commit can preserve the count.
  // Record the actual tip after every pick, even across conflicts or a crash.
  const receipt = `if test "$(git config --get herdr.operation)" = "${op.id}"; then ` +
    `git rev-parse HEAD >> "$(git rev-parse --git-path herdr-picks-${op.id})"; fi`;
  try {
    const args = resume ? ["--continue"] : [
      "--interactive", "--exec", receipt, "--no-autostash", "--no-update-refs", "--no-autosquash", "--no-rebase-merges",
      "--no-fork-point", "--reapply-cherry-picks", "--empty=stop", "--onto", op.parentTip, op.base,
    ];
    git(folder, "-c", "merge.directoryRenames=conflict", "-c", "core.editor=true", "-c", `sequence.editor=${marker}`,
      "-c", `herdr.operation=${op.id}`, "-c", "rebase.autoStash=false", "-c", "rebase.updateRefs=false",
      "-c", "rerere.enabled=false", "rebase", ...args);
  } catch (error) {
    if (!ownedRebase(record)) throw error;
    const next = { ...op, state: "stopped" };
    await save(record, next);
    return { ...next, detail: error.stderr?.trim(), ...changes(folder) };
  }
  return afterRebase(record, checkout);
}

async function resume(record, checkout, action) {
  const { folder, operation: op } = record;
  const active = ownedRebase(record);
  // Cancelling a wait only changes the Core record. An index lock must
  // not prevent cancellation, but never interrupt an unrelated rebase.
  if (action !== "abort" || active) idle(folder, active);
  if (active) {
    const receipt = join(gitDir(folder), `herdr-picks-${op.id}`);
    const expected = existsSync(receipt) ? readFileSync(receipt, "utf8").trimEnd().split("\n").at(-1) : op.parentTip;
    if (git(folder, "rev-parse", "HEAD") !== expected)
      throw new Error("The stopped rebase moved outside the helper. Review it before continuing or aborting.");
  }
  if (op.recoveryRef) {
    const saved = pseudoRef(folder, op.recoveryRef);
    // The operation must win the Core version race before writing even
    // the recovery ref. A crash between those writes leaves Git untouched.
    if (!saved && !active && op.state === "rebasing" && git(folder, "rev-parse", "HEAD") === op.originalTip) {
      if (action !== "abort") git(folder, "update-ref", op.recoveryRef, op.originalTip, "");
    } else if (saved !== op.originalTip)
      throw new Error("The recovery ref changed. Review the child history.");
  }
  if (action === "abort") {
    if (active) {
      protectFiles(folder, op.originalTip);
      git(folder, "rebase", "--abort");
    }
    await save(record, null);
    return { state: "aborted", recoveryRef: op.recoveryRef };
  }
  if (active) {
    const parent = parentHead(record, checkout);
    if (!ancestor(folder, op.parentTip, parent)) throw new Error("The parent history was rewound.");
    privateBranch(record, op.base, op.originalTip);
    if (git(folder, "ls-files", "-u") || git(folder, "diff", "--name-only"))
      throw new Error("Resolve conflicts and stage the intended changes before continuing.");
    if (!git(folder, "diff", "--cached", "--name-only"))
      throw new Error("Empty pick. Review the original commit before continuing or abort the rebase.");
    const resolved = readFileSync(join(gitDir(folder), "rebase-merge/stopped-sha"), "utf8").trim();
    if (!oid.test(resolved)) throw new Error("Cannot identify the stopped pick.");
    protectFiles(folder, git(folder, "write-tree"), { base: resolved, originalTip: op.originalTip });
    return rebase(record, checkout, true);
  }
  if (op.state === "rebasing" || op.state === "stopped") {
    if (tips(record, checkout).childTip !== op.originalTip) return afterRebase(record, checkout);
    if (op.state === "stopped") throw new Error("The rebase is no longer active. Abort this operation and compare again.");
    return startRebase(record, checkout);
  }
  return op;
}

// Also covers interruption between recording the operation and starting Git.
function startRebase(record, checkout) {
  const { folder, operation: op } = record;
  const now = tips(record, checkout);
  if (now.childTip !== op.originalTip || !ancestor(folder, op.parentTip, now.parentTip))
    throw new Error("The worktrees changed before the rebase. Compare again.");
  idle(folder);
  clean(folder);
  privateBranch(record, op.base, op.originalTip);
  protectFiles(folder, op.parentTip, op);
  return rebase(record, checkout);
}

async function prepare(record, checkout, op) {
  const { folder, operation: previous } = record;
  idle(folder);
  const { childTip, parentTip } = tips(record, checkout);
  clean(folder);
  if (previous && (previous.childTip !== childTip || !ancestor(folder, previous.parentTip, parentTip)))
    throw new Error("The child changed or the parent history was rewound. Compare again.");
  checkHistory(record, { parentTip, childTip });
  if (ancestor(folder, childTip, parentTip)) {
    if (previous) return complete(record, parentTip);
    return { state: "already-in-parent", childTip, parentTip };
  }
  const base = git(folder, "merge-base", "--all", childTip, parentTip);
  if (!oid.test(base)) throw new Error("Expected one shared merge base.");
  const next = { ...op, base, parentTip, originalTip: childTip };
  if (op.batch) {
    // Detect ordinary conflicts before leaving a worktree in a rebase. Use
    // the combined tree for the overlap check, including renamed paths.
    const tree = base === parentTip ? childTip : previewPicks(folder, parentTip, base, childTip, path => {
      throw new Error(`Rebase conflict at ${path}.`);
    });
    if (parentChanges({ ...record, operation: { parentTip, childTip: tree } })?.stash)
      throw new Error("Local changes overlap the incoming work.");
  }
  if (base === parentTip) {
    privateBranch(record, base, childTip);
    const ready = { ...next, state: "needs-verification", childTip };
    await save(record, ready);
    return ready;
  }
  next.recoveryRef = `refs/herdr/child-worktrees/${record.id}/${op.id}/${op.attempt}`;
  privateBranch(record, base, childTip);
  protectFiles(folder, parentTip, next);
  await save(record, { ...next, state: "rebasing" });
  git(folder, "update-ref", next.recoveryRef, childTip, "");
  return startRebase(record, checkout);
}

function unchangedChild(record, checkout) {
  idle(record.folder);
  const { parentTip, childTip } = tips(record, checkout);
  if (childTip !== record.operation.childTip)
    throw new Error("The child commit changed. Abort this operation and verify the new work.");
  clean(record.folder);
  if (!ancestor(record.folder, record.operation.parentTip, parentTip))
    throw new Error("The parent history was rewound.");
  return parentTip;
}

// Arguments and command errors can contain credentials. Share only program
// names and outcomes. Only run checks supplied in this invocation.
async function verify(record, checkout, checks, reviewedTip, batch = false) {
  const op = { ...record.operation };
  delete op.batchChecks;
  if (reviewedTip) op.reviewRequired = true;
  const results = [];
  for (const [command, ...args] of checks) {
    unchangedChild(record, checkout);
    const program = /^[a-zA-Z0-9_./+-]+$/.test(command) ? basename(command) : "check";
    try {
      run(record.folder, [command, ...args], 2);
      results.push({ program, passed: true });
    } catch (error) {
      results.push({ program, passed: false, exit: error.status ?? null });
      const failed = { ...op, state: "verification-failed", checks: results };
      try {
        await save(record, failed);
      } catch (error) {
        // A failed check is final for this invocation. Retry only its write.
        error.failed = failed;
        throw error;
      }
      return failed;
    }
  }
  unchangedChild(record, checkout);
  // The reviewer is still running. Neither a lost reply nor an interrupted
  // review should leave a result that a later continue can fast-forward.
  if (batch) {
    await save(record, { ...op, batchChecks: results });
    return { state: "checks-passed", childTip: op.childTip, checks: results };
  }
  const verified = { ...op, checks: results, state: "verified" };
  if (op.action === "update") {
    const lastUpdate = { ...verified, state: "updated" };
    await save(record, null, { lastUpdate });
    return lastUpdate;
  }
  await save(record, verified);
  return verified;
}

function verified(op) {
  return op?.action === "roll-up" && ["verified", "waiting-for-parent", "retrying", "retry-limit"].includes(op.state) &&
    op.checks?.length && op.checks.every(check => check.passed === true);
}

async function complete(record, head) {
  const lastRollUp = { ...record.operation, state: "rolled-up", head };
  delete lastRollUp.reason;
  delete lastRollUp.parentChanges;
  delete lastRollUp.parentStash;
  delete lastRollUp.restoreTip;
  delete lastRollUp.freshChecks;
  await save(record, null, { lastRollUp });
  return lastRollUp;
}

// A reopened space can appear in the layout before its new ID reaches the
// project document. Check both, plus terminals working in the checkout.
async function parentBusy({ parentSpace, parentFolder, parentProject }, batchTerminal, integration) {
  const [{ value }, { terminals }] = await Promise.all([
    core("doc.get", { name: "herdr-app" }), core("terminal.list", {}),
  ]);
  const spaces = new Set(parentSpace ? [parentSpace] : []);
  const editors = new Set();
  for (const space of value?.spaces ?? []) {
    const path = space.folder?.replace(/\/+$/, "");
    if (path === parentFolder || (path && path === parentProject)) spaces.add(space.id);
    if (spaces.has(space.id))
      for (const tab of space.tabs ?? []) if (tab.name === "nvim") editors.add(tab.id);
  }
  const inside = path => path === parentFolder || path?.startsWith(`${parentFolder}/`);
  for (const { address, foreground, labels, cwd, status, records } of terminals) {
    if (integration && ((integration.state === "starting" && integration.owner === address) ||
        (foreground?.pid && integration.session && labels["pbogut.oc.session"] === integration.session &&
        labels["pbogut.oc.session-pid"] === String(foreground.pid))))
      return "An integration tab is already open.";
    const space = labels["herdr.space"];
    if (!spaces.has(space) && !inside(cwd) && !inside(foreground?.cwd)) continue;
    if (labels["pbogut.setup.state"] === "running" || labels["pbogut.teardown.state"] === "running" ||
        ((labels["pbogut.task"] || labels["pbogut.task.state"]) &&
          !["success", "failed"].includes(labels["pbogut.task.state"])) ||
        [status, ...Object.values(records ?? {})].some(s => s && !["idle", "done"].includes(s.state)))
      return `The parent worktree has an active task or agent in ${address}.`;
    if (batchTerminal && address === batchTerminal && space === parentSpace) continue;
    const program = foreground?.name;
    if (program === "nvim" || editors.has(labels["herdr.tab"])) {
      const env = { ...process.env };
      delete env.HERDR_APP_SPACE_ID;
      const check = spawnSync("herdr-app-vim", ["--check-clean", space, address],
        { env, timeout: 5000, encoding: "utf8" });
      if (!check.error && check.status === 1 && check.stdout.trim() === "modified")
        return `There are unsaved Neovim buffers in ${address}.`;
      // Other panes in a named nvim tab can still be running a build.
      if (!program || program === "nvim") continue;
    }
    if (!["sh", "bash", "zsh", "fish", "dash", "nu", "lazygit"].includes(program) &&
        !["idle", "done"].includes(status?.state)) {
      return `Cannot verify that ${address} is idle in the parent worktree.`;
    }
  }
}

// Include both sides of renames and file/directory replacements. A path
// changed in an intermediate commit alone is irrelevant to a fast-forward.
function parentChanges({ parentFolder, operation: op }) {
  idle(parentFolder);
  visibleIndex(parentFolder);
  if (git(parentFolder, "ls-files", "-u")) throw new Error("Resolve the parent's existing conflicts first.");
  const local = changes(parentFolder);
  const paths = localPaths(local);
  if (!paths.length) return;
  const incoming = git(parentFolder, "diff", "--name-only", "--no-renames", "-z", op.parentTip, op.childTip, "--");
  return { ...local, stash: incoming.split("\0").filter(Boolean).some(overlaps(paths)) };
}

function mergeParent(record, checkout, scan) {
  const { parentFolder, operation: op } = record;
  protectFiles(parentFolder, op.childTip, null, scan);
  try {
    git(parentFolder, "merge", "--ff-only", "--no-squash", "--no-autostash", "--no-overwrite-ignore", op.childTip);
  } catch (error) {
    // An external Git client doesn't use our lock. Check the actual branch
    // before treating a failed fast-forward as a permanent failure.
    const head = parentHead(record, checkout);
    if (ancestor(parentFolder, op.childTip, head)) return { head };
    if (head !== op.parentTip && ancestor(parentFolder, op.parentTip, head)) throw new Retry("The parent advanced.");
    if (head === op.parentTip && /\.lock['"]?: File exists/.test(error.stderr))
      throw new Retry("Git has locked the parent checkout.");
    throw error;
  }
  const head = parentHead(record, checkout);
  if (!ancestor(parentFolder, op.childTip, head))
    throw new Error("Parent moved during the fast-forward. Compare before retrying.");
  return { head };
}

// Stashes are shared by every checkout. Identify ours even if another Git
// client pushed one, or we lost the reply between stash push and saving its ID.
function savedStash({ parentFolder, operation: op }) {
  const suffix = `: Herdr roll-up ${op.parentStash.id}`;
  // A manual restore may already have removed the entry from the stack.
  // Verify the recorded commit directly when we know its identity.
  if (op.parentStash.oid) {
    const stash = op.parentStash.oid;
    if (git(parentFolder, "rev-parse", `${stash}^1`) !== op.parentTip ||
        !git(parentFolder, "show", "-s", "--format=%s", stash).endsWith(suffix))
      throw new Error("The parent stash changed. Inspect it before resuming.");
    return stash;
  }
  const entries = git(parentFolder, "stash", "list", "-z", "--format=%H%x00%gs").split("\0");
  const matches = [];
  for (let i = 0; i + 1 < entries.length; i += 2)
    if (entries[i + 1].endsWith(suffix)) matches.push(entries[i]);
  const [stash] = matches;
  if (matches.length > 1 ||
      (stash && (!oid.test(stash) || git(parentFolder, "rev-parse", `${stash}^1`) !== op.parentTip)))
    throw new Error("The parent stash changed. Inspect it before resuming.");
  return stash;
}

// A custom merge driver can silently omit an edit. Reverse the saved edits
// in a scratch index and require exactly the new parent tree. Merely checking
// that a patch applies can match a different copy of the same block.
function editsRestored(folder, stash, head) {
  const index = join(gitDir(folder), `herdr-verify-${randomUUID()}`);
  const scratch = (args, input) => run(folder, ["env", `GIT_INDEX_FILE=${index}`, "git", ...args], "pipe", input);
  try {
    // create snapshots both trees without changing the stash stack or checkout.
    const snapshot = git(folder, "stash", "create");
    for (const suffix of ["", "^2"]) {
      scratch(["read-tree", snapshot ? snapshot + suffix : head]);
      const patch = run(folder, ["git", "diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-renames",
        "--no-color", "--src-prefix=a/", "--dst-prefix=b/", `${stash}^1`, stash + suffix, "--"], "pipe");
      if (patch) scratch(["apply", "--reverse", "--cached", "--whitespace=nowarn"], patch);
      scratch(["diff", "--cached", "--quiet", head, "--"]);
    }
    return true;
  } catch {
    return false;
  } finally {
    if (existsSync(index)) unlinkSync(index);
  }
}

async function restoreParent(record, checkout, { restored, restoreTip } = {}) {
  const { parentFolder, operation: op } = record;
  const live = current(record, (await core("doc.get", { name })).value);
  const busy = await parentBusy(live);
  if (busy) throw new Retry(busy);
  idle(parentFolder);
  visibleIndex(parentFolder);
  const head = parentHead(record, checkout);
  const rolled = ancestor(parentFolder, op.childTip, head);
  const stash = savedStash(record);
  if (!stash) {
    // The helper cannot merge until it has recorded a stash commit.
    const waiting = { ...op, state: "waiting-for-parent",
      reason: `No stash found for Herdr roll-up ${op.parentStash.id}. Check local work before trying again.` };
    delete waiting.parentStash;
    await save(record, waiting);
    return waiting;
  }
  const review = async detail => {
    const pending = { ...op, parentStash: { id: op.parentStash.id, oid: stash },
      state: "parent-conflicts", restoreTip: head,
      reason: `${rolled ? "Rolled up" : "Roll-up pending"}, local changes need resolution. Check stash ${stash}.` };
    if (rolled) pending.head = head;
    else delete pending.head;
    await save(record, pending);
    return detail ? { ...pending, detail } : pending;
  };
  if (op.state === "parent-conflicts" && op.restoreTip !== head) return review("Parent changed. Review restoration again.");
  if (restored !== undefined) {
    if (op.state !== "parent-conflicts" || restored !== stash)
      throw new Error("Confirm the exact parent stash after reviewing the restored work.");
    if (restoreTip !== head) throw new Error("Confirm the exact parent commit where you reviewed the restored work.");
    if (git(parentFolder, "ls-files", "-u")) throw new Error("The parent still has unresolved conflicts.");
  } else {
    if (op.state === "parent-conflicts") return op;
    if (op.parentStash.applying || head !== (rolled ? op.childTip : op.parentTip)) return review();
    // Write this before applying: recovery must never apply a partial or
    // already resolved stash a second time, even after a lost reply.
    await save(record, { ...op, parentStash: { ...op.parentStash, oid: stash, applying: true } });
    if (head !== parentHead(record, checkout) || localPaths(changes(parentFolder)).length) return review();
    idle(parentFolder);
    visibleIndex(parentFolder);
    protectFiles(parentFolder, [stash, `${stash}^2`, `${stash}^3`], null, "ignored");
    try {
      git(parentFolder, "-c", "rerere.enabled=false", "stash", "apply", "--index", stash);
    } catch (error) {
      // A staged patch can fail before Git attempts the three-way merge.
      // Only retry on a pristine checkout. Keep the original staging for
      // review in the stash even when the working tree applies cleanly.
      if (parentHead(record, checkout) === head && !localPaths(changes(parentFolder)).length &&
          git(parentFolder, "diff", "--name-only", `${stash}^1`, `${stash}^2`, "--")) {
        idle(parentFolder);
        try {
          git(parentFolder, "-c", "rerere.enabled=false", "-c", "stash.index=false", "stash", "apply", stash);
        } catch { /* Leave partial restores and conflicts for review. */ }
      }
      return review(error.stderr?.trim());
    }
    if (!editsRestored(parentFolder, stash, head)) return review("Check the saved edits and staging against the parent.");
  }
  if (head !== parentHead(record, checkout)) throw new Error("Parent changed. Resume to review its local changes.");
  let result;
  if (rolled) result = await complete(record, head);
  else {
    result = { ...op, state: "waiting-for-parent", reason: "Fast-forward failed. Local changes restored." };
    delete result.parentStash;
    delete result.restoreTip;
    await save(record, result);
  }
  // stash drop accepts only a reflog position, which another Git client
  // could change between commands. Remove a sole entry by its expected OID.
  try {
    if (git(parentFolder, "stash", "list", "-2", "--format=%H") === stash) {
      git(parentFolder, "update-ref", "--no-deref", "-d", "refs/stash", stash);
      return result;
    }
  } catch { /* The restore itself is already recorded. */ }
  return { ...result, retainedStash: stash };
}

async function stashAndMerge(record, checkout, local) {
  const { parentFolder, operation: op } = record;
  // stash push -u resets the index and tracked files to the old tip. Neither
  // that reset nor the fast-forward may replace ignored data.
  protectFiles(parentFolder, [op.parentTip, op.childTip], null, "ignored");
  if (local.untracked.some(path => path.endsWith("/")) ||
      git(parentFolder, "diff", "--raw", "--ignore-submodules=none").match(/^:160000 /m))
    throw new Error("Check nested Git worktrees and submodules before stashing.");
  const saving = { ...op, state: "restoring-parent", parentStash: { id: randomUUID() },
    reason: "Resume to check the parent stash and restore local changes." };
  delete saving.parentChanges;
  const unchanged = () => {
    if (unchangedChild(record, checkout) !== op.parentTip || !isDeepStrictEqual(local, parentChanges(record)))
      throw new Retry("The parent changed before stashing.");
  };
  await save(record, saving, {}, unchanged);
  try {
    unchanged();
  } catch (error) {
    await save(record, op);
    throw error;
  }
  git(parentFolder, "stash", "push", "--include-untracked", "-m", `Herdr roll-up ${saving.parentStash.id}`);
  const stash = savedStash(record);
  if (!stash) throw new Error("Could not identify the parent stash. Check local changes and resume.");
  await save(record, { ...saving, parentStash: { ...saving.parentStash, oid: stash } });
  let failure;
  try {
    if (unchangedChild(record, checkout) !== op.parentTip) throw new Error("Parent moved before the fast-forward.");
    idle(parentFolder);
    clean(parentFolder);
    mergeParent(record, checkout);
  } catch (error) {
    failure = error;
  }
  // Git can fail before updating HEAD or lose its reply after updating it.
  // Restore on the actual tip under the same lock in either case.
  const result = await restoreParent(record, checkout);
  if (failure) result.detail = failure.stderr?.trim() || failure.message;
  return result;
}

// The verified pair is durable before Git runs. If the reply is lost after
// the merge, the next caller can reconcile it even after a sibling advances.
async function fastForward(record, checkout, batch) {
  const { folder, parentFolder, operation: op } = record;
  const { value } = await core("doc.get", { name });
  const live = current(record, value);
  const { parentTip } = tips(record, checkout);
  if (!ancestor(folder, op.parentTip, op.childTip)) throw new Error("The result is not a fast-forward.");
  if (ancestor(folder, op.childTip, parentTip)) return { head: parentTip };
  const restoring = Object.values(value.forks).find(f => f.parentFolder === parentFolder && f.operation?.parentStash);
  if (restoring) {
    const reason = `Restore the parent changes for ${restoring.branch} first.`;
    if (restoring.operation.state === "restoring-parent") throw new Retry(reason);
    return { reason };
  }
  if (unchangedChild(record, checkout) !== op.parentTip) throw new Retry("The parent advanced.");
  idle(parentFolder);
  if (existsSync(join(record.commonDir, "refs/heads", `${record.parentBranch}.lock`)))
    throw new Retry("Git has locked the parent branch.");
  const reason = await parentBusy(live, batch?.terminal);
  if (reason) throw new Retry(reason);
  if (unchangedChild(record, checkout) !== op.parentTip) throw new Retry("The parent advanced.");
  const local = parentChanges(record);
  if (batch && local?.stash) throw new Error("Local changes overlap the incoming work.");
  if (local?.stash) return { result: await locked(record.commonDir, "stash", () =>
    stashAndMerge(record, checkout, local)) };
  return mergeParent(record, checkout, local ? "files" : "directories");
}

// A batch never takes over a pending operation. Release the child lock for
// OpenCode to verify, then require the exact result before moving the parent.
export function rollUpOne(snapshot, checkout, batch, review) {
  return locked(snapshot.folder, "review", () => reviewChild(snapshot, checkout, batch, review));
}

async function reviewChild(snapshot, checkout, batch, review) {
  const { folder, branch } = snapshot;
  const ready = async (record, value) => {
    if (record.archived || (record.assignment?.task && record.assignment.state !== "sent"))
      throw new Error("Archived or awaiting assignment.");
    for (const space of [record.space, record.parentSpace]) {
      if (space && (value.suspended?.[space] || value.busy?.[space]?.until > Date.now()))
        throw new Error("Project suspended or busy.");
    }
    if (Object.values(value.forks).some(f => f.parentFolder === record.parentFolder && f.operation?.parentStash))
      throw new Error("Pending restoration of parent changes.");
    const reason = await parentBusy({ parentFolder: folder, parentSpace: record.space }, null, record.integration);
    if (reason) throw new Error(`${branch}: ${reason.replace("parent worktree", "child worktree")}`);
  };
  const start = await locked(folder, "child", async () => {
    const { record, value } = await relationship(folder);
    current(snapshot, value);
    if (record.id !== snapshot.id || record.operation)
      throw new Error("A child operation is already pending or the checkout changed.");
    await ready(record, value);
    const reason = await parentBusy(record, batch.terminal);
    if (reason) throw new Error(reason);
    return prepare(record, checkout, {
      id: randomUUID(), action: "roll-up", attempt: 1, retries: 0, reviewRequired: true, batch: true,
    });
  });
  if (start.state === "stopped") throw new Error("Rebase stopped. Inspect the child to resume or abort.");
  const present = start.state === "already-in-parent";
  let failure;
  if (!present) {
    if (start.state !== "needs-verification") throw new Error(`Unexpected state: ${start.state}.`);
    try {
      review(snapshot, start);
    } catch (error) {
      failure = error;
    }
  }
  return locked(folder, "child", async () => {
    const { record, value } = await relationship(folder);
    const op = record.operation;
    current({ ...snapshot, operation: op }, value);
    if (record.id !== snapshot.id || (present ? op : op?.id !== start.id || op.childTip !== start.childTip))
      throw new Error("The operation changed during review.");
    if (!present) {
      if (op.state === "verification-failed") throw new Error("Project checks failed.");
      if (op.state !== "needs-verification" || !op.batch || op.parentTip !== start.parentTip)
        throw new Error("The operation changed during review.");
      const { batchChecks, ...pending } = op;
      const accepted = { ...pending, checks: batchChecks, state: "verified" };
      if (failure || !verified(accepted)) {
        // A rebase needs its original range for the next review. Only
        // discard a reservation when the batch left the branch untouched.
        if (op.recoveryRef) {
          if (batchChecks) await save(record, pending);
          throw new Error(`${failure?.message ?? "Missing review."} Resume in the child to review the rebase.`);
        }
        await save(record, null);
        throw failure ?? new Error("OpenCode did not verify the combined commit.");
      }
      await ready(record, value);
      unchangedChild(record, checkout);
      await save(record, accepted);
      const outcome = await locked(record.parentFolder, "parent", () => fastForward(record, checkout, batch));
      if (!outcome.head) throw new Error(outcome.reason);
      await complete(record, outcome.head);
    } else await ready(record, value);
    const result = { state: present ? "already-in-parent" : "rolled-up" };
    try {
      const pair = tips(record, checkout);
      if (pair.childTip !== start.childTip || !ancestor(folder, pair.childTip, pair.parentTip))
        throw new Error("The child or parent changed. Compare again.");
      if (batch.nested) {
        await lifecycle(record, checkout, "archive", { child: snapshot.id });
        result.archived = true;
      }
    } catch (error) {
      result.reason = error.message;
    }
    return result;
  });
}

async function finish(record, checkout, result, { checks, reviewedTip }) {
  if (result.state === "retrying" && verified(result) && unchangedChild(record, checkout) !== result.parentTip) {
    result = await prepare(record, checkout, {
      id: randomUUID(), action: "roll-up", attempt: result.attempt + 1, retries: result.retries,
      reviewRequired: !!(result.reviewRequired || reviewedTip),
    });
  }
  // The caller can repeat checks, but a review covers one commit.
  if (reviewedTip && result.childTip !== reviewedTip) return result;
  if (checks && ["needs-verification", "verification-failed"].includes(result.state)) {
    if (result.reviewRequired && !reviewedTip) return result;
    result = await verify(record, checkout, checks, reviewedTip);
  }
  if (!verified(result)) return result;
  const outcome = await locked(record.parentFolder, "parent", () => fastForward(record, checkout));
  if (outcome.result) return outcome.result;
  if (outcome.head) return complete(record, outcome.head);
  const waiting = { ...result, state: "waiting-for-parent", reason: outcome.reason };
  delete waiting.parentChanges;
  await save(record, waiting);
  return waiting;
}

// The state of an unfinished rebase or stash restore is part of recovery.
// Only a verified operation can switch to retrying or retry-limit.
async function scheduleRetry(record, retries, reason, reviewedTip, fresh) {
  const limit = retries >= retryLimit;
  const pending = { ...record.operation, retries: limit ? retries : retries + 1 };
  if (reviewedTip) pending.reviewRequired = true;
  if (verified(pending)) {
    if (fresh) pending.freshChecks = true;
    pending.state = limit ? "retry-limit" : "retrying";
    pending.reason = reason;
    delete pending.parentChanges;
  }
  if (limit) {
    pending.reason = `Stopped after ${retryLimit} retries. ${reason}`;
    if (pending.state !== "retry-limit") pending.retryLimit = true;
  }
  await save(record, pending);
  if (limit) return { ...pending, state: "retry-limit" };
}

async function readRelationship(action, input) {
  const reconnect = action === "roll-up" || action === "continue" || (action === "compare" && input.rollUp);
  for (let retries = 0; ; retries++) {
    try {
      return { ...await relationship(), retries };
    } catch (error) {
      if (!reconnect || error.kind !== "disconnected") throw error;
      if (retries === retryLimit) throw new Error(`Core unavailable after ${retryLimit} retries.`);
      await wait();
    }
  }
}

export function gitEnvironment() {
  if (Object.keys(process.env).some(k => ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"].includes(k)))
    throw new Error("Clear Git checkout overrides before working with child worktrees.");
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  process.env.GIT_TERMINAL_PROMPT = "0";
  delete process.env.GIT_SEQUENCE_EDITOR;
  delete process.env.GIT_EDITOR;
}

export async function integrate(action, input, helpers) {
  const { checkout, checkoutIdentity } = helpers;
  gitEnvironment();
  if (action === "check-remove" || action === "remove") process.env.GIT_NO_LAZY_FETCH = "1";
  if (action === "check-remove") return checkRemoval((await core("doc.get", { name })).value, input.space, helpers,
    { offerForce: input.offerForce });
  if (action === "remove") return removeWorktree(input, helpers);
  if (action === "finish-remove") return recoverRemoval(input, helpers);
  const { checks, reviewedTip } = input;
  if (checks !== undefined && (!Array.isArray(checks) || !checks.length ||
    checks.some(args => !Array.isArray(args) || !args[0] || args.some(arg => typeof arg !== "string"))))
    throw new Error("Supply one or more checks as argument arrays.");
  let { record, value, retries } = await readRelationship(action, input);
  if (checkoutIdentity(record.folder) !== record.identity) throw new Error("The child worktree changed.");
  if (action === "compare") {
    if (ownedRebase(record))
      return compare(record, { parentTip: parentHead(record, checkout), childTip: record.operation.originalTip }, value);
    return compare(record, tips(record, checkout), value);
  }
  const initial = record.operation;
  const rolling = action === "roll-up" && !initial ||
    action === "continue" && initial?.action === "roll-up" && input.operation === initial.id;
  const exhausted = initial?.state === "retry-limit" || initial?.retryLimit;
  // Time spent reconnecting before the first read also consumes the
  // budget. The saved count can already be at 50 after an interruption.
  if (!exhausted) retries = Math.min(retryLimit, retries + (initial?.retries ?? 0));
  let failed, fresh = rolling && verified(initial) && !!(checks || initial.freshChecks);
  if (input.rebaseOnly && (action !== "continue" || checks || !["stopped", "rebasing"].includes(initial?.state)))
    throw new Error("The rebase state changed. Compare again.");
  if (reviewedTip !== undefined && (!["continue", "verify-roll-up"].includes(action) || !checks ||
      !oid.test(reviewedTip) || reviewedTip !== initial?.childTip))
    throw new Error("Continue with checks and the exact child commit you reviewed. Compare again.");
  if ((input.restored !== undefined || input.restoreTip !== undefined) && !initial?.parentStash)
    throw new Error("There is no parent stash to restore. Compare again.");

  const attempt = async () => {
    const op = record.operation;
    if (action === "verify-roll-up") {
      if (!op?.batch || op.action !== "roll-up" || op.state !== "needs-verification" ||
          input.operation !== op.id || !reviewedTip || record.archived)
        throw new Error("Compare again. Expected the pending batch review and its exact commit.");
      return verify(record, checkout, checks, reviewedTip, true);
    }
    if (failed) {
      const result = { ...failed, retries };
      await save(record, result);
      return result;
    }
    if (action === "archive" || action === "reopen") return lifecycle(record, checkout, action, input);
    if (record.archived) throw new Error(`Reopen ${record.branch} before integrating it.`);
    if (op?.parentStash) {
      if (action === "abort") throw new Error("Restore the pending parent changes before aborting.");
      if (initial?.parentStash && action !== "continue") return { state: "in-progress", operation: op };
      if (initial?.parentStash && (input.operation !== op.id || checks))
        throw new Error("Resume only the parent restore with the current operation ID and no checks.");
      return locked(record.parentFolder, "parent", () =>
        locked(record.commonDir, "stash", () => restoreParent(record, checkout, input)));
    }
    if (!verified(op) || op.id !== initial?.id) fresh = false;
    if (verified(op)) {
      const { parentTip } = tips(record, checkout);
      if (ancestor(record.folder, op.childTip, parentTip)) return complete(record, parentTip);
      // Invalidate prior success before even checking the child index.
      // If the parent moved, the rebase will require its own verification.
      if (fresh && parentTip === op.parentTip) {
        const next = { ...op, state: "needs-verification" };
        if (reviewedTip) next.reviewRequired = true;
        delete next.checks;
        delete next.freshChecks;
        delete next.reason;
        delete next.parentChanges;
        await save(record, next);
        fresh = false;
      }
    }
    let result;
    if (action === "continue" || action === "abort" || (rolling && op)) {
      if (!rolling && (!op || input.operation !== op.id)) throw new Error("Supply the current operation ID from compare.");
      result = await resume(record, checkout, action);
    } else {
      if (op) return { state: "in-progress", operation: op };
      result = await prepare(record, checkout, { id: randomUUID(), action, attempt: 1, ...(rolling && { retries }) });
    }
    return finish(record, checkout, result, input);
  };

  let proposed;
  for (;;) {
    try {
      const result = await locked(record.folder, "child", async () => {
        // Check the exact record after every wait. An abort, another
        // continuation or a replaced checkout invalidates our claim.
        const { value } = await core("doc.get", { name });
        if (proposed && isDeepStrictEqual(value.forks?.[record.id]?.operation, proposed.operation)) {
          // Acknowledging a counter update doesn't finish the requested
          // review or verification, even if the old state was a pause.
          const countOnly = isDeepStrictEqual(proposed.operation,
            { ...record.operation, retries: proposed.operation?.retries });
          record = current(proposed, value);
          if (!record.operation) return record.lastRollUp;
          if (!countOnly && ["verification-failed", "stopped", "parent-conflicts", "waiting-for-parent", "retry-limit"]
            .includes(record.operation.state)) return record.operation;
        }
        proposed = undefined;
        current(record, value);
        if (checkoutIdentity(record.folder) !== record.identity) throw new Error("The child worktree changed.");
        const op = record.operation;
        if (op?.batch && action !== "verify-roll-up") {
          // A manual resume or abort is safe after the batch releases this
          // child. A concurrent caller must not take over a live review.
          try {
            await locked(record.folder, "review", () => {});
          } catch (error) {
            if (error instanceof Retry) throw new Error("A batch is reviewing this child worktree.");
            throw error;
          }
        }
        if (rolling && op && (op.retries !== retries || op.state === "retry-limit" || op.retryLimit)) {
          const next = { ...op, retries };
          if (op.state === "retry-limit") next.state = "verified";
          delete next.retryLimit;
          await save(record, next);
        }
        try {
          return await attempt();
        } catch (error) {
          if (error.failed) failed = error.failed;
          if (!rolling || !(error instanceof Retry) || !record.operation) throw error;
          return scheduleRetry(record, retries, error.message, reviewedTip, fresh && record.operation.id === initial.id);
        }
      });
      if (result) return result;
    } catch (error) {
      // No child lock or no connection: keep the count locally until Core
      // accepts a write. Never wait with a checkout or stash locked.
      if (!rolling || !(error instanceof Retry || error.kind === "disconnected")) throw error;
      if (retries >= retryLimit) throw new Error(`Stopped after ${retryLimit} retries. ${error.message}`);
      if (error.proposed) proposed = error.proposed;
    }
    retries++;
    await wait();
  }
}
