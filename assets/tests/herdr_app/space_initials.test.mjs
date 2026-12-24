import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import vm from "node:vm";

const execute = promisify(execFile);
const env = {
  ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
};
const git = (cwd, ...args) => execute("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, env });
const source = new URL("../../../dot_config/herdr-app/mods/pbogut-spaces/main.js", import.meta.url);

function element() {
  const nodes = [];
  const el = new Proxy({ nodes }, {
    get: (target, key) => key in target ? target[key]
      : key === "child" ? child => { nodes.push(child); return el; }
      : key === "children" ? children => { nodes.push(...children); return el; }
      : key === "when" ? (condition, callback) => condition ? callback(el) : el
      : () => el,
  });
  return el;
}
const text = el => typeof el === "string" ? [el] : el.nodes.flatMap(text);

async function fixture(spaces, exec, readTextFile = async () => null, marked = Object.fromEntries(spaces.map(space => [space.id, true]))) {
  const tasks = [], notices = [];
  let receive;
  const state = { now: 100_000, panes: [], renames: [] };
  const shared = new Map([["pbogut.projects.spaces", marked]]);
  const context = vm.createContext({
    Date: { now: () => state.now },
    localStorage: { getItem: () => null, setItem() {} },
  });
  function mock(values) {
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  }
  const modules = {
    "./picker.js": mock({ default: class {} }),
    "./snooze-calendar.js": mock({ default: class {} }),
    "gpui-kit": mock({ View: class {}, div: element, svg: element, image: element }),
    "gpui-base": mock({ v_flex: element, h_flex: element, Input: {}, InputState: {}, ScrollHandle: { new: () => ({ scroll_to_item() {} }) } }),
    herdr: mock({
      spaces: () => spaces, panes: () => state.panes,
      machines: () => spaces.map(s => ({ name: s.machine ?? null, layout: "ready" })),
      window: () => ({ active: true }), layout: () => ({}),
      run(command, args) {
        if (command === "space.rename") {
          state.renames.push([args.id, args.name]);
          if (!state.delayRenames)
            Object.assign(spaces.find(space => space.id === args.id), { name: args.name, named: true });
        }
      }, openOverlay() {}, theme: () => ({}),
      shared: key => shared.get(key), setShared(key, value) {
        const previous = shared.get(key);
        shared.set(key, value);
        // Simulate the tab controller accepting the intent on the owning core.
        if (key !== "pbogut.projects.names") return;
        for (const [id, intent] of Object.entries(value)) {
          if (!intent?.to || previous?.[id] === intent) continue;
          modules.herdr.namespace.run("space.rename", { id, name: intent.to });
        }
      },
      hc: async () => ({ code: 0, stdout: '{"machines":[]}' }), exec, appHome: () => "/app",
      readTextFile: (path, options) => {
        if (path === "/app/folders.json") return Promise.resolve(null);
        if (path.endsWith("/mods/pbogut-projects/projects.json"))
          return Promise.resolve(JSON.stringify({ root: "/repos", aliases: { gitlab: "gl", team: "ap" } }));
        return readTextFile(path, options);
      },
      watchFolder() {},
      checking: () => false, notify: message => notices.push(message),
      props: () => ({}), keys: () => [], closeOverlay() {},
      nextCommand: () => new Promise(resolve => { receive = resolve; }),
    }),
  };
  modules["./availability.js"] = new vm.SourceTextModule(await readFile(new URL("availability.js", source), "utf8"), { context });
  modules["./definition.js"] = new vm.SourceTextModule(await readFile(new URL("definition.js", source), "utf8"), { context });
  modules["./projects.js"] = new vm.SourceTextModule(await readFile(new URL("projects.js", source), "utf8"), { context });
  modules["./open-snooze.js"] = new vm.SourceTextModule(await readFile(new URL("open-snooze.js", source), "utf8"), { context });
  modules["./hints.js"] = new vm.SourceTextModule(await readFile(new URL("hints.js", source), "utf8"), { context });
  modules["./snooze.js"] = new vm.SourceTextModule(await readFile(new URL("snooze.js", source), "utf8"), { context });
  for (const name of ["snooze-state.js", "roles.js", "agent-appearance.js"])
    modules[`./${name}`] = new vm.SourceTextModule(await readFile(new URL(name, source), "utf8"), { context });
  const folders = new vm.SourceTextModule(await readFile(new URL("folders.js", source), "utf8"), { context });
  await folders.link(() => {});
  const menu = new vm.SourceTextModule(await readFile(new URL("menu.js", source), "utf8"), { context });
  await menu.link(name => name === "./folders.js" ? folders : modules[name]);
  const main = new vm.SourceTextModule(await readFile(source, "utf8"), { context });
  await main.link(name => name === "./folders.js" ? folders : name === "./menu.js" ? menu : modules[name]);
  await main.evaluate();
  const cx = { spawn: callback => tasks.push(callback(cx)),
    notify: () => view.refreshProjects(spaces, cx), timer: { every() {} } };
  const view = new main.namespace.default();
  view.init({}, cx);
  tasks.pop(); // The command listener stays alive for the lifetime of the mod.
  view.watch = () => {}; // Filesystem watches aren't needed to test the rendered letters.
  return {
    state, view, notices, marked, shared,
    reload: async (space) => {
      receive(`reload@${encodeURIComponent(JSON.stringify(space))}`);
      await new Promise(setImmediate);
      while (tasks.length) await Promise.all(tasks.splice(0));
    },
    refresh: async () => {
      view.refreshProjects(spaces, cx);
      view.checkNew(cx);
      while (tasks.length) await Promise.all(tasks.splice(0));
    },
    row: (space, g = null) => text(view.row({ w: space, i: 0, g, tree: null }, {})),
  };
}

test("real Git worktrees use the project name and initial, independently of labels and terminal cd", async t => {
  const root = await mkdtemp("/tmp/opencode/herdr-space-initials-");
  t.after(() => rm(root, { recursive: true, force: true }));
  const normal = join(root, "website");
  await mkdir(normal);
  await git(normal, "init", "-b", "main");
  await git(normal, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-m", "fixture");
  const normalWorktree = join(root, "different-branch-name");
  await git(normal, "worktree", "add", "-b", "feature", normalWorktree);

  const project = join(root, "gitlab.com", "example-work", "pms");
  await mkdir(project, { recursive: true });
  await git(root, "clone", "--bare", normal, join(project, ".bare"));
  await writeFile(join(project, ".git"), "gitdir: ./.bare\n");
  const main = join(project, "main");
  const feature = join(project, "2026-11-17-feature");
  await git(project, "worktree", "add", main, "main");
  await git(project, "worktree", "add", "-b", "2026-11-17-feature", feature, "feature");
  const elsewhere = join(root, "outside-worktree");
  await git(project, "worktree", "add", "-b", "outside", elsewhere);
  const notes = join(root, "notes");
  await mkdir(notes);
  const spaces = [main, feature, project, normal, normalWorktree, notes, elsewhere].map((folder, i) => ({
    id: `s${i}`, name: `gl/ap/${i < 3 ? "pms" : "other"}/${i}`,
    folder, machine: null, tabs: [{ id: `tab${i}` }],
  }));
  const app = await fixture(spaces, async (bin, args, { cwd, on }) => {
    assert.equal(bin, "git");
    assert.equal(on, null);
    try {
      return { code: 0, ...await git(cwd, ...args) };
    } catch (error) {
      return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
  }, path => readFile(path === "/app/herdr-project.json" ? join(root, "global.json") : path, "utf8").catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  }));
  await app.refresh();
  app.view.folderConfig = JSON.parse(await readFile(new URL("fixtures/folders.json", import.meta.url), "utf8"));
  for (const [i, name] of ["pms", "pms", "pms", "website", "website", "notes", "pms"].entries()) {
    assert.deepEqual(app.row(spaces[i]), [name[0].toUpperCase(), name]);
  }
  for (const i of [0, 1, 2, 6]) assert.equal(app.view.folderFor(spaces[i]), "work");
  assert.equal(app.view.folderFor(spaces[3]), "other");
  const branchInfo = app.view.git[JSON.stringify([null, feature])];
  assert.deepEqual(app.row(spaces[1], branchInfo), ["P", "pms", "feature"]);
  assert.equal(branchInfo.branch, "2026-11-17-feature");
  // Even a fresh lookup after cd into another repo must retain the configured project.
  app.state.panes = [{ tab: "tab0", terminal: "t0", cwd: normal }];
  app.state.now += 60_001;
  spaces[0].name = "a custom name";
  await app.refresh();
  assert.deepEqual(app.row(spaces[0]), ["P", "pms"]);
  assert.equal(app.view.folderFor(spaces[0]), "work", "Terminal cd cannot change the project's folder");
  assert.equal(spaces[0].name, "a custom name");
  await writeFile(join(project, "herdr-project.json"), '{"name":" Dispensary ","tabs":["nvim"]}');
  await writeFile(join(feature, "herdr-project.json"), '{"name":"Wrong worktree override"}');
  app.state.now += 60_001;
  await app.refresh();
  assert.deepEqual(app.row(spaces[1]), ["P", "pms"], "Saving a config does not refresh its label");
  await app.reload(spaces[1]);
  for (const space of spaces.slice(0, 3)) assert.deepEqual(app.row(space), ["D", "Dispensary"]);
  assert.deepEqual(app.row(spaces[1], branchInfo), ["D", "Dispensary", "feature"]);
  assert.equal((await git(feature, "symbolic-ref", "--short", "HEAD")).stdout.trim(), "2026-11-17-feature");
  spaces[0].folder = normal;
  await app.refresh();
  assert.deepEqual(app.row(spaces[0]), ["W", "website"]);
  await writeFile(join(normal, "herdr-project.json"), '{"name":"Site"}');
  await writeFile(join(notes, "herdr-project.json"), '{"name":"Research"}');
  app.state.now += 60_001;
  await app.refresh();
  await app.reload(spaces[0]);
  await app.reload(spaces[5]);
  for (const i of [0, 3, 4]) assert.deepEqual(app.row(spaces[i]), ["S", "Site"]);
  assert.deepEqual(app.row(spaces[5]), ["R", "Research"]);

  await git(normal, "remote", "add", "origin", "git@github.com:team/site.git");
  await writeFile(join(root, "global.json"), JSON.stringify({
    "github.com/team/site": { name: " Dotfiles " }, "*": { name: "Other" },
  }));
  for (const i of [4, 5, 1]) await app.reload(spaces[i]);
  for (const i of [0, 3, 4]) assert.deepEqual(app.row(spaces[i]), ["D", "Dotfiles"]);
  assert.deepEqual(app.row(spaces[5]), ["O", "Other"]);
  assert.deepEqual(app.row(spaces[1]), ["D", "Dispensary"], "The file beside .bare wins");
  await writeFile(join(root, "global.json"), '{"github.com/team/site":{},"*":{"name":"Other"}}');
  await app.reload(spaces[4]);
  assert.deepEqual(app.row(spaces[4]), ["S", "Site"], "Missing name uses the existing regular-repo override, not the wildcard");
});

test("the sidebar checks the last roll-up against the child checkout and its parent branch", async t => {
  const root = await mkdtemp("/tmp/pbogut/opencode/herdr-rolled-up-");
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "tax worktree");
  const parentBranch = "feature/cart", branch = `${parentBranch}--tax`;
  await git(root, "init", "-b", parentBranch);
  await git(root, "commit", "--allow-empty", "-m", "Base");
  await git(root, "worktree", "add", "-b", branch, folder);
  const space = { id: "desk/a", machine: "desk", folder, active: true };
  const parent = { id: "desk/p", machine: "desk", folder: root };
  const child = { space: space.id, folder, branch, name: "tax", identity: "child", commonDir: join(root, ".git"),
    parentSpace: parent.id, parentBranch, parentFolder: root, parentProject: root, parentIdentity: "parent" };
  const app = await fixture([parent, space], async (bin, args, { cwd, on }) => {
    assert.equal(on, "desk");
    if (bin === "sh" && args[1].includes("herdr-app-child-worktree"))
      return { code: 0, stdout: cwd === root ? '"parent"' : '"child"' };
    try {
      return { code: 0, ...await execute(bin, args, { cwd, env }) };
    } catch (error) {
      return { code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
  });
  const publish = change => app.shared.set("pbogut.projects.forks", { tax: { ...child, ...change } });
  const row = () => app.view.ordered().find(r => r.w.id === space.id);
  const cells = () => text(app.view.row(row(), {}));
  const label = async (elapsed = 60_001) => {
    app.state.now += elapsed;
    await app.refresh();
    return cells().includes("✓");
  };
  publish({});
  assert.equal(await label(), false, "A fresh checkout has no roll-up");
  assert.deepEqual(cells(), ["tax"]);
  const tracked = join(folder, "tracked");
  await writeFile(tracked, "tax");
  await git(folder, "add", "tracked");
  await git(folder, "commit", "-m", "Tax");
  const childTip = (await git(folder, "rev-parse", "HEAD")).stdout.trim();
  await label();
  assert.deepEqual(cells(), ["tax", "↑1"], "Unpublished child commits count against the parent");
  await git(root, "merge", "--ff-only", branch);
  child.lastRollUp = { state: "rolled-up", childTip };
  publish({});
  assert.equal(await label(250), true, "Core updates trigger a refresh before the Git fallback");
  space.status = "working";
  assert.equal(row().worktreeProgress, "Working");
  space.status = "idle";
  publish({ operation: { state: "needs-verification" } });
  assert.equal(row().worktreeProgress, "Review and verify");
  publish({ operation: { state: "restoring-parent" } });
  assert.equal(row().worktreeProgress, "Restore parent changes");
  publish({ operation: { state: "parent-conflicts", head: childTip } });
  assert.equal(row().worktreeProgress, "Rolled up, local changes need resolution");
  assert.equal(cells().includes("✓"), false);
  publish({ archived: { childTip } });
  assert.equal(row().worktreeProgress, "Archived");
  publish({});
  await git(root, "commit", "--allow-empty", "-m", "Later parent work");
  assert.equal(await label(), true);
  assert.deepEqual(cells(), ["tax", "↓1", "✓"]);
  await writeFile(join(folder, "new"), "draft");
  assert.equal(await label(5_001), false, "Editor saves in the active checkout clear the label");
  await rm(join(folder, "new"));
  await writeFile(tracked, "draft");
  assert.equal(await label(), false, "Unstaged changes count");
  await git(folder, "add", "tracked");
  assert.equal(await label(), false, "Staged changes count");
  await git(folder, "restore", "--source=HEAD", "--staged", "--worktree", "tracked");
  assert.equal(await label(), true);
  await git(folder, "switch", "-c", "experiment");
  assert.equal(await label(), false, "Another branch at the same commit is unrelated");
  assert.deepEqual(cells(), ["tax", "experiment"], "A different branch keeps its own Git information");
  await git(folder, "switch", branch);
  await git(root, "reset", "--hard", "HEAD~2");
  assert.equal(await label(), false, "Parent history no longer includes the roll-up");
  await git(root, "merge", "--ff-only", branch);
  await git(folder, "commit", "--allow-empty", "-m", "More work");
  assert.equal(await label(), false, "A clean child with a new commit needs another roll-up");
  await git(root, "commit", "--allow-empty", "-m", "Parent work");
  await git(root, "commit", "--allow-empty", "-m", "More parent work");
  space.status = "blocked";
  await label();
  assert.deepEqual(cells(), ["tax", "↓2", "↑1", "!"]);
  space.status = "working";
  assert.deepEqual(cells(), ["tax", "↓2", "↑1"], "Activity keeps both counts visible");
});

test("lookups distinguish machines, share folder caches and retry only on explicit reload", async () => {
  const folder = "/projects/gitlab.com/team/pms/branch";
  const spaces = [
    { id: "local", name: "gl/team/pms/branch", folder },
    { id: "duplicate", name: "renamed", folder },
    { id: "remote", name: "gl/team/pms/branch", folder, machine: "work" },
    { id: "no-folder", name: "scratch" },
  ];
  const calls = [];
  const reads = [];
  let offline = false;
  const app = await fixture(spaces, async (bin, args, options) => {
    if (bin === "sh") return { code: 0, stdout: "/srv/home\n/srv/config/herdr\n" };
    if (!args.includes("--git-common-dir")) return { code: 1, stdout: "", stderr: "not a git repository" };
    calls.push(options);
    if (offline && options.on) throw new Error("offline");
    return { code: 0, stdout: options.on ? "/repos/remote.git\n" : "/repos/pms/.bare\n" };
  }, async (path, { on }) => {
    reads.push([path, on]);
    return on && path === "/repos/remote.git/herdr-project.json" ? '{"name":"Remote project"}' : null;
  });
  // Exercise only the icon lookup to count its requests separately from git status.
  app.view.refreshGit = () => {};
  await app.refresh();
  assert.equal(calls.length, 2);
  assert.deepEqual(spaces.map(s => app.row(s)[0]), ["P", "P", "R", "S"]);
  assert.deepEqual(app.row(spaces[2]), ["R", "Remote project"]);
  assert.deepEqual(reads.filter(([, on]) => !on), [["/repos/pms/herdr-project.json", null], ["/app/herdr-project.json", null]]);
  assert.deepEqual(reads.filter(([, on]) => on), [["/srv/config/herdr/herdr-project.json", "work"], ["/repos/remote.git/herdr-project.json", "work"]]);
  await app.refresh();
  assert.equal(calls.length, 2, "Do not launch git on every 250ms tick");
  offline = true;
  app.state.now += 60_001;
  await app.refresh();
  assert.equal(calls.length, 2, "Elapsed time never rereads project config or resolves its root");
  await app.reload(spaces[2]);
  assert.equal(app.row(spaces[2])[0], "R", "Retain the remote's last known initial");
  offline = false;
  app.state.now += 60_001;
  await app.refresh();
  await app.reload(spaces[2]);
  assert.equal(calls.length, 4, "Retry only the requested machine after a temporary failure");
  spaces.splice(0, 3);
  await app.refresh();
  assert.equal(app.view.projects.size, 0, "Closed spaces release their cached entries");
});

test("shared names follow project reloads and branch changes until manually renamed", async () => {
  const folder = "/repos/gitlab/team/pms/2026-11-17-fix-stock";
  const project = { id: "project", folder, name: "gl󰿟ap󰿟pms/2026-11-17-fix-stock", named: true };
  const ordinary = { ...project, id: "ordinary" };
  let name = "PMS";
  const app = await fixture([project, ordinary], async () => ({ code: 0, stdout: "/repos/team/pms/.bare\n" }),
    async () => JSON.stringify({ name }), { project: true });
  app.view.refreshGit = () => {};
  await app.refresh();
  app.view.ordered();
  assert.deepEqual(app.state.renames, [], "Wait for Git before publishing");
  const key = JSON.stringify([null, folder]);
  app.view.git[key] = { branch: "2026-11-17-fix-stock" };
  app.view.ordered();
  app.view.ordered();
  assert.deepEqual(app.state.renames, [["project", "PMS · fix-stock"]]);
  name = "Pharmacy";
  await app.reload(project);
  app.view.git[key].branch = "main";
  app.view.ordered();
  app.view.ordered();
  assert.equal(project.name, "Pharmacy · main");
  project.name = "My review";
  app.view.git[key].branch = "new-branch";
  app.view.ordered();
  assert.equal(project.name, "My review");
  assert.equal(app.state.renames.length, 2);
});

test("a peer's confirmed branch is not undone from the old Git cache", async () => {
  const project = { id: "p", folder: "/repos/main", name: "App · main", named: true };
  const app = await fixture([project], async () => ({ code: 0, stdout: "/repos/.bare\n" }),
    async () => '{"name":"App"}');
  app.view.refreshGit = () => {};
  await app.refresh();
  app.view.git[JSON.stringify([null, project.folder])] = { branch: "main" };
  app.shared.set("pbogut.projects.names", { p: project.name });
  app.view.ordered();
  project.name = "App · other";
  app.shared.set("pbogut.projects.names", { p: project.name });
  app.view.ordered();
  assert.deepEqual(app.state.renames, []);
});

test("a confirmed automatic name can arrive before the layout without becoming a manual override", async () => {
  const project = { id: "p", folder: "/repos/main", name: "App · main", named: true };
  const app = await fixture([project], async () => ({ code: 0, stdout: "/repos/.bare\n" }),
    async () => '{"name":"App"}');
  app.view.refreshGit = () => {};
  await app.refresh();
  const git = app.view.git[JSON.stringify([null, project.folder])] = { branch: "main" };
  const names = "pbogut.projects.names";
  app.shared.set(names, { p: project.name });
  app.view.ordered();
  const confirmed = { from: project.name, name: "App · other" };
  app.shared.set(names, { p: confirmed });
  app.view.ordered();
  assert.deepEqual(app.shared.get(names).p, confirmed);
  project.name = confirmed.name;
  app.view.ordered();
  assert.deepEqual(app.state.renames, []);
  git.branch = "next";
  app.view.ordered();
  app.view.ordered();
  assert.equal(project.name, "App · next");
  project.name = confirmed.name; // Deliberate rename back after the new layout arrived.
  app.view.ordered();
  assert.equal(app.shared.get(names).p, null);
});

test("manual names stay manual even when they match the folder or a future generated name", async () => {
  const folder = "/repos/gitlab/team/pms/main";
  const project = { id: "project", folder, name: "main", named: true };
  const app = await fixture([project], async () => ({ code: 0, stdout: "/repos/gitlab/team/pms/.bare\n" }),
    async () => '{"name":"PMS"}');
  app.view.refreshGit = () => {};
  await app.refresh();
  const git = app.view.git[JSON.stringify([null, folder])] = { branch: "main" };
  app.view.ordered();
  project.name = "PMS · next";
  app.view.ordered();
  git.branch = "next";
  app.view.ordered();
  git.branch = "main";
  app.view.ordered();
  assert.deepEqual(app.state.renames, []);
  project.named = false;
  app.view.ordered();
  assert.equal(project.name, "PMS · main", "Clearing a manual name resumes syncing");
});

test("a delayed rename is acknowledged before publishing a newer branch", async () => {
  const folder = "/repos/gitlab/team/pms/main";
  const project = { id: "project", folder, name: "gl󰿟ap󰿟pms/main", named: true };
  const app = await fixture([project], async () => ({ code: 0, stdout: "/repos/gitlab/team/pms/.bare\n" }),
    async () => '{"name":"PMS"}');
  app.view.refreshGit = () => {};
  app.state.delayRenames = true;
  await app.refresh();
  const git = app.view.git[JSON.stringify([null, folder])] = { branch: "main" };
  app.view.ordered();
  git.branch = "2026-12-01-review";
  app.view.ordered();
  assert.deepEqual(app.state.renames, [["project", "PMS · main"]]);
  project.name = "PMS · main";
  app.view.ordered();
  assert.deepEqual(app.state.renames[1], ["project", "PMS · review"]);
  project.name = "PMS · review";
  app.view.ordered();
  assert.equal(app.state.renames.length, 2);
});

test("optional names fall back safely and shortening preserves the full Git branch", async () => {
  const space = Object.freeze({ id: "pms", name: "gl/ap/pms/2026-11-17-fix-stock", folder: "/repo/main" });
  let definition = '{"name":" Pharmacy "}';
  const app = await fixture([space],
    async () => ({ code: 0, stdout: "/repo/.bare\n" }),
    async path => {
      if (path === "/app/herdr-project.json") return null;
      assert.equal(path, "/repo/herdr-project.json");
      return definition;
    });
  app.view.refreshGit = () => {};
  await app.refresh();
  for (const [raw, shown] of [
    ["2026-11-17-fix-stock", "fix-stock"],
    ["main", "main"], ["master", "master"], ["(detached)", "(detached)"],
    ["feature/2026-11-17-report", "feature/2026-11-17-report"],
    ["2026-11-17-", "2026-11-17-"],
  ]) {
    const info = Object.freeze({ name: ".bare", branch: raw, ahead: 2, behind: 1 });
    assert.deepEqual(app.row(space, info), ["P", "Pharmacy", "↑2", "↓1", shown]);
  }
  definition = "{";
  await app.reload(space);
  assert.deepEqual(app.row(space), ["P", "Pharmacy"], "A failed reload retains the last valid name");
  assert.match(app.notices.at(-1).body, /\/repo\/herdr-project.json/);
  for (const invalid of [null, "{", "null", "[]", "{}", '{"name":42}', '{"name":""}', '{"name":"  "}']) {
    definition = invalid;
    app.state.now += 60_001;
    await app.refresh();
    await app.reload(space);
    assert.deepEqual(app.row(space), ["R", "repo"]);
  }
  definition = '{"name":"New name"}';
  app.state.now += 60_001;
  await app.refresh();
  await app.reload(space);
  assert.deepEqual(app.row(space), ["N", "New name"]);
  assert.equal(space.name, "gl/ap/pms/2026-11-17-fix-stock");
  assert.equal(space.folder, "/repo/main");
});

test("a reload arriving during initial reads runs afterwards and updates only siblings on the same machine", async () => {
  const spaces = [
    { id: "one", folder: "/repo/main" },
    { id: "two", folder: "/repo/feature" },
    { id: "remote", folder: "/repo/main", machine: "remote" },
  ];
  let release, definition = '{"name":"Before"}';
  const gate = new Promise(resolve => { release = resolve; });
  const reads = [];
  const app = await fixture(spaces, async () => ({ code: 0, stdout: "/repo/.bare\n" }),
    async (_path, { on }) => {
      reads.push(on);
      const snapshot = definition;
      await gate;
      return snapshot;
    });
  app.view.refreshGit = () => {};
  const loading = app.refresh();
  await new Promise(setImmediate);
  definition = '{"name":"After"}';
  const reloading = app.reload(spaces[0]);
  release();
  await Promise.all([loading, reloading]);
  assert.deepEqual(spaces.map(space => app.row(space)[1]), ["After", "After", "Before"]);
  const count = reads.length;
  app.state.now += 600_000;
  await app.refresh();
  assert.equal(reads.length, count, "Time and rendering cause no config reads");
});

test("ordinary spaces keep stock names and branches while sharing initial folder grouping with projects", async () => {
  const folder = "/repos/gitlab.com/example-work/app/main";
  const ordinary = { id: "ordinary", folder, name: "main", tabs: [{ id: "terminal" }] };
  const project = { id: "project", folder, name: "Picker label" };
  const spaces = [ordinary];
  const reads = [];
  const app = await fixture(spaces, async (_bin, args) => args.includes("--git-common-dir")
    ? { code: 0, stdout: "/repos/gitlab.com/example-work/app/.bare\n" }
    : { code: 1, stderr: "not a git repository", stdout: "" },
  async path => { reads.push(path); return '{"name":"Configured project name"}'; }, {});
  app.view.refreshGit = () => {};
  app.view.folderConfig = JSON.parse(await readFile(new URL("fixtures/folders.json", import.meta.url), "utf8"));
  await app.refresh();
  assert.deepEqual(reads, []);
  assert.deepEqual(app.row(ordinary, { branch: "main" }), ["M", "main", "main"]);
  assert.equal(app.view.folderFor(ordinary), "work");
  await app.reload(ordinary);
  assert.deepEqual(reads, [], "An ordinary space cannot load a name through a reload command either");
  spaces.push(project);
  app.marked.project = true;
  await app.refresh();
  assert.equal(reads.length, 1, "A newly marked project loads its name even if the root was already cached");
  assert.deepEqual(app.row(project), ["C", "Configured project name"]);
  assert.deepEqual(app.row(ordinary), ["M", "main"], "Sharing a directory cache cannot leak project names");
  assert.equal(app.view.folderFor(project), app.view.folderFor(ordinary));
  assert.notEqual(app.view.folderKey(project), app.view.folderKey(ordinary));
  ordinary.name = "notes";
  app.state.panes = [{ tab: "terminal", cwd: "/notes" }];
  await app.refresh();
  assert.deepEqual(app.row(ordinary, { branch: "different" }), ["N", "notes", "different"]);
  ordinary.name = "My scratch space";
  assert.deepEqual(app.row(ordinary), ["M", "My scratch space"]);
});
