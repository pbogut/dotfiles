import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../dot_scripts/executable_herdr-app-child-worktree", import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "child worktree-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const options = {
    encoding: "utf8", stdio: "pipe",
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
  };
  const folder = join(root, "parent's checkout");
  const git = (cwd, ...args) => execFileSync("git", args, { ...options, cwd }).trimEnd();
  const run = (action, input, cwd = folder) => JSON.parse(execFileSync(process.execPath,
    [script, action, JSON.stringify(input ?? {})], { ...options, cwd }));
  git(root, "init", "-b", "feature/cart", folder);
  git(folder, "config", "user.name", "Test");
  git(folder, "config", "user.email", "test@example.invalid");
  writeFileSync(join(folder, "tracked"), "committed");
  git(folder, "add", "tracked");
  git(folder, "commit", "-m", "Local work");
  const parent = run("inspect");
  const prepare = name => run("prepare", { parent, name });
  const create = (name, existing = prepare(name)) => run("create", { parent, name, existing });
  return { root, folder, git, run, parent, prepare, create };
}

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
  const { folder, git, create, run } = fixture(t);
  const fork = create("receipt");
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
  const before = git(folder, "worktree", "list", "--porcelain");
  for (const name of ["", "../oops", "bad/name", "bad\nname", "a;echo", "-b"])
    assert.throws(() => create(name), /Start with/);
  for (const name of ["taken", "existing"]) assert.throws(() => create(name), /already exists/);
  git(folder, "commit", "--allow-empty", "-m", "Head advanced");
  assert.throws(() => create("late"), /parent changed/);
  git(folder, "checkout", "--detach", parent.head);
  assert.throws(() => run("inspect"), /named branch/);
  git(folder, "checkout", "feature/cart");
  assert.equal(git(folder, "worktree", "list", "--porcelain").split("worktree ").length,
    before.split("worktree ").length);
});
