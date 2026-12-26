import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { reserveChild } from "../../../dot_config/herdr-app/mods/pbogut-tabs/project-state.js";

const script = fileURLToPath(new URL("../../../dot_scripts/executable_herdr-app-child-worktree", import.meta.url));
const app = fileURLToPath(new URL("../../../dot_config/herdr-app/", import.meta.url));

// Shorten only the helper's ten-second waits. Leave Git, Core and the
// editor timeouts alone. One test below exercises the real interval.
function fastRetries(options, ms = 1) {
  const preload = `
    const timer = globalThis.setTimeout;
    globalThis.setTimeout = (fn, delay, ...args) =>
      timer(fn, delay === 10000 ? ${ms} : delay, ...args);
  `;
  options.env.NODE_OPTIONS = `--import=data:text/javascript,${encodeURIComponent(preload)}`;
}

function fixture(t, refFormat = "files") {
  const root = mkdtempSync(join(tmpdir(), "child worktree-"));
  const options = {
    encoding: "utf8", stdio: "pipe",
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1",
      XDG_RUNTIME_DIR: root, HC_SESSION: "roll-up", HERDR_APP_HOME: app, HERDR_TELEMETRY: "0" },
  };
  const doc = (request = {}) => JSON.parse(execFileSync(process.execPath,
    [join(app, "mods/pbogut-tabs/documents.mjs"), JSON.stringify(request)], options));
  t.after(() => {
    execFileSync("hc", ["server", "stop"], options);
    rmSync(root, { recursive: true, force: true });
  });
  const folder = join(root, "parent's checkout");
  const git = (cwd, ...args) => execFileSync("git", args, { ...options, cwd }).trimEnd();
  const run = (action, input, cwd = folder) => JSON.parse(execFileSync(process.execPath,
    [script, action, JSON.stringify(input ?? {})], { ...options, cwd }));
  git(root, "init", `--ref-format=${refFormat}`, "-b", "feature/cart", folder);
  git(folder, "config", "user.name", "Test");
  git(folder, "config", "user.email", "test@example.invalid");
  writeFileSync(join(folder, "tracked"), "committed");
  git(folder, "add", "tracked");
  git(folder, "commit", "-m", "Local work");
  const parent = run("inspect");
  const prepare = (name, source = parent) => {
    const request = run("prepare", { parent: source, name }, source.folder);
    const snapshot = doc();
    snapshot.value ??= {};
    reserveChild(snapshot.value, source, request);
    assert.ok(doc(snapshot).version);
    return request;
  };
  const create = (name, existing = prepare(name), source = parent) =>
    run("create", { parent: source, name, existing }, source.folder);
  return { root, folder, git, run, parent, prepare, create, doc, options };
}

function project(t, refFormat) {
  const repo = fixture(t, refFormat);
  const { run, git, doc, prepare, create } = repo;
  const register = (name, source = { folder: repo.folder, space: "parent" }) => {
    const parent = run("inspect", {}, source.folder);
    const child = { ...create(name, prepare(name, parent), parent), parentSpace: source.space, space: name };
    const { version, value } = doc();
    delete value.pendingForks[child.folder];
    assert.ok(doc({ version, value: { ...value, forks: { ...value?.forks, [child.id]: child } } }).version);
    return child;
  };
  const commit = (cwd, file, text = file) => {
    writeFileSync(join(cwd, file), text);
    git(cwd, "add", "--", file);
    git(cwd, "commit", "-m", file);
    return git(cwd, "rev-parse", "HEAD");
  };
  const child = register("tax");
  const invoke = (action, input, target = child) => run(action, input, target.folder);
  return { ...repo, doc, register, child, commit, invoke };
}

function markProject(doc, options, space, folder, extra = []) {
  const snapshot = doc();
  snapshot.value ??= {};
  snapshot.value.projects = { ...snapshot.value.projects, [space]: true };
  assert.ok(doc(snapshot).version);
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    import { core } from ${JSON.stringify(join(app, "mods/pbogut-tabs/recovery.mjs"))};
    await core("doc.set", { name: "herdr-app", version: 0, value: { spaces: ${JSON.stringify([{ id: space, folder }, ...extra])} } });
  `], options);
}

test("removal uses the immediate parent, including an archived child, and releases its name", t => {
  const { child, register, invoke, commit, git, doc, options } = project(t);
  const leaf = register("receipt", child);
  markProject(doc, options, leaf.space, leaf.folder);
  const preview = () => invoke("check-remove", { space: leaf.space }, leaf);
  const tip = commit(leaf.folder, "receipt");
  assert.throws(preview, /not merged/);
  git(child.folder, "merge", "--ff-only", tip);
  invoke("archive", {}, leaf);
  const request = preview();
  assert.equal(request.target, child.branch);
  assert.equal(request.head, tip);
  invoke("remove", request, leaf);
  assert.ok(!existsSync(leaf.folder));
  assert.equal(git(child.folder, "branch", "--list", leaf.branch), "");
  assert.equal(git(child.folder, "rev-parse", "HEAD"), tip);
  assert.ok(!doc().value.forks[leaf.id]);
  assert.ok(!existsSync(join(child.commonDir, `herdr-fork-${leaf.id}`)));
  assert.notEqual(register("receipt", child).id, leaf.id);
});

test("force removal requires an explicit confirmation of the locked, dirty, unmerged child", t => {
  const { child, folder, git, invoke, commit, doc, options } = project(t);
  markProject(doc, options, child.space, child.folder);
  const input = { space: child.space, offerForce: true };
  const parent = git(folder, "rev-parse", "HEAD");
  const plain = invoke("check-remove", input);
  assert.throws(() => invoke("remove", { ...plain, force: true }), /preview/);
  commit(child.folder, "local");
  writeFileSync(join(child.folder, "tracked"), "modified");
  writeFileSync(join(child.folder, "draft"), "unsaved");
  git(folder, "worktree", "lock", "--reason", "keep for later", child.folder);
  const preview = invoke("check-remove", input);
  assert.match(preview.warnings.join("\n"), /locked.*keep for later.*Uncommitted.*tracked.*draft.*not merged/s);
  assert.throws(() => invoke("remove", preview), /locked/);
  assert.equal(readFileSync(join(child.folder, "draft"), "utf8"), "unsaved");
  const confirmed = { ...preview, force: true };
  commit(child.folder, "newer");
  assert.throws(() => invoke("remove", confirmed), /changed/);
  assert.ok(existsSync(child.folder));
  invoke("remove", { ...invoke("check-remove", input), force: true });
  assert.ok(!existsSync(child.folder));
  assert.equal(git(folder, "branch", "--list", child.branch), "");
  assert.equal(git(folder, "rev-parse", "HEAD"), parent);
  assert.ok(!doc().value.forks[child.id]);
});

test("force removal notices untracked paths beyond the displayed list", t => {
  const { child, invoke, doc, options } = project(t);
  markProject(doc, options, child.space, child.folder);
  for (let i = 0; i < 10; i++) writeFileSync(join(child.folder, `${i}-${"a".repeat(80)}`), "");
  const preview = () => invoke("check-remove", { space: child.space, offerForce: true });
  const before = preview();
  writeFileSync(join(child.folder, "z-draft"), "keep");
  const after = preview();
  assert.deepEqual(before.warnings, after.warnings);
  assert.notEqual(before.warningHash, after.warningHash);
  assert.throws(() => invoke("remove", { ...before, force: true }), /changed/);
  assert.equal(readFileSync(join(child.folder, "z-draft"), "utf8"), "keep");
});

test("force removal compares raw filenames and status before discarding changes", t => {
  const { child, invoke, doc, options } = project(t);
  markProject(doc, options, child.space, child.folder);
  const preview = () => invoke("check-remove", { space: child.space, offerForce: true });
  const file = byte => Buffer.concat([Buffer.from(`${child.folder}/draft`), Buffer.from([byte])]);
  writeFileSync(file(254), "first");
  const before = preview();
  renameSync(file(254), file(255));
  assert.throws(() => invoke("remove", { ...before, force: true }), /changed/);
  const tracked = join(child.folder, "tracked");
  writeFileSync(tracked, "modified");
  const modified = preview();
  rmSync(tracked);
  assert.throws(() => invoke("remove", { ...modified, force: true }), /changed/);
  assert.ok(existsSync(file(255)));
});

test("removal rejects a branch switch during the preview before teardown", t => {
  const { folder, root, run, git, doc, options } = fixture(t);
  const linked = join(root, "topic");
  git(folder, "worktree", "add", "-b", "topic", linked);
  git(folder, "remote", "add", "origin", folder);
  markProject(doc, options, "topic", linked);
  const preview = () => run("check-remove", { space: "topic", offerForce: true }, linked);
  assert.equal(preview().branch, "topic");
  options.env.LINKED = linked;
  git(folder, "config", "remote.origin.uploadpack", 'git -C "$LINKED" switch -q -c other && exec git-upload-pack');
  assert.throws(preview, /checkout changed/);
  assert.equal(git(linked, "branch", "--show-current"), "other");
});

test("force removal compares the advertised origin tip even when fetch fails", t => {
  const { folder, root, run, git, doc, options } = fixture(t);
  const linked = join(root, "topic"), origin = join(root, "remote");
  git(folder, "worktree", "add", "-b", "topic", linked);
  git(folder, "clone", folder, origin);
  git(folder, "remote", "add", "origin", origin);
  markProject(doc, options, "topic", linked);
  writeFileSync(join(root, "git"), `#!/bin/sh
if [ "$1" = fetch ]; then exit 1; fi
exec /usr/bin/git "$@"
`, { mode: 0o700 });
  options.env.PATH = `${root}:${options.env.PATH}`;
  const advance = () => git(origin, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "commit", "--allow-empty", "-m", "remote work");
  advance();
  const preview = run("check-remove", { space: "topic", offerForce: true }, linked);
  assert.ok(preview.warnings[0].includes(git(origin, "rev-parse", "HEAD")));
  advance();
  assert.throws(() => run("remove", { ...preview, force: true }, linked), /changed/);
  assert.ok(existsSync(linked));
});

test("force removal rechecks ignored nested checkouts after contacting origin", t => {
  const { folder, root, run, git, doc, options } = fixture(t);
  const linked = join(root, "topic");
  git(folder, "worktree", "add", "-b", "topic", linked);
  git(folder, "remote", "add", "origin", folder);
  writeFileSync(join(folder, ".git/info/exclude"), "ignored/\n");
  writeFileSync(join(linked, "draft"), "unsaved");
  markProject(doc, options, "topic", linked);
  const request = run("check-remove", { space: "topic", offerForce: true }, linked);
  options.env.NESTED = join(linked, "ignored", ".git");
  git(folder, "config", "remote.origin.uploadpack", 'mkdir -p "$NESTED"; exec git-upload-pack');
  assert.throws(() => run("remove", { ...request, force: true }, linked), /inside this checkout/);
  assert.ok(existsSync(options.env.NESTED));
});

test("force removal protects a nested bare repository and its external linked checkout", t => {
  const { root, child, folder, git, invoke, doc, options } = project(t);
  markProject(doc, options, child.space, child.folder);
  writeFileSync(join(child.folder, "draft"), "unsaved");
  writeFileSync(join(child.commonDir, "info/exclude"), "vendor.git/\n");
  const preview = invoke("check-remove", { space: child.space, offerForce: true });
  const bare = join(child.folder, "vendor.git"), external = join(root, "external");
  git(folder, "clone", "--bare", folder, bare);
  git(bare, "worktree", "add", "-b", "vendor", external);
  const head = git(external, "rev-parse", "HEAD");
  assert.throws(() => invoke("remove", { ...preview, force: true }), /inside this checkout/);
  assert.equal(git(external, "rev-parse", "HEAD"), head);
  git(bare, "worktree", "remove", external);
  renameSync(bare, Buffer.concat([Buffer.from(bare), Buffer.from([255])]));
  assert.throws(() => invoke("check-remove", { space: child.space, offerForce: true }), /inside this checkout/);
});

test("force removal refuses a primary branch in use even when HEAD is detached", t => {
  const { root, folder, git, run, doc, options } = fixture(t);
  const linked = join(root, "duplicate");
  git(folder, "worktree", "add", "--force", linked, "feature/cart");
  markProject(doc, options, "duplicate", linked);
  const preview = () => run("check-remove", { space: "duplicate", offerForce: true }, linked);
  assert.throws(() => git(folder, "rebase", "--root", "--exec", "false"));
  assert.equal(git(folder, "branch", "--show-current"), "");
  assert.throws(preview, /in use by a rebase/);
  git(folder, "rebase", "--abort");
  git(folder, "bisect", "start");
  git(folder, "switch", "--detach");
  assert.throws(preview, /bisect/);
});

test("force removal detects newly hidden files and releases the reservation after a clean failure", t => {
  const { root, child, invoke, commit, git, doc, options } = project(t);
  markProject(doc, options, child.space, child.folder);
  commit(child.folder, "more");
  const preview = () => invoke("check-remove", { space: child.space, offerForce: true });
  git(child.folder, "update-index", "--assume-unchanged", "tracked");
  assert.throws(() => invoke("check-remove", { space: child.space }), error =>
    error.stderr.trim() === `Cannot verify hidden index changes in ${child.folder}.`);
  const before = preview();
  git(child.folder, "update-index", "--assume-unchanged", "more");
  writeFileSync(join(child.folder, "more"), "keep");
  assert.throws(() => invoke("remove", { ...before, force: true }), /changed/);
  writeFileSync(join(child.folder, "draft"), "unsaved");
  const request = preview();
  assert.match(request.warnings.join("\n"), /hidden index.*more.*tracked/);
  writeFileSync(join(root, "git"), `#!/bin/sh
if [ "$1 $2" = "worktree remove" ]; then echo "refused by Git" >&2; exit 1; fi
exec /usr/bin/git "$@"
`, { mode: 0o700 });
  options.env.PATH = `${root}:${options.env.PATH}`;
  assert.throws(() => invoke("remove", { ...request, force: true }), /refused by Git/);
  assert.deepEqual(preview(), request);
  assert.ok(!doc().value.removals[child.space]);
});

test("force removal stops a stuck Git transport even if it ignores TERM", t => {
  const { folder, root, run, git, doc, options } = fixture(t);
  const linked = join(root, "topic");
  git(folder, "worktree", "add", "-b", "topic", linked);
  git(folder, "remote", "add", "origin", folder);
  markProject(doc, options, "topic", linked);
  // Shorten the actual GNU timeout, keeping Git's transport and pipes intact.
  writeFileSync(join(root, "timeout"), '#!/bin/bash\nexec /usr/bin/timeout "${@/12s/1s}"\n', { mode: 0o700 });
  options.env.PATH = `${root}:${options.env.PATH}`;
  options.env.RESULT = join(root, "transport");
  git(folder, "config", "remote.origin.uploadpack",
    'trap "" TERM; echo started > "$RESULT"; sleep 4; echo survived > "$RESULT" #');
  const preview = run("check-remove", { space: "topic", offerForce: true }, linked);
  assert.match(preview.warnings[0], /Cannot verify/);
  assert.equal(readFileSync(options.env.RESULT, "utf8").trim(), "started");
});

test("force removal works without the recorded parent checkout", t => {
  const { child, register, invoke, git, doc, options, folder } = project(t);
  const leaf = register("scratch", child);
  markProject(doc, options, leaf.space, leaf.folder);
  git(folder, "worktree", "remove", child.folder);
  const preview = invoke("check-remove", { space: leaf.space, offerForce: true }, leaf);
  assert.match(preview.warnings[0], /Cannot verify parent.*missing/);
  invoke("remove", { ...preview, force: true }, leaf);
  assert.deepEqual(doc().value.forks, { [child.id]: child });
  assert.ok(git(folder, "branch", "--list", child.branch));
  assert.equal(git(folder, "branch", "--list", leaf.branch), "");
});

test("force removal works offline but refuses the primary checkout, a shared branch or a known default", t => {
  const { root, folder, git, run, doc, options } = fixture(t);
  const linked = join(root, "other checkout"), other = join(root, "shared");
  git(folder, "worktree", "add", "-b", "other", linked);
  markProject(doc, options, "topic", linked);
  const preview = (cwd = linked) => run("check-remove", { space: "topic", offerForce: true }, cwd);
  assert.throws(() => preview(folder), /linked worktrees/);
  const offline = preview();
  assert.match(offline.warnings[0], /Cannot verify the default branch on origin/);
  const remove = () => run("remove", { ...offline, force: true }, linked);
  git(folder, "worktree", "add", "--force", other, "other");
  assert.throws(remove, /checked out elsewhere/);
  git(folder, "worktree", "remove", other);
  git(folder, "remote", "add", "origin", linked);
  assert.throws(remove, /Cannot remove the default branch/);
  git(folder, "remote", "remove", "origin");
  remove();
  assert.ok(!existsSync(linked));
  assert.equal(git(folder, "branch", "--list", "other"), "");
});

test("removal of a regular worktree uses the live origin default and preserves the remote branch", t => {
  const { root, folder, git, run, doc, options } = fixture(t);
  const linked = join(root, "other checkout"), origin = join(root, "origin");
  git(folder, "clone", "--bare", folder, origin);
  git(folder, "remote", "add", "origin", origin);
  git(folder, "worktree", "add", "-b", "other--topic", linked);
  git(linked, "commit", "--allow-empty", "-m", "New");
  git(linked, "push", "-u", "origin", "HEAD:refs/heads/other--topic");
  git(folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/other--topic");
  markProject(doc, options, "topic", linked);
  const preview = () => run("check-remove", { space: "topic" }, linked);
  assert.throws(preview, /not merged/);
  git(origin, "update-ref", "refs/heads/feature/cart", git(linked, "rev-parse", "HEAD"));
  const tree = git(origin, "rev-parse", "HEAD^{tree}");
  const tip = git(origin, "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
    "commit-tree", tree, "-p", "HEAD", "-m", "New on origin");
  git(origin, "update-ref", "refs/heads/feature/cart", tip);
  const request = preview();
  assert.equal(request.target, "origin/feature/cart");
  git(origin, "symbolic-ref", "HEAD", "refs/heads/other--topic");
  assert.throws(() => run("remove", request, linked), /default branch/);
  git(origin, "symbolic-ref", "HEAD", "refs/heads/feature/cart");
  run("remove", request, linked);
  assert.ok(!existsSync(linked));
  assert.equal(git(folder, "branch", "--list", "other--topic"), "");
  assert.throws(() => git(folder, "config", "--get", "branch.other--topic.remote"));
  assert.equal(git(origin, "rev-parse", "other--topic"), request.head);
});

test("removal of a recreated checkout checks origin and retires only its old child registration", t => {
  const { root, folder, child, register, git, invoke, commit, doc, options } = project(t);
  const sibling = register("display");
  const origin = join(root, "origin");
  git(folder, "clone", "--bare", folder, origin);
  git(folder, "remote", "add", "origin", origin);
  const tip = commit(child.folder, "new");
  git(folder, "merge", "--ff-only", tip);
  const recreate = () => {
    git(folder, "worktree", "remove", child.folder);
    git(folder, "worktree", "add", child.folder, child.branch);
  };
  recreate();
  markProject(doc, options, "reopened", child.folder);
  const preview = () => invoke("check-remove", { space: "reopened" });
  assert.throws(preview, /not merged into origin\/feature\/cart/);
  git(folder, "push", "origin", "HEAD");
  const request = preview();
  assert.equal(request.target, "origin/feature/cart");
  assert.notEqual(request.identity, child.identity);
  assert.deepEqual(doc().value.forks[child.id], child);
  recreate();
  assert.throws(() => invoke("remove", request), /confirmed project changed/);
  assert.ok(existsSync(child.folder));
  assert.deepEqual(doc().value.forks[child.id], child);
  invoke("remove", preview());
  assert.ok(!existsSync(child.folder));
  assert.ok(!existsSync(join(child.commonDir, `herdr-fork-${child.id}`)));
  assert.equal(git(folder, "branch", "--list", child.branch), "");
  assert.deepEqual(doc().value.forks, { [sibling.id]: sibling });
  assert.equal(git(sibling.folder, "branch", "--show-current"), sibling.branch);
  assert.notEqual(register("tax").id, child.id);
});

test("removal refuses to retire a child with a moved checkout or a live space", t => {
  const { root, folder, child, invoke, git, doc, options } = project(t);
  const moved = join(root, "moved");
  git(folder, "worktree", "move", child.folder, moved);
  git(moved, "switch", "-c", "experiment");
  git(folder, "worktree", "add", child.folder, child.branch);
  markProject(doc, options, "reopened", child.folder, [{ id: child.space, folder: moved }]);
  const preview = () => invoke("check-remove", { space: "reopened" });
  assert.throws(preview, /original checkout/);
  git(folder, "worktree", "remove", moved);
  assert.throws(preview, /original project space/);
  assert.ok(existsSync(child.folder));
  assert.deepEqual(doc().value.forks[child.id], child);
});

test("removal cannot mistake a changed device number for a recreated checkout", t => {
  const { child, invoke, doc, options } = project(t);
  const snapshot = doc();
  const record = snapshot.value.forks[child.id];
  record.identity = record.identity.replace(/^\d+/, dev => String(BigInt(dev) + 1n));
  writeFileSync(join(child.commonDir, `herdr-fork-${child.id}`), record.identity);
  assert.ok(doc(snapshot).version);
  markProject(doc, options, "reopened", child.folder);
  assert.throws(() => invoke("check-remove", { space: "reopened" }), /filesystem changed/);
});

test("removal of a recreated checkout refuses another space open through a symlink", t => {
  const { root, folder, child, invoke, git, doc, options } = project(t);
  git(folder, "worktree", "remove", child.folder);
  git(folder, "worktree", "add", child.folder, child.branch);
  const alias = join(root, "alias");
  symlinkSync(child.folder, alias);
  markProject(doc, options, "reopened", child.folder, [{ id: "duplicate", folder: alias }]);
  assert.throws(() => invoke("check-remove", { space: "reopened" }), /multiple spaces/);
});

test("removal refuses the primary checkout, a locked child and a pending roll-up", t => {
  const { child, invoke, git, doc, options, run, commit } = project(t);
  markProject(doc, options, child.space, child.folder);
  const snapshot = doc();
  snapshot.value.projects.parent = true;
  assert.ok(doc(snapshot).version);
  assert.throws(() => run("check-remove", { space: "parent" }), /linked worktrees/);
  const preview = () => invoke("check-remove", { space: child.space });
  git(child.folder, "worktree", "lock", child.folder);
  assert.throws(preview, /locked/);
  git(child.folder, "worktree", "unlock", child.folder);
  commit(child.folder, "draft");
  assert.equal(invoke("roll-up").state, "needs-verification");
  assert.throws(preview, /pending operation/);
});

test("removal refuses pending handoffs and ignored nested worktrees", t => {
  const { child, invoke, doc, options, git } = project(t);
  markProject(doc, options, child.space, child.folder);
  const request = invoke("check-remove", { space: child.space });
  const snapshot = doc();
  snapshot.value.forks[child.id].assignment = { task: true, state: "failed" };
  assert.ok(doc(snapshot).version);
  assert.throws(() => invoke("remove", request), /pending child worktree handoff/);
  const retry = doc();
  assert.ok(!retry.value.busy[child.space]);
  delete retry.value.forks[child.id].assignment;
  assert.ok(doc(retry).version);
  const nested = join(child.folder, ".worktrees", "nested");
  writeFileSync(join(child.commonDir, "info/exclude"), ".worktrees/\n");
  git(child.folder, "worktree", "add", "-b", "nested", nested);
  writeFileSync(join(nested, "draft"), "keep");
  assert.equal(git(child.folder, "status", "--porcelain"), "");
  assert.throws(() => invoke("remove", request), /inside this checkout/);
  assert.equal(readFileSync(join(nested, "draft"), "utf8"), "keep");
  git(child.folder, "worktree", "move", nested, join(child.commonDir, "..", "moved"));
  git(child.folder, "init", "-q", nested);
  assert.throws(() => invoke("remove", request), /inside this checkout/);
});

for (const kind of ["original", "recreated"]) test(`interrupted removal of the ${kind} checkout preserves its receipt`, t => {
  const { child, invoke, run, git, doc, options, folder } = project(t);
  if (kind === "recreated") {
    git(folder, "remote", "add", "origin", folder);
    git(folder, "worktree", "remove", child.folder);
    git(folder, "worktree", "add", child.folder, child.branch);
  }
  const id = kind === "recreated" ? "reopened" : child.space;
  markProject(doc, options, id, child.folder);
  const space = { space: id };
  const request = invoke("check-remove", space);
  const lock = join(child.commonDir, `refs/heads/${child.branch}.lock`);
  writeFileSync(lock, "");
  assert.throws(() => invoke("remove", request), /Removal interrupted.*registration/);
  rmSync(lock);
  assert.ok(!existsSync(child.folder));
  assert.ok(doc().value.forks[child.id]);
  const snapshot = doc();
  delete snapshot.value.busy[id];
  assert.ok(doc(snapshot).version);
  assert.throws(() => run("finish-remove", space), /both be gone/);
  assert.equal(git(folder, "rev-parse", child.branch), request.head);
  git(folder, "branch", "-d", child.branch);
  git(folder, "config", `branch.${child.branch}.remote`, "origin");
  assert.throws(() => run("finish-remove", space), /configuration still exists/);
  git(folder, "config", "--remove-section", `branch.${child.branch}`);
  assert.equal(run("finish-remove", space).state, "removed");
  const { value } = doc();
  assert.ok(!value.forks[child.id] && !value.busy[id] && !value.projects[id]);
  assert.ok(!existsSync(join(child.commonDir, `herdr-fork-${child.id}`)));
});

test("removal rechecks dirt, checkout, pending work and even archived descendants", t => {
  const { child, register, invoke, git, doc, options } = project(t);
  markProject(doc, options, child.space, child.folder);
  const request = invoke("check-remove", { space: child.space });
  const remove = () => invoke("remove", request);
  writeFileSync(join(child.folder, "draft"), "keep");
  assert.throws(remove, /Uncommitted work.*draft/);
  rmSync(join(child.folder, "draft"));
  git(child.folder, "switch", "-c", "experiment");
  assert.throws(remove, /changed/);
  git(child.folder, "switch", child.branch);
  const leaf = register("tip", child);
  assert.throws(remove, /tip/);
  invoke("archive", {}, leaf);
  assert.throws(remove, /tip/);
  assert.ok(doc().value.forks[child.id]);
  assert.equal(git(child.folder, "rev-parse", "HEAD"), request.head);
});

test("compare uses the recorded parent and separates committed changes from local edits", t => {
  const { folder, child, parent, commit, invoke, run } = project(t);
  const childTip = commit(child.folder, "tax");
  const parentTip = commit(folder, "receipt");
  writeFileSync(join(child.folder, "tracked"), "work in progress");
  writeFileSync(join(child.folder, "new\nfile"), "local");
  const result = invoke("compare");
  assert.equal(result.parentTip, parentTip);
  assert.equal(result.childTip, childTip);
  assert.equal(result.base, parent.head);
  assert.deepEqual(result.commits, [`${childTip} tax`]);
  assert.match(result.diff, /new file mode/);
  assert.doesNotMatch(result.diff, /receipt|work in progress/);
  assert.deepEqual(result.tracked, [{ path: "tracked", status: " M" }]);
  assert.deepEqual(result.untracked, ["new\nfile"]);
  assert.throws(() => run("compare"), /registered child/);
});

test("update requires clean private work with the original parent and child histories", t => {
  const { child, parent, folder, git, invoke, commit, doc } = project(t);
  assert.equal(invoke("update").state, "already-in-parent");
  const tip = commit(child.folder, "tax");
  writeFileSync(join(child.folder, "local"), "untouched");
  assert.throws(() => invoke("update"), /Uncommitted work.*local/);
  rmSync(join(child.folder, "local"));
  git(folder, "switch", "-c", "experiment");
  assert.throws(() => invoke("update"), /parent worktree or branch changed/);
  git(folder, "switch", parent.branch);
  git(folder, "update-ref", "refs/remotes/origin/other", tip);
  assert.throws(() => invoke("update"), /shared/);
  git(folder, "update-ref", "-d", "refs/remotes/origin/other");
  git(child.folder, "branch", "--set-upstream-to", parent.branch);
  assert.throws(() => invoke("update"), /shared/);
  git(child.folder, "branch", "--unset-upstream");
  assert.equal(doc().value.forks[child.id].operation, undefined);
  const prepared = invoke("update");
  assert.equal(prepared.state, "needs-verification");
  assert.equal(prepared.childTip, tip);
  assert.equal(prepared.parentTip, parent.head);
  assert.equal(invoke("update").operation.id, prepared.id);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
});

test("rebase protects the old series and leaves a dirty parent and unrelated branches untouched", t => {
  const { child, parent, folder, git, invoke, commit, doc } = project(t);
  const original = commit(child.folder, "tax");
  git(child.folder, "branch", "keep", original);
  git(folder, "config", "rebase.updateRefs", "true");
  git(folder, "config", "rebase.autoStash", "true");
  git(folder, "remote", "add", "origin", folder);
  const newer = commit(folder, "receipt");
  writeFileSync(join(folder, "tracked"), "staged");
  git(folder, "add", "tracked");
  writeFileSync(join(folder, "tracked"), "unstaged");
  writeFileSync(join(folder, "mine"), "new");
  const index = readFileSync(join(folder, ".git/index"));
  const prepared = invoke("update");
  assert.equal(prepared.state, "needs-verification");
  assert.equal(prepared.parentTip, newer);
  assert.equal(git(folder, "rev-parse", prepared.recoveryRef), original);
  assert.equal(git(folder, "rev-parse", "keep"), original);
  assert.equal(git(child.folder, "rev-parse", "HEAD^"), newer);
  assert.equal(doc().value.forks[child.id].baseCommit, parent.head);
  assert.match(invoke("compare").rangeDiff, /tax/);
  assert.equal(git(folder, "rev-parse", "HEAD"), newer);
  assert.deepEqual(readFileSync(join(folder, ".git/index")), index);
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), "unstaged");
  assert.equal(readFileSync(join(folder, "mine"), "utf8"), "new");
  assert.equal(git(folder, "stash", "list"), "");
});

for (const action of ["continue", "abort"]) test(`a conflict can ${action} only its own rebase`, t => {
  const { child, folder, git, invoke, commit, doc } = project(t);
  const original = commit(child.folder, "tracked", "tax");
  const newer = commit(folder, "tracked", "receipt");
  const stopped = invoke("update");
  assert.equal(stopped.state, "stopped");
  assert.equal(invoke("compare").operation.id, stopped.id);
  assert.throws(() => invoke("abort", { operation: "another" }), /operation ID/);
  const args = { operation: stopped.id };
  assert.throws(() => invoke("continue", args), /Resolve conflicts/);
  const marker = join(git(child.folder, "rev-parse", "--absolute-git-dir"), "rebase-merge/herdr-operation");
  writeFileSync(marker, "foreign");
  assert.throws(() => invoke(action, args), /does not belong/);
  writeFileSync(marker, stopped.id);
  if (action === "continue") {
    writeFileSync(join(child.folder, "tracked"), "receipt plus tax");
    git(child.folder, "add", "tracked");
    assert.equal(invoke(action, args).state, "needs-verification");
    assert.equal(git(child.folder, "rev-parse", "HEAD^"), newer);
  } else {
    assert.equal(invoke(action, args).state, "aborted");
    assert.equal(git(child.folder, "rev-parse", "HEAD"), original);
    assert.equal(doc().value.forks[child.id].operation, undefined);
  }
  assert.equal(git(folder, "rev-parse", "HEAD"), newer);
  assert.equal(git(folder, "rev-parse", stopped.recoveryRef), original);
});

test("an already applied patch stops instead of silently dropping a child commit", t => {
  const { child, folder, git, invoke, commit } = project(t);
  commit(child.folder, "same");
  git(folder, "commit", "--allow-empty", "-m", "advance");
  commit(folder, "same");
  const stopped = invoke("update");
  assert.equal(stopped.state, "stopped");
  assert.throws(() => invoke("continue", { operation: stopped.id }), /Empty pick/);
  assert.equal(invoke("abort", { operation: stopped.id }).state, "aborted");
});

const checks = [["git", "diff", "--exit-code", "HEAD"]];

function batchProject(t) {
  const repo = project(t);
  const { root, folder, options, doc, run } = repo;
  markProject(doc, options, "parent", folder, [{ id: repo.child.space, folder: repo.child.folder }]);
  // Substitute only the model. The real helper verifies the combined commit
  // and must leave the parent in place until the review process has exited.
  writeFileSync(join(root, "opencode"), `#!/usr/bin/env node
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
assert.deepEqual(args.slice(0, 3), ["run", "--agent", "build"]);
assert(!args.includes("--auto"));
const prompt = args.at(-1);
assert.match(prompt, /Batch verification/);
const expected = JSON.parse(prompt.split("Expected data: ")[1]);
const helper = (action, input = {}) => JSON.parse(execFileSync(process.execPath,
  [${JSON.stringify(script)}, action, JSON.stringify(input)], { stdio: "pipe" }));
const { operation: op, branch, parentBranch, parentTip } = helper("compare");
assert.deepEqual(expected, { branch, parentBranch, operation: op.id, reviewedTip: op.childTip });
if (branch.endsWith("--no-review")) process.exit(0);
const input = { operation: op.id, reviewedTip: op.childTip, checks: ${JSON.stringify(checks)} };
assert.throws(() => helper("verify-roll-up", { ...input, reviewedTip: parentTip }));
if (branch.endsWith("--fails")) input.checks = [["test", "-f", "missing"]];
helper("verify-roll-up", input);
if (branch.endsWith("--crash")) {
  assert.equal(helper("compare").operation.state, "needs-verification");
  assert.throws(() => helper("continue", input), /batch is reviewing/);
  process.exit(1);
}
assert.equal(helper("compare").parentTip, parentTip);
`, { mode: 0o700 });
  options.env.PATH = `${root}:${options.env.PATH}`;
  const preview = (space = "parent", cwd = folder) => run("check-roll-up-all", { space }, cwd);
  const batch = (request = preview()) => run("roll-up-all", request, request.folder);
  return { ...repo, preview, batch };
}

test("batch rolls up grandchildren first, archives only nested work and reviews each new combination", t => {
  const { register, child, commit, git, folder, doc, batch, invoke } = batchProject(t);
  const middle = register("rate", child);
  const deep = register("round", middle);
  const empty = register("empty", child);
  const sibling = register("another");
  commit(sibling.folder, "other");
  commit(deep.folder, "cents");
  commit(child.folder, "tax");
  const results = batch();
  assert.deepEqual(results.map(r => [r.branch, r.state, !!r.archived]), [
    [sibling.branch, "rolled-up", false], [empty.branch, "already-in-parent", true],
    [deep.branch, "rolled-up", true], [middle.branch, "rolled-up", true], [child.branch, "rolled-up", false],
  ], JSON.stringify(results));
  assert.equal(git(folder, "log", "-3", "--format=%s"), "cents\ntax\nother");
  const { forks } = doc().value;
  for (const { id } of [deep, empty, middle]) assert.ok(forks[id].archived);
  for (const { id } of [child, sibling]) assert.ok(!forks[id].archived);
  assert.ok(invoke("compare").lastRollUp.checks[0].passed);
  assert.deepEqual(batch().map(r => r.state), ["already-in-parent", "already-in-parent"]);
});

test("batch skips blocked children, dependent parents and failed reviews while independent work lands", t => {
  const { child, register, commit, invoke, git, folder, batch, prepare } = batchProject(t);
  const dirty = register("dirty", child);
  const ok = register("ok", child);
  const busy = register("busy");
  const crash = register("crash");
  const failed = register("fails");
  const skipped = register("no-review");
  const last = register("z");
  writeFileSync(join(dirty.folder, "note"), "local");
  const pending = prepare("wip", invoke("inspect"));
  commit(ok.folder, "ok");
  commit(busy.folder, "busy");
  const operation = invoke("update", {}, busy);
  commit(crash.folder, "interrupted");
  commit(failed.folder, "fails");
  commit(skipped.folder, "missing");
  commit(last.folder, "last");
  const results = batch();
  const row = f => results.find(r => r.branch === f.branch);
  assert.match(row(dirty).reason, /Uncommitted work/);
  assert.match(row(pending).reason, /Pending creation/);
  assert.match(row(child).reason, /dirty.*wip/);
  assert.equal(row(ok).archived, true);
  assert.match(row(busy).reason, /already pending/);
  assert.deepEqual(invoke("compare", {}, busy).operation, operation);
  assert.match(row(crash).reason, /review failed/);
  assert.equal(invoke("compare", {}, crash).operation, undefined);
  assert.match(row(failed).reason, /checks failed/);
  assert.match(row(skipped).reason, /did not verify/);
  assert.equal(invoke("compare", {}, skipped).operation, undefined);
  assert.equal(row(last).state, "rolled-up");
  assert.equal(git(folder, "log", "-2", "--format=%s"), "last\nLocal work");
  assert.equal(readFileSync(join(dirty.folder, "note"), "utf8"), "local");
});

test("batch skips conflicts and overlapping edits without starting a rebase or stashing", t => {
  const { child, register, commit, git, folder, batch, invoke, preview } = batchProject(t);
  const stale = preview();
  const overlap = register("overlap");
  const last = register("z");
  assert.throws(() => batch(stale), /list changed/);
  commit(child.folder, "tracked", "tax");
  commit(folder, "tracked", "receipt");
  commit(overlap.folder, "draft");
  writeFileSync(join(folder, "draft"), "keep me");
  commit(last.folder, "last");
  const results = batch();
  assert.match(results[0].reason, /overlap/);
  assert.match(results[1].reason, /Rebase conflict/);
  assert.equal(results[2].state, "rolled-up");
  assert.equal(git(folder, "stash", "list"), "");
  assert.equal(readFileSync(join(folder, "draft"), "utf8"), "keep me");
  for (const f of [child, overlap]) assert.equal(invoke("compare", {}, f).operation, undefined);
});

test("batch stops at the selected parent and ignores archived and unrelated registrations", t => {
  const { child, register, commit, git, folder, batch, preview, invoke, doc, parent } = batchProject(t);
  const sibling = register("outside");
  const active = register("active", child);
  const archived = register("done", child);
  invoke("archive", {}, archived);
  const snapshot = doc();
  snapshot.value.projects[child.space] = true;
  assert.ok(doc(snapshot).version);
  commit(sibling.folder, "outside");
  const tip = commit(active.folder, "inside");
  const request = preview(child.space, child.folder);
  assert.throws(() => preview("parent", child.folder), /no longer matches/);
  assert.equal(request.count, 1);
  assert.deepEqual(batch(request), [{ branch: active.branch, parentBranch: child.branch, state: "rolled-up" }]);
  assert.equal(git(child.folder, "rev-parse", "HEAD"), tip);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  assert.deepEqual(invoke("compare").blockingChildren, [active.branch]);
  assert.ok(invoke("compare", {}, archived).archived);
  assert.ok(!invoke("compare", {}, sibling).lastRollUp);
});

test("a reviewer crash after rebase preserves the range for manual review and cannot advance the parent", t => {
  const { register, commit, git, folder, batch, invoke } = batchProject(t);
  const child = register("crash");
  const original = commit(child.folder, "new");
  const parent = commit(folder, "checkpoint");
  assert.match(batch()[0].reason, /Resume in the child/);
  const { operation, rangeDiff } = invoke("compare", {}, child);
  assert.equal(operation.originalTip, original);
  assert.equal(git(child.folder, "rev-parse", operation.recoveryRef), original);
  assert.ok(rangeDiff.includes("new"));
  assert.equal(operation.batchChecks, undefined);
  assert.equal(invoke("continue", { operation: operation.id }, child).state, "needs-verification");
  assert.equal(git(folder, "rev-parse", "HEAD"), parent);
});

test("direct creation requires the live reservation and the registered parent branch and receipt", t => {
  const { child, invoke, git, doc, parent } = project(t);
  const request = { parent: invoke("inspect"), name: "next" };
  const existing = invoke("prepare", request);
  const add = () => invoke("create", { ...request, existing });
  assert.throws(add, /reservation changed/);
  const snapshot = doc();
  reserveChild(snapshot.value, request.parent, { ...existing, id: child.id });
  assert.ok(doc(snapshot).version);
  assert.throws(add, /reservation changed/);
  git(child.folder, "switch", "-c", "experiment");
  assert.throws(() => invoke("prepare", { ...request, parent: invoke("inspect") }), /registered parent/);
  git(child.folder, "switch", child.branch);
  writeFileSync(join(parent.commonDir, `herdr-fork-${child.id}`), "stale");
  assert.throws(() => invoke("prepare", request), /receipt/);
  assert.equal(git(child.folder, "branch", "--list", existing.branch), "");
});

test("a pending integration or archive invalidates creation even with an earlier preview", t => {
  const { doc, child, commit, invoke, git } = project(t);
  commit(child.folder, "local");
  const parent = invoke("inspect");
  const request = { parent, name: "next" };
  const preview = invoke("prepare", request);
  const stale = doc();
  reserveChild(stale.value, parent, preview);
  const op = invoke("roll-up");
  assert.equal(doc(stale).conflict, true);
  for (const reason of [/pending roll-up/, /Reopen/]) {
    assert.throws(() => reserveChild(doc().value, parent, preview), reason);
    assert.throws(() => invoke("prepare", request), reason);
    assert.throws(() => invoke("create", { ...request, existing: preview }), reason);
    if (!doc().value.forks[child.id].archived) {
      invoke("continue", { operation: op.id, checks });
      invoke("archive");
    }
  }
  assert.equal(git(child.folder, "branch", "--list", preview.branch), "");
});

test("a reservation that wins the version race prevents rebase and verification", t => {
  const { doc, root, child, folder, git, commit, invoke, options } = project(t);
  const tip = commit(child.folder, "tax");
  const base = commit(folder, "receipt");
  const parent = invoke("inspect");
  const pending = invoke("prepare", { parent, name: "next" });
  const snapshot = doc();
  reserveChild(snapshot.value, parent, pending);
  // A second client saves the reservation just before the first doc.set.
  writeFileSync(join(root, "hc"), `#!/usr/bin/env node
const { spawn, execFileSync } = require("node:child_process");
process.env.PATH = process.env.ORIGINAL_PATH;
process.stdin.once("data", data => {
  if (JSON.parse(data).method === "doc.set")
    execFileSync(process.execPath, [process.env.DOC, process.env.SNAPSHOT]);
  const hc = spawn("hc", ["connect"], { stdio: ["pipe", "inherit", "inherit"] });
  hc.stdin.write(data);
  process.stdin.pipe(hc.stdin);
});
`, { mode: 0o700 });
  Object.assign(options.env, { ORIGINAL_PATH: options.env.PATH, PATH: `${root}:${options.env.PATH}`,
    DOC: join(app, "mods/pbogut-tabs/documents.mjs"), SNAPSHOT: JSON.stringify(snapshot) });
  assert.throws(() => invoke("roll-up", { checks }), /tax--next \(pending\)/);
  options.env.PATH = options.env.ORIGINAL_PATH;
  assert.equal(doc().value.forks[child.id].operation, undefined);
  assert.equal(git(child.folder, "for-each-ref", "refs/herdr/child-worktrees"), "");
  assert.equal(git(child.folder, "rev-parse", "HEAD"), tip);
  assert.equal(git(folder, "rev-parse", "HEAD"), base);
});

test("pending and closed children block integration and archive even after roll-up", t => {
  const { child, run, invoke, doc, register, commit, git, folder, parent } = project(t);
  const middle = commit(child.folder, "middle");
  const leaf = register("detail", child);
  const pending = run("prepare", { parent: invoke("inspect"), name: "next" }, child.folder);
  const snapshot = doc();
  snapshot.value.pendingForks = { [pending.folder]: pending };
  delete snapshot.value.forks[leaf.id].space;
  assert.ok(doc(snapshot).version);
  const result = invoke("compare");
  assert.equal(result.childTip, middle);
  assert.deepEqual(result.blockingChildren, [leaf.branch, `${pending.branch} (pending)`]);
  for (const action of ["update", "roll-up", "archive"])
    assert.throws(() => invoke(action, { checks }), /tax--detail.*tax--next \(pending\)/);
  const tip = commit(leaf.folder, "detail");
  assert.equal(invoke("roll-up", { checks }, leaf).head, tip);
  assert.equal(git(child.folder, "rev-parse", "HEAD"), tip);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  assert.throws(() => invoke("roll-up"), /tax--detail/);
  assert.equal(invoke("archive", {}, leaf).state, "archived");
  assert.deepEqual(invoke("compare").blockingChildren, [`${pending.branch} (pending)`]);
  assert.throws(() => invoke("update"), /tax--next \(pending\)/);
  assert.equal(doc().value.forks[child.id].operation, undefined);
});

test("archive requires clean integrated work and reopening restores the immediate parent guard", t => {
  const { child, register, invoke, commit, git, folder, options } = project(t);
  const leaf = register("detail", child);
  const tip = commit(leaf.folder, "detail");
  assert.throws(() => invoke("archive", {}, leaf), /Integrate .* before archiving/);
  const op = invoke("roll-up", {}, leaf);
  assert.throws(() => invoke("archive", {}, leaf), /pending operation/);
  assert.equal(invoke("continue", { operation: op.id, checks }, leaf).head, tip);
  writeFileSync(join(leaf.folder, "notes"), "draft");
  assert.throws(() => invoke("archive", {}, leaf), /Uncommitted work.*notes/);
  rmSync(join(leaf.folder, "notes"));
  assert.throws(() => invoke("archive", { child: child.id }, leaf), /status changed/);
  assert.equal(invoke("archive", {}, leaf).state, "archived");
  execFileSync("hc", ["server", "stop"], options);
  assert.deepEqual(invoke("compare", {}, leaf).archived, { childTip: tip, parentTip: tip });
  assert.throws(() => invoke("update", {}, leaf), /Reopen/);
  assert.equal(git(leaf.folder, "branch", "--show-current"), leaf.branch);
  const ready = invoke("roll-up");
  assert.throws(() => invoke("reopen", {}, leaf), /pending roll-up/);
  assert.equal(invoke("continue", { operation: ready.id, checks }).head, tip);
  assert.equal(git(folder, "rev-parse", "HEAD"), tip);
  assert.equal(invoke("archive").state, "archived");
  assert.throws(() => invoke("reopen", {}, leaf), /Reopen feature\/cart--tax before/);
  assert.equal(invoke("reopen").state, "reopened");
  assert.equal(invoke("reopen", {}, leaf).state, "reopened");
  assert.throws(() => invoke("roll-up"), /tax--detail/);
});

test("a parent rebase leaves the archived checkout intact and prevents unsafe reactivation", t => {
  const { folder, child, register, invoke, commit, git } = project(t);
  const leaf = register("detail", child);
  const tip = commit(leaf.folder, "detail");
  invoke("roll-up", { checks }, leaf);
  invoke("archive", {}, leaf);
  commit(folder, "receipt");
  const rolled = invoke("roll-up", { checks });
  assert.equal(rolled.state, "rolled-up");
  assert.notEqual(rolled.head, tip);
  assert.throws(() => invoke("reopen", {}, leaf), /History changed since archive/);
  assert.equal(invoke("compare", {}, leaf).archived.childTip, tip);
  assert.equal(git(leaf.folder, "rev-parse", "HEAD"), tip);
  assert.deepEqual(invoke("compare").blockingChildren, []);
});

test("update records the checks for the combined commit and leaves the parent alone", t => {
  const { child, folder, git, invoke, commit, doc } = project(t);
  commit(child.folder, "tax");
  const parentTip = commit(folder, "receipt");
  assert.throws(() => invoke("update", { checks: [] }), /argument arrays/);
  const failed = invoke("update", { checks: [["test", "-f", "missing"]] });
  assert.equal(failed.state, "verification-failed");
  assert.equal(failed.checks[0].passed, false);
  assert.equal(git(folder, "rev-parse", "HEAD"), parentTip);
  const updated = invoke("continue", { operation: failed.id, checks: [["test", "-f", "receipt"], ["test", "-f", "tax"]] });
  assert.equal(updated.state, "updated");
  assert.equal(updated.parentTip, parentTip);
  assert.equal(updated.childTip, git(child.folder, "rev-parse", "HEAD"));
  assert.equal(updated.checks.length, 2);
  assert.equal(git(folder, "rev-parse", "HEAD"), parentTip);
  const record = doc().value.forks[child.id];
  assert.equal(record.operation, undefined);
  assert.deepEqual(record.lastUpdate, updated);
  commit(folder, "discount");
  assert.equal(invoke("update", { checks }).state, "updated");
});

test("roll up to parent requires passing checks, preserves commits and accepts later work", t => {
  const { child, parent, folder, git, invoke, commit, doc } = project(t);
  const first = commit(child.folder, "tax");
  const second = commit(child.folder, "receipt");
  const ready = invoke("roll-up");
  assert.equal(ready.state, "needs-verification");
  const args = { operation: ready.id };
  assert.equal(invoke("continue", args).state, "needs-verification");
  assert.equal(invoke("continue", { ...args, checks: [["false"]] }).state, "verification-failed");
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  const rolled = invoke("continue", { ...args, checks });
  assert.equal(rolled.state, "rolled-up");
  assert.equal(rolled.head, second);
  assert.equal(git(folder, "rev-parse", "HEAD^"), first);
  assert.equal(git(folder, "rev-parse", "HEAD"), second);
  assert.equal(invoke("roll-up", { checks }).state, "already-in-parent");
  const newer = commit(folder, "receipt-v2");
  commit(child.folder, "discount");
  const next = invoke("roll-up", { checks });
  assert.equal(next.state, "rolled-up");
  assert.equal(git(folder, "rev-parse", "HEAD^"), newer);
  assert.equal(git(folder, "log", "--format=%s", `${parent.head}..HEAD`), "discount\nreceipt-v2\nreceipt\ntax");
  const record = doc().value.forks[child.id];
  assert.deepEqual(record.lastRollUp, next);
  assert.equal(record.operation, undefined);
  assert.equal(record.baseCommit, parent.head);
});

// A roll-up started by the previous helper can still be waiting on Core.
function previousParentWait({ child, doc, invoke, git }) {
  const ready = invoke("roll-up");
  git(child.folder, "diff", "--exit-code", "HEAD");
  const snapshot = doc();
  const waiting = { ...ready, state: "waiting-for-parent", checks: [{ program: "git", passed: true }],
    parentChanges: { id: child.id, tracked: [], untracked: ["local"], stash: false } };
  snapshot.value.forks[child.id].operation = waiting;
  assert.ok(doc(snapshot).version);
  return waiting;
}

test("a previous parent wait resumes automatically using the current edits", t => {
  const repo = project(t);
  const { folder, child, commit, invoke, git } = repo;
  const tip = commit(child.folder, "tracked", "incoming");
  writeFileSync(join(folder, "local"), "scratch");
  const waiting = previousParentWait(repo);
  writeFileSync(join(folder, "tracked"), "new local edit");
  const result = invoke("continue", { operation: waiting.id, reviewedTip: tip, checks });
  assert.equal(result.state, "parent-conflicts");
  assert.equal(result.head, tip);
  assert.equal(result.parentChanges, undefined);
  assert.equal(git(folder, "show", `${result.parentStash.oid}:tracked`), "new local edit");
});

test("roll-up detects a switched parent and repeats verification after a checkpoint", t => {
  const { folder, parent, child, git, commit, invoke, options } = project(t);
  fastRetries(options);
  commit(child.folder, "tax");
  git(folder, "config", "merge.autoStash", "true");
  writeFileSync(join(folder, "tracked"), "work in progress");
  const waiting = invoke("roll-up");
  assert.equal(waiting.state, "needs-verification");
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), "work in progress");
  assert.equal(git(folder, "stash", "list"), "");
  const args = { operation: waiting.id, reviewedTip: waiting.childTip, checks };
  git(folder, "switch", "-c", "experiment");
  assert.throws(() => invoke("continue", args), /parent worktree or branch changed/);
  git(folder, "switch", parent.branch);
  const newer = commit(folder, "tracked", "parent work");
  const ready = invoke("continue", args);
  assert.equal(ready.state, "needs-verification");
  assert.equal(ready.parentTip, newer);
  assert.equal(git(folder, "rev-parse", "HEAD"), newer);
  assert.equal(invoke("continue", { operation: ready.id, reviewedTip: ready.childTip, checks }).state, "rolled-up");
});

test("roll-ups leave unrelated staging, edits and scratch files in place automatically", t => {
  const { root, child, folder, git, commit, invoke } = project(t);
  const tip = commit(child.folder, "tax");
  git(folder, "config", "merge.autoStash", "true");
  writeFileSync(join(folder, "tracked"), "staged");
  git(folder, "add", "tracked");
  writeFileSync(join(folder, "tracked"), "temporary workaround");
  writeFileSync(join(folder, "my\nnotes"), "reference");
  const before = git(folder, "status", "--porcelain", "-z");
  writeFileSync(join(folder, ".git/hooks/post-merge"), '#!/bin/sh\ncp tracked "$HOME/at-merge"\n', { mode: 0o700 });
  const rolled = invoke("roll-up", { checks });
  assert.equal(rolled.head, tip);
  assert.equal(rolled.parentChanges, undefined);
  assert.equal(readFileSync(join(root, "at-merge"), "utf8"), "temporary workaround");
  assert.equal(git(folder, "status", "--porcelain", "-z"), before);
  assert.equal(git(folder, "show", ":tracked"), "staged");
  assert.equal(readFileSync(join(folder, "my\nnotes"), "utf8"), "reference");
  assert.equal(git(folder, "stash", "list"), "");
  commit(child.folder, "receipt");
  assert.equal(invoke("roll-up", { checks }).state, "rolled-up");
  assert.equal(git(folder, "status", "--porcelain", "-z"), before);
});

test("automatic handling of parent edits preserves child, index and verification checks", t => {
  const { child, folder, parent, git, invoke, commit } = project(t);
  commit(child.folder, "tax");
  writeFileSync(join(folder, "notes"), "local");
  const args = { operation: invoke("roll-up").id, checks };
  writeFileSync(join(child.folder, "scratch"), "child");
  assert.throws(() => invoke("continue", args), /Uncommitted work.*scratch/);
  rmSync(join(child.folder, "scratch"));
  git(folder, "update-index", "--skip-worktree", "tracked");
  assert.throws(() => invoke("continue", args), /hidden index/);
  git(folder, "update-index", "--no-skip-worktree", "tracked");
  assert.equal(invoke("continue", { ...args, checks: [["false"]] }).state, "verification-failed");
  assert.equal(invoke("continue", { operation: args.operation }).state, "verification-failed");
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
});

test("a new parent edit before stashing triggers an automatic recheck", t => {
  const { root, folder, child, git, commit, invoke, options } = project(t);
  fastRetries(options);
  const text = "one\n2\n3\n4\n5\n6\n7\n8\nnine\n";
  commit(folder, "tracked", text);
  git(child.folder, "merge", "--ff-only", "feature/cart");
  const tip = commit(child.folder, "tracked", text.replace("one", "incoming"));
  writeFileSync(join(folder, "tracked"), text.replace("nine", "mine"));
  // The helper has inspected the parent paths when it takes the stash lock.
  writeFileSync(join(root, "flock"), `#!/bin/sh
PATH="$ORIGINAL_PATH"
case $(readlink /proc/$$/fd/3) in
  */herdr-stash.lock) echo scratch > "$PARENT/new notes" ;;
esac
exec flock "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PARENT = folder;
  options.env.PATH = `${root}:${options.env.PATH}`;
  const result = invoke("roll-up", { checks });
  assert.equal(result.state, "rolled-up");
  assert.equal(result.retries, 1);
  assert.equal(result.head, tip);
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), text.replace("one", "incoming").replace("nine", "mine"));
  assert.equal(readFileSync(join(folder, "new notes"), "utf8"), "scratch\n");
  assert.equal(git(folder, "stash", "list"), "");
});

test("overlapping edits use a temporary stash and restore staging, scratch files and earlier stashes", t => {
  const { child, folder, git, commit, invoke } = project(t);
  const text = "start\n1\n2\n3\n4\n5\n6\n7\n8\nend\n";
  commit(folder, "tracked", text);
  git(child.folder, "merge", "--ff-only", "feature/cart");
  const tip = commit(child.folder, "tracked", text.replace("start", "incoming"));
  writeFileSync(join(folder, "tracked"), "other work");
  git(folder, "stash", "push", "-m", "unrelated");
  const earlier = git(folder, "rev-parse", "refs/stash");
  const staged = text.replace("end", "staged");
  writeFileSync(join(folder, "tracked"), staged);
  git(folder, "add", "tracked");
  writeFileSync(join(folder, "tracked"), staged + "working\n");
  writeFileSync(join(folder, "notes"), "scratch");
  const ready = invoke("roll-up");
  const rolled = invoke("continue", { operation: ready.id, reviewedTip: tip, checks });
  assert.equal(rolled.state, "rolled-up");
  assert.equal(rolled.head, tip);
  assert.equal(rolled.parentStash, undefined);
  assert.equal(git(folder, "show", ":tracked"), staged.replace("start", "incoming").trimEnd());
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), staged.replace("start", "incoming") + "working\n");
  assert.equal(readFileSync(join(folder, "notes"), "utf8"), "scratch");
  assert.deepEqual(git(folder, "stash", "list", "--format=%H").split("\n"), [rolled.retainedStash, earlier]);
});

for (const staged of [false, true]) test(`stash conflicts leave the roll-up applied and resume only restoration (staged: ${staged})`, t => {
  const { child, folder, git, commit, invoke, register } = project(t);
  const sibling = register("fee");
  const tip = commit(child.folder, "tracked", "incoming");
  writeFileSync(join(folder, "tracked"), "workaround");
  if (staged) git(folder, "add", "tracked");
  const { detail, ...result } = invoke("roll-up", { checks });
  assert.equal(result.state, "parent-conflicts");
  assert.equal(result.head, tip);
  assert.equal(git(folder, "rev-parse", "HEAD"), tip);
  const stash = result.parentStash.oid;
  assert.equal(git(folder, "show", `${stash}:tracked`), "workaround");
  assert.equal(git(folder, "show", ":2:tracked"), "incoming");
  assert.equal(git(folder, "show", ":3:tracked"), "workaround");
  const args = { operation: result.id };
  assert.deepEqual(invoke("compare").operation, result);
  assert.ok(!JSON.stringify(result).includes("workaround"));
  assert.equal(invoke("roll-up").state, "in-progress");
  assert.throws(() => invoke("abort", args), /restore/i);
  const resolved = { ...args, restored: stash, restoreTip: tip };
  assert.throws(() => invoke("continue", resolved), /unresolved/);
  writeFileSync(join(folder, "tracked"), "both");
  git(folder, "add", "tracked");
  commit(sibling.folder, "fee");
  assert.match(invoke("roll-up", { checks }, sibling).reason, /restore/i);
  assert.equal(invoke("continue", args).state, "parent-conflicts");
  assert.throws(() => invoke("continue", { ...args, restored: tip }), /stash/i);
  assert.throws(() => invoke("continue", { ...resolved, restoreTip: result.parentTip }), /parent commit/);
  assert.equal(invoke("continue", resolved).head, tip);
  assert.equal(git(folder, "show", ":tracked"), "both");
  assert.equal(git(folder, "stash", "list"), "");
  assert.equal(invoke("compare").lastRollUp.state, "rolled-up");
});

test("a local untracked file at an incoming path remains available after the roll-up", t => {
  const { child, folder, git, commit, invoke } = project(t);
  const tip = commit(child.folder, "tax", "new file");
  writeFileSync(join(folder, "tax"), "scratch");
  const result = invoke("roll-up", { checks });
  assert.equal(result.state, "parent-conflicts");
  assert.equal(result.head, tip);
  assert.equal(readFileSync(join(folder, "tax"), "utf8"), "new file");
  assert.equal(git(folder, "show", `${result.parentStash.oid}^3:tax`), "scratch");
  assert.equal(invoke("continue", { operation: result.id }).state, "parent-conflicts");
  assert.equal(git(folder, "rev-parse", "refs/stash"), result.parentStash.oid);
});

test("a failed fast-forward returns the parent's local edits before waiting", t => {
  const { root, child, folder, parent, git, commit, invoke, options } = project(t);
  commit(child.folder, "tracked", "incoming");
  writeFileSync(join(folder, "tracked"), "local");
  writeFileSync(join(root, "git"), `#!/bin/sh
export PATH="$ORIGINAL_PATH"
if [ "$1" = merge ]; then exit 1; fi
exec git "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${root}:${options.env.PATH}`;
  const retry = invoke("roll-up", { checks });
  assert.equal(retry.state, "waiting-for-parent");
  assert.match(retry.reason, /restored/);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), "local");
  assert.equal(git(folder, "stash", "list"), "");
});

for (const moved of [false, true]) test(`lost stash push reply never starts a merge on resume (parent moved: ${moved})`, t => {
  const { root, child, folder, parent, git, commit, invoke, options } = project(t);
  commit(child.folder, "tracked", "incoming");
  writeFileSync(join(folder, "tracked"), "workaround");
  writeFileSync(join(root, "git"), `#!/bin/sh
export PATH="$ORIGINAL_PATH"
if [ "$1 $2" = "stash push" ]; then
  git "$@" || exit 1
  echo "lost stash reply" >&2
  exit 1
fi
exec git "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${root}:${options.env.PATH}`;
  assert.throws(() => invoke("roll-up", { checks }), /lost stash reply/);
  const { operation } = invoke("compare");
  assert.equal(operation.state, "restoring-parent");
  assert.equal(operation.parentStash.oid, undefined);
  assert.equal(git(folder, "status", "--porcelain"), "");
  let head = parent.head;
  let retry;
  if (moved) {
    head = commit(folder, "other");
    const pending = invoke("continue", { operation: operation.id });
    assert.equal(pending.state, "parent-conflicts");
    assert.equal(pending.restoreTip, head);
    assert.equal(pending.head, undefined);
    const confirmation = { operation: operation.id, restored: pending.parentStash.oid, restoreTip: head };
    head = commit(folder, "more");
    const refreshed = invoke("continue", confirmation);
    assert.equal(refreshed.state, "parent-conflicts");
    assert.equal(refreshed.restoreTip, head);
    assert.throws(() => invoke("continue", confirmation), /parent commit/);
    writeFileSync(join(folder, "tracked"), git(folder, "show", `${confirmation.restored}:tracked`));
    retry = invoke("continue", { ...confirmation, restoreTip: head });
  } else retry = invoke("continue", { operation: operation.id });
  assert.equal(retry.state, "waiting-for-parent");
  assert.equal(git(folder, "rev-parse", "HEAD"), head);
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), "workaround");
  assert.equal(git(folder, "stash", "list"), "");
});

for (const duplicate of [false, true]) test(`a successful merge driver cannot silently discard edits (duplicate context: ${duplicate})`, t => {
  const { child, folder, git, commit, invoke } = project(t);
  git(folder, "config", "merge.keep.driver", "true");
  writeFileSync(join(folder, ".git/info/attributes"), "tracked merge=keep\n");
  const contents = line => duplicate ? `intro\na\nb\nc\n${line}\nd\ne\nf\n\na\nb\nc\nworkaround\nd\ne\nf\n` : `${line}\n`;
  if (duplicate) {
    commit(folder, "tracked", contents("base"));
    git(child.folder, "merge", "--ff-only", "feature/cart");
  }
  const tip = commit(child.folder, "tracked", contents("incoming"));
  writeFileSync(join(folder, "tracked"), contents("workaround"));
  const result = invoke("roll-up", { checks });
  assert.equal(result.state, "parent-conflicts");
  assert.equal(result.head, tip);
  assert.equal(git(folder, "status", "--porcelain"), "");
  assert.equal(git(folder, "show", "refs/stash:tracked"), contents("workaround").trimEnd());
});

test("cleanup refuses to remove a stash pushed by another client after the stack check", t => {
  const { child, folder, root, git, commit, invoke, options } = project(t);
  commit(child.folder, "tracked", "incoming");
  writeFileSync(join(folder, "tracked"), "workaround");
  const pending = invoke("roll-up", { checks });
  writeFileSync(join(folder, "tracked"), "both");
  git(folder, "restore", "--staged", "--", "tracked");
  writeFileSync(join(root, "git"), `#!/bin/sh
export PATH="$ORIGINAL_PATH"
if [ "$1" = update-ref ] && [ "$4" = refs/stash ]; then
  echo unrelated > "$OTHER/notes"
  git -C "$OTHER" stash push -u -m other || exit 1
fi
exec git "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${root}:${options.env.PATH}`;
  options.env.OTHER = child.folder;
  const done = invoke("continue", { operation: pending.id, restored: pending.parentStash.oid, restoreTip: pending.head });
  assert.equal(done.state, "rolled-up");
  assert.equal(done.retainedStash, pending.parentStash.oid);
  assert.equal(git(folder, "show", "stash@{0}^3:notes"), "unrelated");
  assert.equal(git(folder, "rev-parse", "stash@{1}"), pending.parentStash.oid);
});

test("roll-up leaves unrelated files in the same new directory alone", t => {
  const { child, folder, commit, invoke } = project(t);
  for (const dir of [child.folder, folder]) mkdirSync(join(dir, "notes"));
  const tip = commit(child.folder, "notes/guide");
  writeFileSync(join(folder, "notes/reference"), "scratch");
  assert.equal(invoke("roll-up", { checks }).head, tip);
  assert.equal(readFileSync(join(folder, "notes/reference"), "utf8"), "scratch");
});

test("an automatic parent stash cannot overwrite an ignored file", t => {
  const { child, folder, parent, git, commit, invoke } = project(t);
  commit(child.folder, "tracked", "incoming");
  commit(child.folder, "private");
  writeFileSync(join(folder, ".git/info/exclude"), "private\n");
  writeFileSync(join(folder, "private"), "ignored");
  writeFileSync(join(folder, "tracked"), "workaround");
  assert.throws(() => invoke("roll-up", { checks }), /overwritten at private/);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  assert.equal(readFileSync(join(folder, "private"), "utf8"), "ignored");
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), "workaround");
  assert.equal(git(folder, "stash", "list"), "");
});

test("interruption after a dirty roll-up resumes the exact stash once, even below a newer stash", async t => {
  const { root, child, folder, git, commit, invoke, options } = project(t);
  const text = "one\n2\n3\n4\n5\n6\n7\n8\nnine\n";
  commit(folder, "tracked", text);
  git(child.folder, "merge", "--ff-only", "feature/cart");
  const tip = commit(child.folder, "tracked", text.replace("one", "incoming"));
  writeFileSync(join(folder, "tracked"), text.replace("nine", "mine"));
  writeFileSync(join(folder, ".git/hooks/post-merge"), `#!/bin/sh
echo merged >> "$HOME/merges"
for i in $(seq 1 200); do
  if [ -f "$HOME/release" ]; then exit 0; fi
  sleep 0.02
done
exit 1
`, { mode: 0o700 });
  const helper = spawn(process.execPath, [script, "roll-up", JSON.stringify({ checks })],
    { env: options.env, cwd: child.folder, stdio: "ignore" });
  await t.waitFor(() => assert.ok(existsSync(join(root, "merges"))), { timeout: 5000 });
  const exit = once(helper, "exit");
  helper.kill("SIGKILL");
  await exit;
  writeFileSync(join(root, "release"), "");
  const { operation } = invoke("compare");
  assert.equal(operation.state, "restoring-parent");
  assert.equal(git(folder, "rev-parse", "HEAD"), tip);
  writeFileSync(join(child.folder, "extra"), "other work");
  git(child.folder, "stash", "push", "-u", "-m", "someone else");
  const newer = git(folder, "rev-parse", "refs/stash");
  const result = invoke("continue", { operation: operation.id });
  assert.equal(result.state, "rolled-up");
  assert.equal(result.retainedStash, operation.parentStash.oid);
  assert.equal(git(folder, "rev-parse", "refs/stash"), newer);
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), text.replace("one", "incoming").replace("nine", "mine"));
  assert.equal(readFileSync(join(root, "merges"), "utf8"), "merged\n");
});

test("a child commit made during verification cannot ride along on an earlier result", t => {
  const { folder, parent, child, git, commit, invoke } = project(t);
  commit(child.folder, "tax");
  assert.throws(() => invoke("roll-up", { checks: [["git", "commit", "--allow-empty", "-m", "late"]] }),
    /child commit changed/);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  assert.equal(invoke("compare").operation.state, "needs-verification");
});

for (const nested of [false, true]) test(`siblings rebase and test together, then only the losing sibling retries (nested: ${nested})`, async t => {
  const { root, parent, git, commit, register, child, options, doc, invoke } = project(t);
  fastRetries(options);
  const folder = nested ? child.folder : parent.folder;
  const children = nested ? [register("fee", child), register("receipt", child)] : [child, register("receipt")];
  for (const c of children) commit(c.folder, c.name);
  const initial = commit(folder, "discount");
  const barrier = join(root, "barrier");
  writeFileSync(barrier, `#!/bin/sh
set -eu
branch=$(git branch --show-current)
name=\${branch##*--}
marker="$HOME/$1-$name"
git rev-parse HEAD >> "$marker"
peer=receipt
if [ "$name" = receipt ]; then peer=${children[0].name}; fi
for i in $(seq 1 200); do
  if [ -f "$HOME/$1-$peer" ]; then exit 0; fi
  sleep 0.02
done
exit 3
`, { mode: 0o700 });
  writeFileSync(join(parent.commonDir, "hooks/pre-rebase"), '#!/bin/sh\nexec "$HOME/barrier" rebase\n', { mode: 0o700 });
  const results = await Promise.all(children.map(async c => {
    const { stdout } = await promisify(execFile)(process.execPath, [script, "roll-up",
      JSON.stringify({ checks: [[barrier, "test"]] })], { ...options, cwd: c.folder });
    return JSON.parse(stdout);
  }));
  assert.deepEqual(results.map(r => r.state), ["rolled-up", "rolled-up"]);
  const [first, second] = results.sort((a, b) => a.attempt - b.attempt);
  assert.equal(first.parentTip, initial);
  assert.equal(second.parentTip, first.head);
  assert.equal(second.attempt, 2);
  assert.equal(git(folder, "rev-parse", "HEAD"), second.head);
  assert.equal(git(folder, "rev-parse", "HEAD^^"), initial);
  if (nested) {
    assert.equal(git(parent.folder, "rev-parse", "HEAD"), parent.head);
    assert.deepEqual(invoke("compare").blockingChildren.sort(), children.map(c => c.branch).sort());
    invoke("archive", {}, children[0]);
    assert.throws(() => invoke("roll-up"), /tax--receipt/);
    invoke("archive", {}, children[1]);
    assert.equal(invoke("roll-up", { checks }).head, second.head);
  }
  const { forks } = doc().value;
  for (const c of children) {
    const rolled = forks[c.id].lastRollUp;
    assert.equal(forks[c.id].operation, undefined);
    for (const stage of ["rebase", "test"]) {
      const tips = readFileSync(join(root, `${stage}-${c.name}`), "utf8").trim().split("\n");
      assert.equal(tips.length, rolled.attempt);
      assert.equal(tips.at(-1), stage === "test" ? rolled.head : rolled.originalTip);
    }
  }
});

test("a parent advance inside git merge triggers a fresh rebase and checks", t => {
  const { root, child, folder, git, commit, invoke, options } = project(t);
  commit(child.folder, "tax");
  fastRetries(options);
  writeFileSync(join(root, "git"), `#!/bin/sh
PATH="$ORIGINAL_PATH"
if [ "$1" = merge ] && mkdir "$HOME/moved" 2>/dev/null; then
  git commit --allow-empty -m advance || exit 1
fi
exec git "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${root}:${options.env.PATH}`;
  const result = invoke("roll-up", { checks: [["sh", "-c", 'git rev-parse HEAD >> "$HOME/checked"']] });
  assert.equal(result.state, "rolled-up");
  assert.equal(result.retries, 1);
  assert.equal(git(folder, "log", "-2", "--format=%s"), "tax\nadvance");
  assert.equal(readFileSync(join(root, "checked"), "utf8"), `${result.originalTip}\n${result.head}\n`);
});

test("a persistent lock exhausts exactly 50 retries", t => {
  const { folder, parent, git, child, commit, invoke, options } = project(t);
  fastRetries(options);
  commit(child.folder, "tax");
  const lock = join(folder, ".git", "refs", "heads", `${parent.branch}.lock`);
  writeFileSync(lock, "");
  const paused = invoke("roll-up", { checks });
  assert.equal(paused.state, "retry-limit");
  assert.equal(paused.retries, 50);
  assert.match(paused.reason, /50 retries.*locked/);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  assert.ok(existsSync(lock));
});

test("a moving parent bounds retries without reusing checks from a previous tip", t => {
  const { folder, git, child, commit, invoke, options, doc } = project(t);
  fastRetries(options);
  commit(child.folder, "tax");
  const ready = invoke("roll-up");
  const snapshot = doc();
  snapshot.value.forks[child.id].operation.retries = 48;
  assert.ok(doc(snapshot).version);
  const moving = [["git", "-C", folder, "commit", "--allow-empty", "-m", "advance"]];
  const paused = invoke("continue", { operation: ready.id, checks: moving });
  assert.equal(paused.state, "retry-limit");
  assert.equal(paused.attempt, 3);
  assert.equal(paused.retries, 50);
  assert.match(paused.reason, /50.*parent/i);
  assert.deepEqual(invoke("compare").operation, paused);
  assert.equal(git(folder, "log", "-1", "--format=%s"), "advance");
  const result = invoke("continue", { operation: paused.id, checks });
  assert.equal(result.state, "rolled-up");
  assert.equal(result.attempt, 4);
  assert.equal(result.retries, 1);
  assert.equal(git(folder, "log", "-1", "--format=%s"), "tax");
});

test("a roll-up reviewed in OpenCode pauses for review of a new combined commit", t => {
  const { folder, git, child, commit, invoke, options } = project(t);
  fastRetries(options);
  const original = commit(child.folder, "tax");
  const ready = invoke("roll-up");
  assert.equal(invoke("compare").supportsReviewedTip, true);
  assert.throws(() => invoke("continue", { operation: ready.id, rebaseOnly: true }), /rebase state changed/);
  const args = { operation: ready.id, reviewedTip: original };
  assert.throws(() => invoke("continue", args), /Continue with checks/);
  assert.throws(() => invoke("continue", { ...args, reviewedTip: child.baseCommit, checks }), /Compare again/);
  const moving = [["git", "-C", folder, "commit", "--allow-empty", "-m", "sibling"]];
  const retry = invoke("continue", { ...args, checks: moving });
  assert.equal(retry.state, "needs-verification");
  assert.notEqual(retry.childTip, original);
  assert.equal(retry.parentTip, git(folder, "rev-parse", "HEAD"));
  assert.equal(git(folder, "rev-parse", "HEAD^"), child.baseCommit);
  const { operation } = invoke("compare");
  assert.equal(operation.id, retry.id);
  assert.throws(() => invoke("continue", { ...args, operation: retry.id, checks }), /Compare again/);
  const rolled = invoke("continue", { operation: retry.id, reviewedTip: retry.childTip, checks });
  assert.equal(rolled.state, "rolled-up");
  assert.equal(rolled.head, retry.childTip);
});

test("resuming the last scheduled retry still rebases and requires review of the new tip", async t => {
  const { child, folder, git, commit, invoke, options, doc } = project(t);
  const tip = commit(child.folder, "tax");
  writeFileSync(join(folder, "local"), "work");
  const ready = previousParentWait({ child, doc, invoke, git });
  assert.equal(ready.state, "waiting-for-parent");
  commit(folder, "local");
  const snapshot = doc();
  snapshot.value.forks[child.id].operation.retries = 49;
  assert.ok(doc(snapshot).version);
  const helper = spawn(process.execPath, [script, "continue", JSON.stringify({
    operation: ready.id, reviewedTip: tip, checks,
  })], { env: options.env, cwd: child.folder });
  t.after(() => helper.kill());
  await t.waitFor(() => assert.equal(invoke("compare").operation.state, "retrying"), { timeout: 5000 });
  const exit = once(helper, "exit");
  helper.kill();
  await exit;
  fastRetries(options);
  // The initial Core read also needs a retry. The saved count must never
  // exceed 50 or compare and abort would reject the operation.
  writeFileSync(join(options.env.HOME, "hc"), `#!/bin/sh
PATH="$ORIGINAL_PATH"
if mkdir "$HOME/reconnected" 2>/dev/null; then exit 1; fi
exec hc "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${options.env.HOME}:${options.env.PATH}`;
  const next = invoke("continue", { operation: ready.id, checks });
  assert.equal(next.state, "needs-verification");
  assert.equal(next.retries, 50);
  assert.notEqual(next.childTip, tip);
  assert.equal(git(folder, "rev-parse", "HEAD"), next.parentTip);
  assert.equal(invoke("continue", { operation: next.id, checks }).state, "needs-verification");
  const rolled = invoke("continue", { operation: next.id, reviewedTip: next.childTip, checks });
  assert.equal(rolled.head, next.childTip);
});

test("reviewed roll-ups keep retrying across new operation IDs and a Core restart", t => {
  const { folder, child, commit, invoke, git, options } = project(t);
  fastRetries(options);
  commit(child.folder, "tax");
  let op = invoke("roll-up");
  const moving = [["git", "-C", folder, "commit", "--allow-empty", "-m", "sibling"]];
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.equal(op.state, "needs-verification");
    assert.equal(op.attempt, attempt);
    op = invoke("continue", { operation: op.id, reviewedTip: op.childTip, checks: moving });
  }
  execFileSync("hc", ["server", "stop"], options);
  op = invoke("compare").operation;
  assert.equal(op.state, "needs-verification");
  assert.equal(op.retries, 3);
  assert.equal(op.attempt, 4);
  const parentTip = git(folder, "rev-parse", "HEAD");
  const next = invoke("continue", { operation: op.id, reviewedTip: op.childTip, checks });
  assert.equal(next.state, "rolled-up");
  assert.equal(next.attempt, 4);
  assert.equal(next.parentTip, parentTip);
});

// Exercise the skill's decisions with the real helper and Core. No model or
// provider is involved: the fixture supplies the resolution or pauses for input.
function shop(t) {
  const repo = project(t);
  const { child, folder, git, commit } = repo;
  const pricing = "exports.tax = price => price / 10;\n";
  commit(child.folder, "pricing.cjs", pricing);
  git(folder, "merge", "--ff-only", child.branch);
  return { ...repo, pricing };
}

test("update resumes an interrupted API rename and tests both the renamed API and the receipt", t => {
  const { folder, child, commit, git, invoke, options, pricing } = shop(t);
  const receipt = "exports.receipt = price => `Tax: ${exports.tax(price)}`;\n";
  commit(child.folder, "pricing.cjs", pricing + receipt);
  const renamed = pricing.replace("exports.tax", "exports.salesTax");
  const parentTip = commit(folder, "pricing.cjs", renamed);
  const stopped = invoke("update");
  assert.equal(stopped.state, "stopped");
  execFileSync("hc", ["server", "stop"], options);
  const { operation } = invoke("compare");
  assert.equal(operation.id, stopped.id);
  assert.equal(operation.action, "update");
  assert.match(git(child.folder, "rebase", "--show-current-patch"), /exports.receipt/);
  assert.match(git(child.folder, "diff", operation.base, operation.parentTip, "--"), /salesTax/);
  writeFileSync(join(child.folder, "pricing.cjs"), renamed + receipt.replace("exports.tax", "exports.salesTax"));
  git(child.folder, "add", "--", "pricing.cjs");
  assert.equal(invoke("continue", { operation: operation.id, rebaseOnly: true }).state, "needs-verification");
  const combined = invoke("compare");
  assert.match(combined.rangeDiff, /pricing\.cjs/);
  assert.match(combined.diff, /exports\.receipt.*exports\.salesTax/);
  const result = invoke("continue", {
    operation: combined.operation.id, reviewedTip: combined.operation.childTip,
    checks: [["node", "-e", `const {salesTax, receipt} = require("./pricing.cjs");
      if (salesTax(90) !== 9 || receipt(90) !== "Tax: 9") process.exit(1);`]],
  });
  assert.equal(result.state, "updated");
  assert.equal(git(folder, "rev-parse", "HEAD"), parentTip);
  assert.equal(readFileSync(join(folder, "pricing.cjs"), "utf8"), renamed);
});

test("an ambiguous discount rule can be demonstrated and left pending after a clean rebase", t => {
  const { folder, child, commit, git, invoke, options } = shop(t);
  commit(child.folder, "receipt.cjs", "module.exports = price => require('./pricing.cjs').tax(price);");
  const parentTip = commit(folder, "checkout.cjs",
    "module.exports = (price, discount) => require('./pricing.cjs').tax(price - discount);");
  const ready = invoke("roll-up");
  assert.equal(ready.state, "needs-verification");
  const tax = file => Number(execFileSync(process.execPath, ["-e", `console.log(require('./${file}.cjs')(100, 10))`],
    { ...options, cwd: child.folder }));
  assert.equal(tax("checkout"), 9);
  assert.equal(tax("receipt"), 10);
  assert.equal(invoke("compare").operation.id, ready.id);
  assert.equal(git(folder, "rev-parse", "HEAD"), parentTip);
});

test("clean replay with a failing receipt behaviour test leaves the parent unchanged", t => {
  const { folder, child, commit, git, invoke, options } = shop(t);
  commit(child.folder, "receipt.cjs", "module.exports = price => `Tax: ${require('./pricing.cjs').tax(price)}`;");
  const check = ["node", "-e", `if (require("./receipt.cjs")(90) !== "Tax: 9") process.exit(1);`];
  execFileSync(process.execPath, check.slice(1), { ...options, cwd: child.folder });
  const parentTip = commit(folder, "pricing.cjs", "exports.tax = price => ({ amount: price / 10 });\n");
  assert.equal(invoke("roll-up").state, "needs-verification");
  const { operation } = invoke("compare");
  const failed = invoke("continue", {
    operation: operation.id, reviewedTip: operation.childTip, checks: [check],
  });
  assert.equal(failed.state, "verification-failed");
  assert.equal(failed.checks[0].exit, 1);
  assert.equal(git(folder, "rev-parse", "HEAD"), parentTip);
  assert.equal(invoke("compare").operation.id, operation.id);
});

test("a concurrent merge that already contains the verified child completes the roll-up", t => {
  const { root, child, folder, git, invoke, commit, options } = project(t);
  const tip = commit(child.folder, "tax");
  writeFileSync(join(root, "git"), `#!/bin/sh
PATH="$ORIGINAL_PATH"
if [ "$1" = merge ]; then
  git "$@" && git commit --allow-empty -m advance
  exit 1
fi
exec git "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${root}:${options.env.PATH}`;
  const result = invoke("roll-up", { checks });
  assert.equal(result.state, "rolled-up");
  assert.equal(result.head, git(folder, "rev-parse", "HEAD"));
  assert.equal(git(folder, "rev-parse", "HEAD^"), tip);
  assert.equal(invoke("compare").operation, undefined);
});

test("lost acknowledgement after the fast-forward reconciles even after more work on both sides", t => {
  const { root, child, parent, folder, git, invoke, commit, doc, options } = project(t);
  const tip = commit(child.folder, "tax");
  const path = options.env.PATH;
  writeFileSync(join(root, "git"), `#!/bin/sh
export PATH="$ORIGINAL_PATH"
if [ "$1" = merge ]; then
  git "$@" || exit 1
  touch "$HOME/disconnect"
  exit 0
fi
if [ -f "$HOME/disconnect" ]; then
  echo "lost reply" >&2
  exit 1
fi
exec git "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = path;
  options.env.PATH = `${root}:${path}`;
  assert.throws(() => invoke("roll-up", { checks }), /lost reply/);
  options.env.PATH = path;
  assert.equal(doc().value.forks[child.id].operation.state, "verified");
  assert.equal(git(folder, "rev-parse", "HEAD"), tip);
  const newer = commit(folder, "other");
  commit(child.folder, "later");
  const recovered = invoke("roll-up");
  assert.equal(recovered.state, "rolled-up");
  assert.equal(recovered.childTip, tip);
  assert.equal(recovered.parentTip, parent.head);
  assert.equal(recovered.head, newer);
  assert.equal(doc().value.forks[child.id].operation, undefined);
  assert.equal(git(folder, "rev-parse", "HEAD"), newer);
  assert.equal(invoke("compare").commits.length, 1);
});

test("ignored data survives collisions in both the child and the parent worktree", t => {
  const { child, folder, git, commit, invoke } = project(t);
  commit(child.folder, "tax");
  const parentTip = commit(folder, "receipt");
  writeFileSync(join(folder, ".git/info/exclude"), "tax\nreceipt\n");
  writeFileSync(join(child.folder, "receipt"), "private");
  assert.throws(() => invoke("roll-up", { checks }), /overwritten at receipt/);
  assert.equal(readFileSync(join(child.folder, "receipt"), "utf8"), "private");
  rmSync(join(child.folder, "receipt"));
  mkdirSync(join(folder, "tax"));
  writeFileSync(join(folder, "tax/local"), "preserve");
  assert.throws(() => invoke("roll-up", { checks }), /overwritten at tax/);
  assert.equal(readFileSync(join(folder, "tax/local"), "utf8"), "preserve");
  assert.equal(git(folder, "rev-parse", "HEAD"), parentTip);
});

for (const lose of ["completion", "counter"]) test(`Core downtime and a lost ${lose} write reply`, t => {
  const { root, child, folder, git, commit, invoke, options, doc } = project(t);
  const tip = commit(child.folder, "tax");
  fastRetries(options);
  if (lose === "counter") {
    writeFileSync(join(folder, "local"), "work");
    const waiting = previousParentWait({ child, doc, invoke, git });
    options.env.PENDING = waiting.id;
    rmSync(join(folder, "local"));
  }
  writeFileSync(join(root, "hc"), `#!/usr/bin/python3
import json, os, subprocess, sys
from pathlib import Path
os.environ["PATH"] = os.environ["ORIGINAL_PATH"]
if sys.argv[1:] != ["connect"]:
    os.execvp("hc", ["hc", *sys.argv[1:]])
line = sys.stdin.readline()
request = json.loads(line)
log = Path.home() / "calls"
calls = log.read_text() if log.exists() else ""
if not calls:
    log.write_text("offline")
    sys.exit(1)
if request["method"] == "doc.set":
    if "PENDING" not in os.environ and calls.count("conflict") < 5:
        log.write_text(calls + " conflict")
        print(json.dumps({"id": 1, "error": {"message": "raced", "data": {"kind": "conflict"}}}))
        sys.exit()
proc = subprocess.Popen(["hc", "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
proc.stdin.write(line)
proc.stdin.flush()
reply = proc.stdout.readline()
proc.terminate()
proc.wait()
if ("lastRollUp" in line or "waiting-for-parent" in line) and "lost" not in calls:
    assert "result" in json.loads(reply)
    log.write_text(calls + " lost")
    sys.exit(1)
print(reply, end="")
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${root}:${options.env.PATH}`;
  if (lose === "counter") {
    const result = invoke("continue", { operation: options.env.PENDING, checks: [["false"]], reviewedTip: tip });
    assert.equal(result.state, "verification-failed");
    assert.equal(result.reviewRequired, true);
    assert.equal(result.retries, 2);
    assert.equal(readFileSync(join(root, "calls"), "utf8"), "offline lost");
    assert.equal(git(folder, "rev-parse", "HEAD"), child.baseCommit);
    return;
  }
  writeFileSync(join(folder, ".git/hooks/post-merge"), '#!/bin/sh\necho merged >> "$HOME/merges"\n', { mode: 0o700 });
  const result = invoke("roll-up", { checks });
  assert.equal(result.state, "rolled-up");
  assert.equal(result.head, tip);
  assert.equal(result.retries, 2);
  assert.equal(readFileSync(join(root, "calls"), "utf8"), "offline conflict conflict conflict conflict conflict lost");
  assert.equal(readFileSync(join(root, "merges"), "utf8"), "merged\n");
  assert.equal(git(folder, "rev-parse", "HEAD"), tip);
  assert.deepEqual(doc().value.forks[child.id].lastRollUp, result);
});

test("a Core outage cannot turn failed verification into a passing retry", t => {
  const { root, child, parent, folder, git, commit, invoke, options } = project(t);
  commit(child.folder, "tax");
  fastRetries(options);
  writeFileSync(join(root, "hc"), `#!/bin/sh
PATH="$ORIGINAL_PATH"
if [ -f "$HOME/checked" ] && mkdir "$HOME/offline" 2>/dev/null; then exit 1; fi
exec hc "$@"
`, { mode: 0o700 });
  options.env.ORIGINAL_PATH = options.env.PATH;
  options.env.PATH = `${root}:${options.env.PATH}`;
  const result = invoke("roll-up", { checks: [["sh", "-c",
    'echo attempt >> "$HOME/checked"; test -d "$HOME/offline"']] });
  assert.equal(result.state, "verification-failed");
  assert.equal(result.retries, 1);
  assert.equal(readFileSync(join(root, "checked"), "utf8"), "attempt\n");
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
});

test("a child index lock cannot preserve stale checks or prevent cancellation", async t => {
  const { child, parent, folder, git, commit, invoke, options, doc } = project(t);
  commit(child.folder, "tax");
  writeFileSync(join(folder, "local"), "unfinished");
  const ready = previousParentWait({ child, doc, invoke, git });
  rmSync(join(folder, "local"));
  const lock = join(git(child.folder, "rev-parse", "--absolute-git-dir"), "index.lock");
  writeFileSync(lock, "");
  const helper = spawn(process.execPath, [script, "continue", JSON.stringify({
    operation: ready.id, checks: [["false"]],
  })], { env: options.env, cwd: child.folder });
  t.after(() => helper.kill());
  await t.waitFor(() => assert.equal(invoke("compare").operation.retries, 1), { timeout: 5000 });
  const pending = invoke("compare").operation;
  assert.equal(pending.state, "needs-verification");
  assert.equal(pending.checks, undefined);
  assert.equal(invoke("abort", { operation: pending.id }).state, "aborted");
  assert.ok(existsSync(lock));
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
});

test("parent lock and Git lock share the limit, including after stopping and resuming", async t => {
  const { child, parent, folder, git, commit, invoke, options, doc } = project(t);
  const tip = commit(child.folder, "tax");
  const ready = invoke("roll-up");
  const snapshot = doc();
  snapshot.value.forks[child.id].operation.retries = 48;
  assert.ok(doc(snapshot).version);
  const index = join(folder, ".git/index.lock");
  const lock = openSync(join(folder, ".git/herdr-parent.lock"), "w");
  try {
    execFileSync("flock", ["-n", "3"], { ...options, stdio: ["ignore", "pipe", "pipe", lock] });
    const helper = spawn(process.execPath, [script, "continue", JSON.stringify({ operation: ready.id, checks })],
      { env: options.env, cwd: child.folder });
    t.after(() => helper.kill());
    await t.waitFor(() => assert.equal(invoke("compare").operation.retries, 49), { timeout: 5000 });
    assert.match(invoke("compare").operation.reason, /Another client/);
    const exit = once(helper, "exit");
    helper.kill();
    await exit;
  } finally {
    closeSync(lock);
  }
  fastRetries(options);
  writeFileSync(index, "");
  const result = invoke("continue", { operation: ready.id });
  assert.equal(result.state, "retry-limit");
  assert.equal(result.retries, 50);
  assert.match(result.reason, /50.*index.lock/);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  rmSync(index);
  assert.equal(invoke("continue", { operation: ready.id }).head, tip);
});

test("roll-up waits ten seconds between a parent task and confirmed unsaved Neovim buffers", async t => {
  const { root, folder, parent, child, git, options, commit, invoke } = project(t);
  const hc = (...args) => execFileSync("hc", args, { ...options, cwd: folder });
  const tip = commit(child.folder, "tax");
  const task = JSON.parse(hc("run", "--bg", "--json", "--label", "herdr.space=parent",
    "--label", "pbogut.task.state=running", "--", "sleep", "60"));
  const vim = join(script, "../executable_herdr-app-vim");
  writeFileSync(join(root, "herdr-app-vim"), '#!/bin/sh\nexec bash "$VIM_SOURCE" "$@"\n', { mode: 0o700 });
  options.env.VIM_SOURCE = vim;
  options.env.PATH = `${root}:${options.env.PATH}`;
  const started = Date.now();
  const helper = promisify(execFile)(process.execPath, [script, "roll-up",
    JSON.stringify({ checks: [["sh", "-c", 'git rev-parse HEAD >> "$HOME/checked"']] })],
    { ...options, cwd: child.folder, timeout: 35000 });
  t.after(() => helper.child.kill());
  const pending = () => invoke("compare").operation;
  await t.waitFor(() => assert.match(pending().reason, /active task/), { timeout: 5000 });
  assert.equal(pending().state, "retrying");
  for (const [cwd, role] of [[folder, "parent"], [child.folder, "child"]])
    execFileSync("flock", ["-n", join(git(cwd, "rev-parse", "--absolute-git-dir"), `herdr-${role}.lock`), "true"], options);
  hc("kill", task.address);
  const draft = join(root, "draft");
  const editor = JSON.parse(hc("run", "--bg", "--json", "--label", "herdr.space=parent", "--",
    "env", "HERDR_APP_SPACE_ID=parent", "bash", vim, "--start", "-u", "NONE", "-i", "NONE",
    "+call setline(1, 'draft')", draft));
  let socket;
  await t.waitFor(() => {
    const fg = JSON.parse(hc("get", editor.address, "--json")).foreground;
    assert.equal(fg?.name, "nvim");
    socket = fg.argv[fg.argv.indexOf("--listen") + 1];
    assert.equal(execFileSync("nvim", ["--server", socket, "--remote-expr", "&modified"], options).trim(), "1");
    return true;
  }, { timeout: 5000 });
  await t.waitFor(() => assert.match(pending().reason, /unsaved Neovim buffers/), { timeout: 15000, interval: 400 });
  assert.ok(Date.now() - started >= 10000);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  execFileSync("nvim", ["--server", socket, "--remote-expr", "execute('write')"], options);
  assert.equal(readFileSync(draft, "utf8").trim(), "draft");
  const result = JSON.parse((await helper).stdout);
  assert.equal(result.head, tip);
  assert.equal(result.retries, 2);
  assert.ok(Date.now() - started >= 20000);
  assert.equal(readFileSync(join(root, "checked"), "utf8"), `${tip}\n`);
  hc("kill", editor.address);
});

test("roll-up still waits for a non-editor program in a split of the parent's nvim tab", async t => {
  const { root, folder, parent, child, git, doc, options, commit, invoke } = project(t);
  markProject(doc, options, child.space, child.folder, [
    { id: "parent", folder, tabs: [{ id: "editing", name: "nvim" }] },
  ]);
  const hc = (...args) => execFileSync("hc", args, { ...options, cwd: folder });
  const split = JSON.parse(hc("run", "--bg", "--json", "--label", "herdr.space=parent",
    "--label", "herdr.tab=editing", "--", "sleep", "60"));
  await t.waitFor(() => JSON.parse(hc("get", split.address, "--json")).foreground?.name === "sleep");
  writeFileSync(join(root, "herdr-app-vim"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  options.env.PATH = `${root}:${options.env.PATH}`;
  commit(child.folder, "tax");
  fastRetries(options, 1500);
  const helper = promisify(execFile)(process.execPath, [script, "roll-up", JSON.stringify({ checks })],
    { ...options, cwd: child.folder });
  t.after(() => helper.child.kill());
  await t.waitFor(() => assert.equal(invoke("compare").operation?.state, "retrying"), { timeout: 5000 });
  const pending = invoke("compare").operation;
  assert.match(pending.reason, /Cannot verify.*idle/);
  assert.equal(invoke("abort", { operation: pending.id }).state, "aborted");
  hc("kill", split.address);
  await assert.rejects(helper, /recorded child worktree changed/);
  assert.equal(invoke("compare").operation, undefined);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
});

test("roll-up proceeds when the parent Neovim socket is missing or the check times out", async t => {
  const { root, folder, child, git, options, commit, invoke } = project(t);
  const hc = (...args) => execFileSync("hc", args, { ...options, cwd: folder });
  // An editor started from a shell has no Herdr socket.
  const editor = JSON.parse(hc("run", "--bg", "--json", "--label", "herdr.space=parent", "--",
    "nvim", "-u", "NONE", "-i", "NONE"));
  await t.waitFor(() => JSON.parse(hc("get", editor.address, "--json")).foreground?.name === "nvim");
  options.env.PATH = `${root}:${options.env.PATH}`;
  options.env.VIM_SOURCE = join(script, "../executable_herdr-app-vim");
  writeFileSync(join(root, "herdr-app-vim"), `#!/bin/sh
echo "$3" > "$HOME/checked"
if [ "$SLOW_CHECK" = 1 ]; then exec sleep 30; fi
exec bash "$VIM_SOURCE" "$@"
`, { mode: 0o700 });
  for (const slow of ["0", "1"]) {
    options.env.SLOW_CHECK = slow;
    const tip = commit(child.folder, `tax-${slow}`);
    const result = invoke("roll-up", { checks });
    assert.equal(readFileSync(join(root, "checked"), "utf8").trim(), editor.address);
    rmSync(join(root, "checked"));
    assert.equal(result.state, "rolled-up");
    assert.equal(git(folder, "rev-parse", "HEAD"), tip);
  }
  hc("kill", editor.address);
});

test("fresh checks requested while waiting invalidate a previous success", t => {
  const { child, parent, folder, git, commit, invoke, doc } = project(t);
  commit(child.folder, "tax");
  writeFileSync(join(folder, "local"), "unfinished");
  const waiting = previousParentWait({ child, doc, invoke, git });
  rmSync(join(folder, "local"));
  const args = { operation: waiting.id };
  assert.equal(invoke("continue", { ...args, checks: [["false"]] }).state, "verification-failed");
  assert.equal(invoke("continue", args).state, "verification-failed");
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  assert.equal(invoke("continue", { ...args, checks }).state, "rolled-up");
});

test("an index lock cannot prevent abort before Git starts a recorded rebase", t => {
  const { child, folder, git, commit, invoke } = project(t);
  const tip = commit(child.folder, "tax");
  commit(folder, "receipt");
  writeFileSync(join(folder, ".git/hooks/pre-rebase"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  assert.throws(() => invoke("roll-up"), /pre-rebase/);
  const { operation } = invoke("compare");
  assert.equal(operation.state, "rebasing");
  git(child.folder, "update-ref", "-d", operation.recoveryRef, tip);
  const index = join(git(child.folder, "rev-parse", "--absolute-git-dir"), "index.lock");
  writeFileSync(index, "");
  assert.equal(invoke("abort", { operation: operation.id }).state, "aborted");
  assert.equal(git(child.folder, "rev-parse", "HEAD"), tip);
  assert.equal(git(child.folder, "for-each-ref", operation.recoveryRef), "");
  assert.ok(existsSync(index));
});

test("restart before or after rebase recognizes actual Git progress without replaying picks", t => {
  const { child, folder, git, commit, invoke, doc } = project(t);
  const original = commit(child.folder, "tax");
  const newer = commit(folder, "receipt");
  const guard = join(folder, ".git/hooks/pre-rebase");
  writeFileSync(guard, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  assert.throws(() => invoke("roll-up"), /pre-rebase/);
  const before = doc();
  const op = before.value.forks[child.id].operation;
  assert.equal(op.state, "rebasing");
  assert.equal(git(child.folder, "rev-parse", "HEAD"), original);
  rmSync(guard);
  // Simulate interruption just after Core granted the operation.
  git(child.folder, "update-ref", "-d", op.recoveryRef, original);
  const ready = invoke("continue", { operation: op.id });
  assert.equal(ready.state, "needs-verification");
  // Restore the snapshot from just before Git ran as if the response was lost.
  assert.ok(doc({ version: doc().version, value: before.value }).version);
  const rolled = invoke("continue", { operation: op.id, checks });
  assert.equal(rolled.head, ready.childTip);
  assert.equal(git(folder, "rev-parse", "HEAD^"), newer);
  assert.equal(git(folder, "rev-parse", rolled.recoveryRef), original);
});

test("a rewind, an unrelated Git operation or a replacement checkout prevents the fast-forward", t => {
  const { child, folder, git, commit, invoke, parent } = project(t);
  commit(child.folder, "tax");
  const advanced = commit(folder, "receipt");
  const ready = invoke("roll-up");
  const args = { operation: ready.id, checks };
  git(folder, "reset", "--hard", parent.head);
  assert.throws(() => invoke("continue", args), /rewound/);
  git(folder, "reset", "--hard", advanced);
  const cherry = join(folder, ".git/CHERRY_PICK_HEAD");
  writeFileSync(cherry, ready.childTip);
  assert.throws(() => invoke("continue", args), /CHERRY_PICK_HEAD/);
  assert.equal(readFileSync(cherry, "utf8"), ready.childTip);
  rmSync(cherry);
  git(folder, "worktree", "remove", child.folder);
  git(folder, "worktree", "add", child.folder, child.branch);
  assert.throws(() => invoke("continue", args), /child worktree changed/);
  assert.equal(git(folder, "rev-parse", "HEAD"), advanced);
});

test("a second client waits for the child lock and still rejects unexpected merge commits", async t => {
  const { child, folder, git, commit, invoke, doc, options } = project(t);
  commit(child.folder, "tax");
  const held = openSync(join(git(child.folder, "rev-parse", "--absolute-git-dir"), "herdr-child.lock"), "w");
  let helper;
  try {
    execFileSync("flock", ["-n", "3"], { ...options, stdio: ["ignore", "pipe", "pipe", held] });
    fastRetries(options, 100);
    const marker = join(options.env.HOME, "contended");
    writeFileSync(join(options.env.HOME, "flock"), `#!/bin/sh
PATH="$ORIGINAL_PATH"
flock "$@" && exit 0
touch "$HOME/contended"
exit 1
`, { mode: 0o700 });
    options.env.ORIGINAL_PATH = options.env.PATH;
    options.env.PATH = `${options.env.HOME}:${options.env.PATH}`;
    helper = promisify(execFile)(process.execPath, [script, "roll-up"], { ...options, cwd: child.folder });
    await t.waitFor(() => assert.ok(existsSync(marker)), { timeout: 5000 });
    assert.equal(doc().value.forks[child.id].operation, undefined);
  } finally {
    closeSync(held);
  }
  const pending = JSON.parse((await helper).stdout);
  assert.ok(pending.retries >= 1);
  invoke("abort", { operation: pending.id });
  git(child.folder, "switch", "-c", "experiment");
  commit(child.folder, "experiment");
  git(child.folder, "switch", child.branch);
  git(child.folder, "merge", "--no-ff", "-m", "Merge experiment", "experiment");
  assert.throws(() => invoke("roll-up", { checks }), /merge commits/);
  assert.equal(doc().value.forks[child.id].operation, undefined);
  assert.equal(git(folder, "rev-parse", "HEAD"), child.baseCommit);
});

test("verification checks the checkout between commands and shares no command arguments", t => {
  const { child, parent, folder, git, commit, invoke, doc } = project(t);
  commit(child.folder, "tax");
  assert.throws(() => invoke("roll-up", { checks: [
    ["git", "switch", "--detach", parent.head], ["test", "!", "-e", "tax"], ["git", "switch", child.branch],
  ] }), /named branch/);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
  git(child.folder, "switch", child.branch);
  const args = { operation: invoke("compare").operation.id };
  const marker = "dummy-private-argument";
  assert.equal(invoke("continue", { ...args, checks: [["false", marker]] }).state, "verification-failed");
  assert.equal(invoke("continue", { ...args, checks: [[`npm test -- --token=${marker}`]] }).state, "verification-failed");
  assert.ok(!JSON.stringify(doc()).includes(marker));
  assert.equal(invoke("continue", { ...args, checks: [["true", marker]] }).state, "rolled-up");
  assert.ok(!JSON.stringify(doc()).includes(marker));
});

for (const kind of ["same", "other", "reftable"]) test(`a nested cherry-pick blocks abort and continue: ${kind}`, t => {
  const { child, folder, git, commit, invoke } = project(t, kind === "reftable" ? kind : "files");
  const original = commit(child.folder, "tracked", "tax");
  commit(folder, "tracked", "receipt");
  const stopped = invoke("update");
  const hotfix = kind === "same" ? original : commit(folder, "tracked", "hotfix");
  commit(child.folder, "tracked", "combined");
  assert.throws(() => git(child.folder, "cherry-pick", hotfix), /could not apply/);
  writeFileSync(join(child.folder, "tracked"), "new resolution");
  git(child.folder, "add", "tracked");
  for (const action of ["continue", "abort"])
    assert.throws(() => invoke(action, { operation: stopped.id }), /CHERRY_PICK_HEAD|outside the helper/);
  assert.equal(git(child.folder, "rev-parse", "CHERRY_PICK_HEAD"), hotfix);
  assert.equal(git(child.folder, "show", ":tracked"), "new resolution");
});

test("a background process from a hook or check cannot keep either worktree locked", t => {
  const { child, folder, git, options, commit, invoke } = project(t);
  commit(child.folder, "tax");
  const background = "sleep 4 </dev/null >/dev/null 2>&1 &";
  writeFileSync(join(folder, ".git/hooks/post-merge"), `#!/bin/sh\n${background}\n`, { mode: 0o700 });
  assert.equal(invoke("roll-up", { checks: [["sh", "-c", background]] }).state, "rolled-up");
  for (const [cwd, role] of [[folder, "parent"], [child.folder, "child"]]) {
    const lock = join(git(cwd, "rev-parse", "--absolute-git-dir"), `herdr-${role}.lock`);
    execFileSync("flock", ["-n", lock, "true"], options);
  }
});

test("if the helper dies during a hook, only the running Git command keeps the locks", async t => {
  const { root, child, folder, git, options, commit, invoke } = project(t);
  const tip = commit(child.folder, "tax");
  writeFileSync(join(folder, ".git/hooks/post-merge"), `#!/bin/sh
sleep 8 </dev/null >/dev/null 2>&1 &
echo running > "$HOME/hook"
for i in $(seq 1 200); do
  if [ -f "$HOME/release" ]; then exit 0; fi
  sleep 0.02
done
exit 1
`, { mode: 0o700 });
  const helper = spawn(process.execPath, [script, "roll-up", JSON.stringify({ checks })],
    { env: options.env, cwd: child.folder, stdio: "ignore" });
  await t.waitFor(() => assert.equal(readFileSync(join(root, "hook"), "utf8").trim(), "running"), { timeout: 3500 });
  const exit = once(helper, "exit");
  helper.kill("SIGKILL");
  await exit;
  const locks = [join(folder, ".git/herdr-parent.lock"),
    join(git(child.folder, "rev-parse", "--absolute-git-dir"), "herdr-child.lock")];
  for (const lock of locks) assert.throws(() => execFileSync("flock", ["-n", lock, "true"], options));
  writeFileSync(join(root, "release"), "");
  for (const lock of locks) execFileSync("flock", ["-w", "2", lock, "true"], options);
  assert.equal(invoke("roll-up").head, tip);
});

test("a directory rename cannot redirect a new file onto ignored data during rebase", t => {
  const { child, folder, git, commit, invoke } = project(t);
  for (const dir of ["src", "dest"]) mkdirSync(join(child.folder, dir));
  commit(child.folder, "src/a");
  commit(child.folder, "dest/b");
  git(folder, "merge", "--ff-only", child.branch);
  git(folder, "mv", "src/a", "dest/a");
  git(folder, "commit", "-m", "Move directory");
  commit(child.folder, "src/notes", "child");
  writeFileSync(join(folder, ".git/info/exclude"), "dest/notes\n");
  writeFileSync(join(child.folder, "dest/notes"), "ignored");
  assert.throws(() => invoke("roll-up", { checks }), /overwritten at dest\/notes/);
  assert.equal(readFileSync(join(child.folder, "dest/notes"), "utf8"), "ignored");
  assert.equal(readFileSync(join(child.folder, "src/notes"), "utf8"), "child");
  rmSync(join(child.folder, "dest/notes"));
  assert.equal(invoke("roll-up", { checks }).state, "stopped");
  assert.equal(readFileSync(join(child.folder, "dest/notes"), "utf8"), "child");
});

test("ignored data survives a generated file/directory conflict backup", t => {
  const { child, folder, commit, invoke } = project(t);
  commit(folder, "entry");
  mkdirSync(join(child.folder, "entry"));
  commit(child.folder, "entry/new");
  writeFileSync(join(folder, ".git/info/exclude"), "entry~HEAD\n");
  writeFileSync(join(child.folder, "entry~HEAD"), "local data");
  assert.throws(() => invoke("update"), /overwritten at entry/);
  assert.equal(readFileSync(join(child.folder, "entry~HEAD"), "utf8"), "local data");
});

for (const before of [true, false]) test(`an external skip cannot pass rebase recovery (commit before: ${before})`, t => {
  const { child, folder, git, commit, invoke } = project(t);
  commit(child.folder, "tracked", "tax");
  const parentTip = commit(folder, "tracked", "receipt");
  const stopped = invoke("roll-up");
  if (before) {
    git(child.folder, "restore", "--source=HEAD", "--staged", "--worktree", "tracked");
    commit(child.folder, "unrelated");
  }
  git(child.folder, "rebase", "--skip");
  if (!before) commit(child.folder, "unrelated");
  assert.throws(() => invoke("continue", { operation: stopped.id, checks }), /series changed/);
  assert.equal(git(folder, "rev-parse", "HEAD"), parentTip);
  assert.equal(git(folder, "rev-parse", stopped.recoveryRef), stopped.originalTip);
});

test("a missing nested checkout cannot fall back to its enclosing repository", t => {
  const { root, folder, git, run, parent } = fixture(t);
  const nested = join(folder, "empty submodule");
  mkdirSync(nested);
  assert.throws(() => run("inspect", {}, nested), /worktree root/);
  assert.throws(() => run("create", { parent, name: "oops" }, nested), /worktree root/);
  assert.equal(git(folder, "branch", "--list", "feature/cart--oops"), "");
  const alias = join(root, "alias");
  symlinkSync(folder, alias);
  assert.deepEqual(run("inspect", {}, alias), parent);
});

test("create a child worktree from the local commit, leaving staged, unstaged and untracked work alone", t => {
  const { root, folder, git, parent, create } = fixture(t);
  writeFileSync(join(folder, "tracked"), "staged");
  git(folder, "add", "tracked");
  writeFileSync(join(folder, "tracked"), "unstaged");
  writeFileSync(join(folder, "local"), "private");
  const index = readFileSync(join(folder, ".git/index"));
  const fork = create("tax");
  assert.equal(fork.branch, "feature/cart--tax");
  assert.equal(fork.folder, join(root, "feature-cart--tax"));
  assert.equal(fork.baseCommit, parent.head);
  assert.equal(git(fork.folder, "rev-parse", "HEAD"), parent.head);
  assert.equal(git(fork.folder, "branch", "--show-current"), fork.branch);
  assert.equal(git(fork.folder, "status", "--porcelain"), "");
  assert.equal(readFileSync(join(fork.folder, "tracked"), "utf8"), "committed");
  assert.deepEqual(readFileSync(join(folder, ".git/index")), index);
  assert.equal(readFileSync(join(folder, "tracked"), "utf8"), "unstaged");
  assert.equal(readFileSync(join(folder, "local"), "utf8"), "private");
  assert.equal(git(folder, "branch", "--show-current"), parent.branch);
  assert.equal(git(folder, "rev-parse", "HEAD"), parent.head);
});

test("retry only reopens the original registered checkout, even after more work", t => {
  const { folder, git, create, run, register } = project(t);
  const fork = register("receipt");
  assert.throws(() => create("receipt"), /already exists/);
  git(fork.folder, "commit", "--allow-empty", "-m", "Progress");
  assert.deepEqual(create("receipt", fork), fork);
  git(fork.folder, "switch", "--detach");
  assert.equal(run("identity", {}, fork.folder), fork.identity);
  git(folder, "worktree", "remove", fork.folder);
  git(folder, "worktree", "add", fork.folder, fork.branch);
  assert.notEqual(run("identity", {}, fork.folder), fork.identity);
  assert.throws(() => create("receipt", fork), /Cannot verify/);
});

test("lost creation reply recovers the original checkout even after the parent advances", t => {
  const { folder, git, run, parent, prepare, create } = fixture(t);
  const pending = prepare("receipt");
  const original = create("receipt", pending);
  git(folder, "commit", "--allow-empty", "-m", "Newer parent");
  const retry = () => run("create", { parent: run("inspect"), name: "receipt", existing: pending });
  assert.deepEqual(retry(), original);
  assert.equal(git(pending.folder, "rev-parse", "HEAD"), parent.head);
  assert.doesNotMatch(git(folder, "worktree", "list", "--porcelain"), /locked/);
  git(folder, "worktree", "remove", pending.folder);
  git(folder, "worktree", "add", pending.folder, pending.branch);
  assert.throws(retry, /Cannot verify/);
});

test("a retry waits for its own request only and keeps the reserved base before Git starts", t => {
  const { folder, git, run, parent, prepare, create } = fixture(t);
  const pending = prepare("invoice");
  const fd = openSync(join(parent.commonDir, `herdr-fork-${pending.id}`), "w");
  try {
    execFileSync("flock", ["-n", "3"], { stdio: ["ignore", "pipe", "pipe", fd] });
    assert.throws(() => create("invoice", pending), /Another client/);
    assert.equal(git(folder, "branch", "--list", pending.branch), "");
    assert.equal(create("other").baseCommit, parent.head);
  } finally {
    closeSync(fd);
  }
  git(folder, "commit", "--allow-empty", "-m", "Newer parent");
  const recovered = run("create", { parent: run("inspect"), name: "invoice", existing: pending });
  assert.equal(git(recovered.folder, "rev-parse", "HEAD"), parent.head);
});

test("an interrupted worktree add requires Git's matching lock even at the exact base", t => {
  const { folder, git, prepare, create } = fixture(t);
  const pending = prepare("tax");
  const reason = `herdr-app-fork:${pending.id}`;
  git(folder, "worktree", "add", "--lock", "--reason", "someone else", "-b", pending.branch,
    pending.folder, pending.baseCommit);
  assert.throws(() => create("tax", pending), /already exists/);
  assert.match(git(folder, "worktree", "list", "--porcelain"), /locked someone else/);
  git(folder, "worktree", "unlock", pending.folder);
  git(folder, "worktree", "lock", "--reason", reason, pending.folder);
  rmSync(join(pending.folder, "tracked"));
  assert.throws(() => create("tax", pending), /Interrupted checkout/);
  git(pending.folder, "restore", "tracked");
  assert.equal(create("tax", pending).id, pending.id);
  assert.doesNotMatch(git(folder, "worktree", "list", "--porcelain"), /locked/);
});

test("a missing registered worktree still reserves its path, without creating a branch", t => {
  const { folder, git, parent, create } = fixture(t);
  const taken = parent.prefix + "taken";
  git(folder, "worktree", "add", "-b", "unrelated", taken, "HEAD");
  rmSync(taken, { recursive: true });
  assert.throws(() => create("taken"), /already exists/);
  assert.equal(git(folder, "branch", "--list", "feature/cart--taken"), "");
});

test("reject path traversal, occupied folders, existing branches and a stale preview", t => {
  const { folder, git, run, parent, create } = fixture(t);
  mkdirSync(parent.prefix + "taken");
  git(folder, "branch", "feature/cart--existing");
  git(folder, "branch", "feature/cart--prefix/sub");
  const before = git(folder, "worktree", "list", "--porcelain");
  for (const name of ["", "../oops", "bad/name", "bad\nname", "a;echo", "-b"])
    assert.throws(() => create(name), /Start with/);
  for (const name of ["taken", "existing", "prefix"]) assert.throws(() => create(name), /already exists/);
  assert.throws(() => create("x".repeat(256)), /too long.*shorter name/);
  git(folder, "commit", "--allow-empty", "-m", "Head advanced");
  assert.throws(() => create("late"), /parent changed/);
  git(folder, "checkout", "--detach", parent.head);
  assert.throws(() => run("inspect"), /named branch/);
  git(folder, "checkout", "feature/cart");
  assert.equal(git(folder, "worktree", "list", "--porcelain").split("worktree ").length,
    before.split("worktree ").length);
});
