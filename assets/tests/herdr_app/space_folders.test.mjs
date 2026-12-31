import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { ASSIGNMENTS, assignmentKey, spaceAssignmentKey, matchFolder, orderFolders, parseFolders } from "../../../dot_config/herdr-app/mods/pbogut-spaces/folders.js";

const config = parseFolders(await readFile(new URL("fixtures/folders.json", import.meta.url), "utf8"));

test("configured rules match namespaces on any machine without matching similar names", () => {
  for (const prefix of ["/storage/projects", "/srv/repos", "/home/someone/code"]) {
    assert.equal(matchFolder(`${prefix}/gitlab.com/example-work/pms`, config), "work");
    for (const host of ["github.com", "gitlab.com", "codeberg.org"]) {
      for (const owner of ["example-personal", "example-side-projects"]) {
        assert.equal(matchFolder(`${prefix}/${host}/${owner}/project`, config), "personal");
      }
    }
    for (const path of ["github.com/example-personal-extra", "github.com/not-example-personal", "gitlab.com/example-work-old", "other/github.com-example-personal"]) {
      assert.equal(matchFolder(`${prefix}/${path}/project`, config), "other");
    }
  }
  assert.equal(matchFolder("/home/example-personal/.local/share/chezmoi", config), "personal");
  assert.equal(matchFolder("/home/remote/.local/share/chezmoi/nested", config), "personal");
  assert.equal(matchFolder("/home/example-personal/unrelated", config), "other");
  assert.equal(matchFolder("", config), "other");
});

test("more specific rules win; absolute paths are anchored and trailing slashes are accepted", () => {
  const rules = parseFolders(JSON.stringify({
    ...config,
    rules: [
      { path: "gitlab.com/example-work/", folder: "work" },
      { path: "gitlab.com/example-work/sandbox", folder: "personal" },
      { path: "/srv/gitlab.com/example-work/sandbox", folder: "other" },
    ],
  }));
  assert.equal(matchFolder("/code/gitlab.com/example-work/sandbox/.bare/", rules), "personal");
  assert.equal(matchFolder("/code/gitlab.com/example-work/sandbox-more", rules), "work");
  assert.equal(matchFolder("/srv/gitlab.com/example-work/sandbox", rules), "other");
  assert.equal(matchFolder("/elsewhere/srv/gitlab.com/example-work/sandbox", rules), "personal");
});

test("invalid folder configuration is rejected rather than dropping unmatched rows", () => {
  for (const value of [
    null, {}, { ...config, folders: ["work", "work"] }, { ...config, fallback: "work" },
    { ...config, folders: ["snoozed"] }, { ...config, fallback: "snoozed" },
    { ...config, rules: [{ path: "repo", folder: "snoozed" }] },
    { ...config, rules: [{ path: "gitlab.com", folder: "missing" }] },
    ...["~/.local", "../repo", "repo/*", "/", "///", "repo//other"].map(path => ({ ...config, rules: [{ path, folder: "work" }] })),
  ]) {
    assert.throws(() => parseFolders(JSON.stringify(value)));
  }
});

test("folder order stays inside machine blocks and retains sibling worktree order", () => {
  const rows = [
    { w: { id: "notes", folder: "/notes" } },
    { w: { id: "personal", folder: "/repos/github.com/example-personal/dotfiles" } },
    { w: { id: "main", folder: "/repos/gitlab.com/example-work/pms" }, tree: null },
    { w: { id: "worktree", folder: "/elsewhere" }, tree: "└─" },
    { w: { id: "remote-personal", folder: "/repos/github.com/example-side-projects/app", machine: "server" } },
    { w: { id: "remote-work", folder: "/repos/gitlab.com/example-work/api", machine: "server" } },
  ];
  const ordered = orderFolders(rows.map(row => ({
    ...row, folder: matchFolder(row.w.id === "worktree" ? rows[2].w.folder : row.w.folder, config),
  })), config);
  assert.deepEqual(ordered.map(row => row.w.id), ["main", "worktree", "personal", "notes", "remote-work", "remote-personal"]);
  assert.equal(ordered[1].tree, "└─");
  assert.deepEqual(rows.map(row => row.w.id), ["notes", "personal", "main", "worktree", "remote-personal", "remote-work"]);
});

// Record native element callbacks so tests can fold a real sidebar header and
// check row indexes without running a window or touching the user's app state.
function element() {
  const value = { attrs: {}, nodes: [] };
  const el = new Proxy(value, { get(target, key) {
    if (key in target) return target[key];
    if (key === "child") return child => { value.nodes.push(child); return el; };
    if (key === "children") return children => { value.nodes.push(...children); return el; };
    if (key === "when") return (condition, callback) => condition ? callback(el) : el;
    return (...args) => {
      value.attrs[key] = args;
      if (key.startsWith("on_mouse_") && typeof args[0] === "string") value.attrs[`${key}:${args[0]}`] = args[1];
      return el;
    };
  } });
  return el;
}

function find(el, id) {
  if (el?.attrs?.id?.[0] === id) return el;
  for (const child of el?.nodes ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
}

async function sidebar(spaces, storage = new Map(), shared = new Map()) {
  const tasks = [], moves = [];
  const remote = [...new Set(spaces.map(s => s.machine).filter(Boolean))].map(name => ({ name, layout: "ready" }));
  const state = { config: JSON.stringify(config), remote, scrolled: [], notices: [], overlays: [], commands: [], props: {},
    exec: async () => ({ code: 1, stdout: "", stderr: "not a git repository" }) };
  state.now = Date.now();
  state.windowActive = true;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [state.now])); }
    static now() { return state.now; }
  }
  const context = vm.createContext({ Date: Clock, localStorage: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
  } });
  const mock = values => new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
  const mods = {
    "./picker.js": mock({ default: class {} }),
    "gpui-kit": mock({ View: class {}, div: element, svg: element, image: element }),
    "gpui-base": mock({ v_flex: element, h_flex: element,
      CalendarState: { new() {
        let day;
        return {
          value: () => day, set_value: value => { day = value; },
          year: () => Number(day.slice(0, 4)), month: () => Number(day.slice(5, 7)),
          month_days: () => [[[day]]],
        };
      } }, ScrollHandle: { new: () => ({
      scroll_to_item: index => state.scrolled.push(index),
    }) } }),
    herdr: mock({
      spaces: () => spaces, panes: () => state.panes ?? [], machines: () => [{ name: null, layout: "ready" }, ...state.remote],
      window: () => ({ active: state.windowActive }), layout: () => ({}), theme: () => ({}),
      run(command, args) {
        state.commands.push({ command, args });
        if (command !== "space.move") return;
        moves.push(args);
        const index = spaces.findIndex(s => s.id === args.id);
        spaces.splice(args.index - 1, 0, ...spaces.splice(index, 1));
      },
      openOverlay: options => state.overlays.push(options), closeOverlay() {}, keys: () => [], props: () => state.props,
      shared: key => shared.get(key), setShared: (key, value) => shared.set(key, value),
      watchFolder() {}, notify: value => state.notices.push(value),
      hc: async () => ({ code: 0, stdout: '{"machines":[]}' }), checking: () => false,
      nextCommand: () => new Promise(() => {}),
      appHome: () => "/app", readTextFile: async path => path === "/app/folders.json" ? state.config : null,
      exec: (...args) => state.exec(...args),
    }),
  };
  const source = new URL("../../../dot_config/herdr-app/mods/pbogut-spaces/main.js", import.meta.url);
  mods["./availability.js"] = new vm.SourceTextModule(await readFile(new URL("availability.js", source), "utf8"), { context });
  mods["./open-snooze.js"] = new vm.SourceTextModule(await readFile(new URL("open-snooze.js", source), "utf8"), { context });
  mods["./hints.js"] = new vm.SourceTextModule(await readFile(new URL("hints.js", source), "utf8"), { context });
  mods["./snooze-calendar.js"] = new vm.SourceTextModule(await readFile(new URL("snooze-calendar.js", source), "utf8"), { context });
  mods["./snooze.js"] = new vm.SourceTextModule(await readFile(new URL("snooze.js", source), "utf8"), { context });
  for (const name of ["snooze-state.js", "roles.js", "agent-appearance.js"])
    mods[`./${name}`] = new vm.SourceTextModule(await readFile(new URL(name, source), "utf8"), { context });
  mods["./definition.js"] = new vm.SourceTextModule(await readFile(new URL("definition.js", source), "utf8"), { context });
  mods["./projects.js"] = new vm.SourceTextModule(await readFile(new URL("projects.js", source), "utf8"), { context });
  const folders = new vm.SourceTextModule(await readFile(new URL("folders.js", source), "utf8"), { context });
  await folders.link(() => {});
  const menu = new vm.SourceTextModule(await readFile(new URL("menu.js", source), "utf8"), { context });
  await menu.link(name => name === "./folders.js" ? folders : mods[name]);
  const main = new vm.SourceTextModule(await readFile(source, "utf8"), { context });
  await main.link(name => name === "./folders.js" ? folders : name === "./menu.js" ? menu : mods[name]);
  await main.evaluate();
  const cx = { spawn: callback => tasks.push(callback(cx)), notify() {}, stop_propagation() {}, bind_keys() {},
    focus_handle: () => ({ focus() {} }), timer: { every() {} } };
  const view = new main.namespace.default();
  // The controller's nextCommand loop stays alive for the lifetime of the view.
  view.init({}, { ...cx, spawn: fn => fn(cx) });
  const flush = async () => { while (tasks.length) await Promise.all(tasks.splice(0)); };
  const reload = async () => { view.reloadFolders(cx); await flush(); };
  await reload();
  const popup = () => {
    state.props = state.overlays.at(-1).props;
    const menuView = new main.namespace.default();
    menuView.init({}, cx);
    state.props = {};
    return menuView;
  };
  return { view, state, storage, shared, moves, cx, flush, reload, popup };
}

test("folder sorting changes only local native indexes, even with folded folders", async () => {
  const spaces = [
    { id: "notes", name: "notes", folder: "/notes" },
    { id: "personal", name: "dotfiles", folder: "/repos/github.com/example-personal/dotfiles" },
    { id: "work", name: "pms", folder: "/repos/gitlab.com/example-work/pms", active: true },
    { id: "remote-personal", name: "site", folder: "/srv/github.com/example-side-projects/site", machine: "server" },
    { id: "remote-work", name: "api", folder: "/srv/gitlab.com/example-work/api", machine: "server" },
  ];
  const { view, state, cx, moves } = await sidebar(spaces);
  view.machines = [{ name: "server", state: "connected" }];
  let rows = view.grouped({}, false);
  assert.deepEqual(spaces.map(s => s.id), ["work", "personal", "notes", "remote-personal", "remote-work"]);
  assert.deepEqual(Array.from(view.ordered(), r => r.w.id), ["work", "personal", "notes", "remote-work", "remote-personal"]);
  state.now += 1500;
  view.ordered();
  assert.ok(moves.every(move => !move.id.startsWith("remote-")));
  assert.equal(rows[view.activeAt].attrs.id[0], "space-work");
  const moved = moves.length;
  const workHeader = rows.find(row => row.attrs.id[0] === 'folder-[null,"work"]');
  workHeader.attrs["on_mouse_up:left"](null, cx);
  rows = view.grouped({}, false);
  assert.equal(rows.some(row => row.attrs.id[0] === "space-work"), false, "The current folder can be folded manually");
  assert.equal(moves.length, moved, "Folding does not change native numbering");
  spaces.forEach(s => { s.active = s.id === "remote-work"; });
  view.folded.add("server");
  view.foldersFolded.add('["server","work"]');
  rows = view.grouped({}, false);
  assert.equal(view.folded.has("server"), false);
  assert.equal(view.foldersFolded.has('["server","work"]'), false);
  assert.equal(rows[view.activeAt].attrs.id[0], "space-remote-work", "Scroll index includes earlier machines and folders");
  spaces.forEach(s => { s.active = s.id === "work"; });
  rows = view.grouped({}, false);
  assert.equal(rows[view.activeAt].attrs.id[0], "space-work", "Switching back reveals the folded folder");
});

test("a retained layout leaves only the machine row until reconnection finishes", async () => {
  const app = await sidebar([
    { id: "local", name: "Local", folder: "/notes" },
    { id: "server/remote", name: "Remote", folder: "/remote", machine: "server", active: true },
  ]);
  // The slow hc listing can still say connected after the layout is unavailable.
  app.view.machines = [{ name: "server", state: "connected" }];
  app.view.showEmptyFolders = true;
  assert.ok(find(app.view.render(app.cx), "space-server/remote"));
  for (const layout of ["unavailable", "loading"]) {
    app.state.remote[0].layout = layout;
    const tree = app.view.render(app.cx);
    const header = find(tree, "machine-server");
    assert.ok(header);
    assert.equal(header.attrs.on_click, undefined);
    assert.equal(find(tree, "machine-add-server"), undefined);
    assert.equal(find(tree, "space-server/remote"), undefined);
    assert.equal(find(tree, 'folder-["server","other"]'), undefined);
    assert.deepEqual(Array.from(app.shared.get("pbogut.spaces.rows"), r => r.id), ["local"]);
    assert.deepEqual(Array.from(app.shared.get("pbogut.spaces.hintTargets")), ["local"]);
    const rail = app.view.grouped({}, true);
    assert.ok(rail.some(row => find(row, "machine-server")));
    assert.deepEqual(Array.from(app.view.hintTargets), ["local"]);
  }
  app.state.remote[0].layout = "ready";
  assert.ok(find(app.view.render(app.cx), "space-server/remote"));
});

test("the plus beside the folder controls opens New project", async () => {
  const app = await sidebar([]);
  find(app.view.render(app.cx), "new-project").attrs.on_click[0]();
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.new-project");
});

test("empty-folder toggle and folding persist across sidebar reloads", async () => {
  const spaces = [{ id: "notes", name: "notes", folder: "/notes", active: true }];
  const app = await sidebar(spaces);
  let tree = app.view.render(app.cx);
  assert.equal(find(tree, 'folder-[null,"work"]'), undefined);
  find(tree, "space-empty-folders").attrs.on_click[0](null, app.cx);
  tree = app.view.render(app.cx);
  assert.ok(find(tree, 'folder-[null,"work"]'));
  assert.ok(find(tree, 'folder-[null,"personal"]'));
  find(tree, 'folder-[null,"work"]').attrs["on_mouse_up:left"](null, app.cx);
  await app.flush();
  const reopened = await sidebar(spaces, app.storage);
  assert.equal(reopened.view.showEmptyFolders, true);
  assert.equal(reopened.view.foldersFolded.has('[null,"work"]'), true);
  const next = reopened.view.render(reopened.cx);
  find(next, "space-empty-folders").attrs.on_click[0](null, reopened.cx);
  assert.equal(find(reopened.view.render(reopened.cx), 'folder-[null,"work"]'), undefined);
  await reopened.flush();
});

test("folder checklist hides spaces across machines and preserves their folder metadata for Agents", async () => {
  const spaces = [
    { id: "local", name: "Local", folder: "/repos/gitlab.com/example-work/api", active: true },
    { id: "remote", name: "Remote", folder: "/srv/gitlab.com/example-work/api", machine: "server" },
    { id: "notes", name: "Notes", folder: "/notes" },
  ];
  const app = await sidebar(spaces);
  app.view.showEmptyFolders = true;
  find(app.view.render(app.cx), "space-folder-filter").attrs.on_click[0]();
  assert.equal(app.state.commands.at(-1).command, "pbogut-keys.folder-filter-at-pointer");
  app.state.overlays.push({ props: { folderFilter: ["work", "personal", "other"], folderHints: { work: "f", personal: "j", other: "d" } } });
  const menu = app.popup();
  const option = name => find(menu.render(app.cx), `filter-${name}`);
  assert.ok(option("personal").attrs.checked[0]);
  const press = (keystroke, is_held = false) => menu.render(app.cx).attrs.on_key_down[0]({ keystroke, is_held }, app.cx);
  press("f");
  press("f", true);
  assert.equal(option("work").attrs.checked[0], false);
  const rebuilt = await sidebar(spaces, new Map(), app.shared);
  rebuilt.view.showEmptyFolders = true;
  const tree = rebuilt.view.render(rebuilt.cx);
  for (const id of ["space-local", "space-remote", 'folder-[null,"work"]', 'folder-["server","work"]']) {
    assert.equal(find(tree, id), undefined);
  }
  assert.ok(find(tree, "space-notes"));
  assert.equal(app.shared.get("pbogut.spaces.rows").find(r => r.id === "local").folder, "work");
  assert.deepEqual(Array.from(app.shared.get("pbogut.spaces.hintTargets")), ["notes"]);
  option("other").attrs.on_click[0]();
  assert.equal(find(rebuilt.view.render(rebuilt.cx), "space-notes"), undefined);
  option("work").attrs.on_click[0]();
  assert.ok(find(rebuilt.view.render(rebuilt.cx), "space-local"));
  await Promise.all([app.flush(), rebuilt.flush()]);
});

test("picker rows match sidebar machine, folder and worktree order, including folded spaces", async () => {
  const spaces = [
    { id: "z", name: "Z remote", machine: "z-server", folder: "/notes" },
    { id: "notes", name: "Notes", folder: "/notes" },
    { id: "linked", name: "Raw feature", folder: "/outside" },
    { id: "main", name: "Raw main", folder: "/repos/gitlab.com/example-work/pms" },
    { id: "a", name: "A remote", machine: "a-server", folder: "/notes" },
  ];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { main: true, linked: true });
  const repo = spaces.find(s => s.id === "main").folder;
  for (const id of ["main", "linked"]) {
    const space = spaces.find(s => s.id === id);
    app.view.projects.set(JSON.stringify([null, space.folder]), { root: repo, name: "Pharmacy" });
    app.view.git[JSON.stringify([null, space.folder])] = {
      repo, linked: id === "linked", branch: id === "main" ? "main" : "2026-11-18-feature", ahead: 2, behind: 1,
    };
  }
  const visible = app.view.grouped({}, false).filter(row => row.attrs.id[0].startsWith("space-"));
  const snapshot = app.shared.get("pbogut.spaces.rows");
  const folders = app.shared.get("pbogut.spaces.folders");
  assert.deepEqual(JSON.parse(JSON.stringify(folders)), { names: ["work", "personal", "other", "snoozed"], fallback: "other" });
  assert.deepEqual(Array.from(snapshot, row => row.id), ["linked", "main", "notes", "a", "z"]);
  assert.deepEqual(Array.from(snapshot, row => `space-${row.id}`), Array.from(visible, row => row.attrs.id[0]));
  assert.equal(snapshot[1].name, "Pharmacy");
  assert.equal(snapshot[1].folder, "work");
  assert.equal(snapshot[0].branch, "2026-11-18-feature");
  assert.equal(snapshot[0].tree, null, "A linked checkout isn't a child of the primary checkout");
  app.view.foldersFolded.add('[null,"work"]');
  app.view.folded.add("a-server");
  app.view.grouped({}, false);
  assert.equal(app.shared.get("pbogut.spaces.rows"), snapshot, "Folding neither hides picker rows nor republishes unchanged data");
  assert.equal(app.shared.get("pbogut.spaces.folders"), folders, "Unchanged folder metadata is not republished");
  app.view.folderConfig = { folders: ["personal", "work", "empty"], fallback: "unfiled", rules: [] };
  app.view.grouped({}, false);
  assert.deepEqual(JSON.parse(JSON.stringify(app.shared.get("pbogut.spaces.folders"))),
    { names: ["personal", "work", "empty", "unfiled", "snoozed"], fallback: "unfiled" });
});

test("projects group at their first worktree and fold independently of registered children", async () => {
  const spaces = ["feature", "tax", "other", "bugfix"].map(id => ({
    id, name: "PMS", folder: `/repo/${id}`, active: id === "feature",
  }));
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", Object.fromEntries(spaces.map(s => [s.id, true])));
  const branches = { feature: "2026-12-21-feature", tax: "2026-12-21-feature--tax-fix", other: "other" };
  for (const { id, folder } of spaces) {
    const key = JSON.stringify([null, folder]);
    app.view.projects.set(key, { name: "PMS", nameLoaded: true });
    app.view.git[key] = { repo: id === "other" ? '[null,"/other/.bare"]' : '[null,"/repo/.bare"]',
      branch: branches[id] ?? id, linked: true, identity: id, ahead: id === "feature" ? 2 : 0 };
  }
  app.shared.set("pbogut.projects.forks", { tax: {
    space: "tax", name: "tax-fix", identity: "tax", branch: branches.tax, folder: "/repo/tax",
    parentSpace: "feature", parentProject: "/repo/feature", parentIdentity: "feature",
    parentBranch: branches.feature, commonDir: "/repo/.bare",
  } });
  const text = el => typeof el === "string" ? [el] : el.nodes.flatMap(text);
  const render = () => app.view.grouped({}, false);
  const labels = rows => Array.from(rows.filter(el => el.attrs.id[0].startsWith("space-")),
    el => [el.attrs.id[0], el.nodes[0].attrs.pl?.[0] ?? 0, ...text(el)]);
  const rows = render();
  const header = rows[1];
  assert.match(header.attrs.id[0], /^project-/);
  assert.ok(text(header).includes("PMS"));
  assert.deepEqual(labels(rows), [
    ["space-feature", 22, "feature", "↑2"],
    ["space-tax", 34, "tax-fix"],
    ["space-bugfix", 22, "bugfix"],
    ["space-other", 0, "P", "PMS", "other"],
  ]);
  assert.equal(rows[app.view.activeAt].attrs.id[0], "space-feature");
  assert.deepEqual(spaces.map(s => s.id), ["feature", "tax", "bugfix", "other"]);
  const snapshot = app.shared.get("pbogut.spaces.rows");
  assert.deepEqual(Array.from(snapshot, r => r.id), spaces.map(s => s.id));
  assert.equal(snapshot[1].depth, 1, "The picker has no extra header");
  assert.equal(snapshot[1].parentSpaceId, "feature");
  assert.equal(snapshot[1].canCreateChild, true);
  assert.ok(snapshot[0].projectId);
  assert.equal(snapshot[1].projectId, snapshot[0].projectId);
  assert.equal(snapshot[2].projectId, snapshot[0].projectId);
  assert.equal(snapshot[3].projectId, null);
  const toggle = find(rows[2], "toggle-children-feature");
  header.attrs["on_mouse_down:left"](null, app.cx);
  toggle.attrs["on_mouse_up:left"](null, app.cx);
  assert.equal(app.view.pressed, null);
  assert.equal(labels(render()).length, 4, "Releasing over a child chevron cancels the drag");
  toggle.attrs["on_mouse_up:left"](null, app.cx);
  header.attrs["on_mouse_down:left"](null, app.cx);
  header.attrs["on_mouse_up:left"](null, app.cx);
  assert.deepEqual(labels(render()).map(([id]) => id), ["space-other"]);
  assert.deepEqual(Array.from(app.view.hintTargets), ["other"]);
  assert.equal(app.shared.get("pbogut.spaces.rows"), snapshot);
  spaces[0].active = false;
  spaces[2].active = true;
  assert.deepEqual(labels(render()).map(([id]) => id), ["space-feature", "space-bugfix", "space-other"]);
  spaces[2].active = false;
  spaces[1].active = true;
  assert.equal(labels(render()).length, 4);
  app.shared.set("pbogut.spaces.snoozes", { '[null,"/repo/bugfix"]': null });
  assert.deepEqual(labels(render()).slice(0, 2), [
    ["space-feature", 0, "P", "PMS", "↑2", "feature"], ["space-tax", 22, "tax-fix"],
  ]);
  assert.ok(!render().some(el => el.attrs.id[0].startsWith("project-")));
  app.shared.set("pbogut.spaces.snoozes", { '[null,"/repo/tax"]': null });
  render();
  assert.equal(app.shared.get("pbogut.spaces.rows").find(r => r.id === "tax").parentSpaceId, null);
});

test("a missing or uncertain checkout never overwrites the owner's worktree order", async () => {
  const spaces = ["a", "b", "c"].map(id => ({ id, name: id, folder: `/repo/${id}` }));
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { a: true, b: true, c: true });
  const key = id => JSON.stringify([null, `/repo/${id}`]);
  const git = id => ({ repo: '[null,"/repo/.bare"]', branch: id, linked: true });
  app.view.git[key("a")] = git("a");
  app.view.git[key("c")] = git("c");
  app.view.ordered();
  app.state.exec = async () => { throw new Error("offline"); };
  await app.view.check(key("b"), app.cx);
  app.view.ordered();
  app.state.exec = async (_bin, args) => ({ code: 0, stdout: args.includes("--git-common-dir") ? "/repo/.bare\n"
    : args.includes("--show-toplevel") ? "/repo/b\n" : args.includes("symbolic-ref") ? "refs/heads/b\n" : "0 0\n" });
  app.view.watch = () => {};
  const retry = app.view.check(key("b"), app.cx);
  app.view.ordered();
  await retry;
  assert.ok(!app.view.unsure.has(key("b")));
  assert.deepEqual(Array.from(app.view.ordered(), row => row.w.id), ["a", "b", "c"]);
  assert.deepEqual(app.moves, []);
});

test("a single marked checkout keeps its native nesting under an ordinary primary space", async () => {
  const app = await sidebar([{ id: "p", folder: "/repo" }, { id: "task", folder: "/task" }]);
  app.shared.set("pbogut.projects.spaces", { task: true });
  app.view.git['[null,"/repo"]'] = { repo: "/repo/.git", linked: false, branch: "main" };
  app.view.git['[null,"/task"]'] = { repo: "/repo/.git", linked: true, branch: "work" };
  assert.deepEqual(Array.from(app.view.ordered(), r => [r.project, r.tree]), [[null, null], [null, "└─"]]);
});

test("a new child first appears under its parent and stays there through Core and Git updates", async () => {
  for (const machine of [null, "desk"]) {
    const id = name => machine ? `${machine}/${name}` : name;
    const parent = { id: id("p"), machine, folder: "/repo/cart", name: "Cart" };
    const child = { id: id("c"), machine, folder: "/repo/cart--tax", name: "cart--tax", active: true };
    const other = { id: id("other"), machine, folder: "/elsewhere", name: "Other" };
    const spaces = [parent, other];
    const { view, shared, moves, state } = await sidebar(spaces);
    const fork = { name: "tax", branch: child.name, folder: child.folder, identity: "child", commonDir: "/repo/.bare",
      parentSpace: parent.id, parentProject: parent.folder, parentIdentity: "parent", parentBranch: "cart" };
    const marked = { [parent.id]: true };
    shared.set("pbogut.projects.spaces", marked);
    shared.set("pbogut.projects.forks", { [id("fork")]: fork });
    shared.set(ASSIGNMENTS, { [assignmentKey(machine, fork.commonDir)]: "work" });
    const key = w => JSON.stringify([machine, w.folder]);
    const repo = JSON.stringify([machine, fork.commonDir]);
    view.projects.set(key(parent), { directory: fork.commonDir });
    view.git[key(parent)] = { repo, branch: "cart", linked: true };
    const render = () => {
      view.grouped({}, false);
      return Array.from(shared.get("pbogut.spaces.rows"), r => [r.id, r.folder, r.childName, r.tree]);
    };
    const before = render();
    spaces.push(child);
    assert.deepEqual(render(), before);
    // Git can finish before space.new returns the exact ID to the tab controller.
    if (machine) {
      view.git[key(child)] = { repo, branch: child.name, linked: true };
      state.now += 1600;
    }
    assert.deepEqual(render(), before);
    marked[child.id] = true;
    const expected = [before[0], [child.id, "work", "tax", "└─"], before[1]];
    assert.deepEqual(render(), expected, "No standalone row or temporary project group");
    assert.equal(fork.space, undefined, "The preview stays local to the sidebar");
    assert.equal(view.git[key(parent)].identity, undefined);
    view.git[key(child)] = { repo, branch: child.name, linked: true };
    assert.deepEqual(render(), expected);
    fork.space = child.id;
    view.projects.set(key(child), { directory: fork.commonDir });
    view.projects.delete(key(parent));
    const delayed = render();
    assert.deepEqual(delayed[1], [child.id, delayed[0][1], "tax", "└─"], "A late parent folder keeps the child nested");
    view.projects.set(key(parent), { directory: fork.commonDir });
    assert.deepEqual(render(), expected);
    view.git[key(parent)].identity = fork.parentIdentity;
    assert.deepEqual(render(), expected);
    assert.deepEqual(moves, [], "Only verified links can change native ordering");
    view.git[key(child)].identity = fork.identity;
    assert.deepEqual(render(), expected);
    assert.deepEqual(moves.map(m => m.id), machine ? [] : [child.id]);
  }
});

test("the child preview ignores other spaces and ends on timeout or conflicting checkout evidence", async () => {
  for (const reason of ["timeout", "replacement", "switched", "failed", "duplicate", "old ID"]) {
    const parent = { id: "p", folder: "/cart" };
    const spaces = [parent, { id: "desk/p", machine: "desk", folder: "/cart" }];
    const { view, shared, state } = await sidebar(spaces);
    const fork = { name: "tax", folder: "/cart--tax", branch: "cart--tax", commonDir: "/repo/.git",
      parentSpace: "p", parentProject: "/cart", parentBranch: "cart", parentIdentity: "parent", identity: "child" };
    if (reason === "old ID") fork.space = "old";
    shared.set("pbogut.projects.forks", { fork });
    const marked = { p: true, "desk/p": true, "desk/c": true, c: true };
    shared.set("pbogut.projects.spaces", marked);
    const checkout = { repo: '[null,"/repo/.git"]', identity: "parent", branch: "cart", linked: true };
    view.git['[null,"/cart"]'] = checkout;
    const key = '[null,"/cart--tax"]';
    view.git[key] = { repo: checkout.repo, branch: fork.branch, linked: true };
    view.git['["desk","/cart--tax"]'] = { ...view.git[key], repo: '["desk","/repo/.git"]' };
    spaces.push({ id: "c", folder: fork.folder }, { id: "shell", folder: fork.folder },
      { id: "desk/c", machine: "desk", folder: fork.folder });
    if (reason === "duplicate") marked.shell = true;
    const worktreeIds = () => Array.from(view.ordered().filter(r => r.worktree), r => r.w.id);
    if (reason === "duplicate" || reason === "old ID") {
      assert.deepEqual(worktreeIds(), [], reason);
      continue;
    }
    assert.deepEqual(worktreeIds(), ["c"], reason);
    if (reason === "replacement") view.git[key].identity = "different";
    if (reason === "switched") checkout.branch = "other";
    if (reason === "failed") view.unsure.add(key);
    if (reason === "timeout") state.now += 5000;
    assert.deepEqual(worktreeIds(), [], reason);
    state.now += 1500;
    assert.ok(view.ordered().some(r => r.w.id === "shell"), "An ordinary shell remains accessible");
  }
});

for (const late of ["link", "marker", "folder", "parent folder"]) test(`a late ${late} cannot change sibling order after preview expiry`, async () => {
  const spaces = [{ id: "p", folder: "/p" }, { id: "old", folder: "/old" }];
  const { view, shared, state, moves } = await sidebar(spaces);
  const parent = { parentSpace: "p", parentProject: "/p", parentIdentity: "p", parentBranch: "p", commonDir: "/.bare" };
  const child = { ...parent, folder: "/new", name: "new", identity: "new" };
  shared.set("pbogut.projects.forks", { child, old: { ...parent, space: "old", folder: "/old", identity: "old" } });
  const marked = { p: true, new: late !== "marker", old: true };
  shared.set("pbogut.projects.spaces", marked);
  shared.set(ASSIGNMENTS, { [assignmentKey(null, "/.bare")]: "work" });
  spaces.splice(1, 0, { id: "new", folder: "/new" });
  if (late.endsWith("folder")) child.space = "new";
  for (const { id, folder } of spaces) {
    const key = JSON.stringify([null, folder]);
    view.git[key] = { repo: '[null,"/.bare"]', branch: id, identity: id, linked: true };
    if ((late === "folder" && id === "new") || (late === "parent folder" && id === "p")) continue;
    view.projects.set(key, { directory: "/.bare" });
  }
  const order = () => Array.from(view.ordered(), row => row.w.id);
  const first = order();
  if (late === "marker") assert.deepEqual(first, ["p", "old"]);
  else assert.equal(first.indexOf("new"), first.indexOf("p") + 1);
  state.now += 5100;
  order();
  marked.new = true;
  order();
  assert.deepEqual(moves, []);
  view.projects.set('[null,"/new"]', { directory: "/.bare" });
  view.projects.set('[null,"/p"]', { directory: "/.bare" });
  child.space = "new";
  assert.deepEqual(order(), ["p", "new", "old"]);
  assert.deepEqual(moves, []);
});

test("a stuck link leaves other projects sortable and rejects failed or mismatched identities", async () => {
  for (const failed of [false, true]) {
    const spaces = [{ id: "p", folder: "/p" }, { id: "rest", name: "Rest", folder: "/rest" }];
    const { view, shared, state, moves } = await sidebar(spaces);
    spaces.push({ id: "new", folder: "/new" });
    shared.set("pbogut.projects.spaces", { p: true, new: true });
    shared.set("pbogut.projects.forks", { child: { name: "new", folder: "/new", identity: "new",
      parentSpace: "p", parentProject: "/p", parentIdentity: "p", parentBranch: "p", commonDir: "/.bare" } });
    const key = '[null,"/new"]';
    view.git['[null,"/p"]'] = { repo: '[null,"/.bare"]', branch: "p", identity: "p", linked: true };
    view.git[key] = { repo: '[null,"/.bare"]', branch: "new", linked: true };
    view.grouped({}, false);
    assert.ok(view.due(state.now, spaces, []).has(key), "Check the candidate before Core attaches it");
    state.now += 5100;
    shared.set(ASSIGNMENTS, { [spaceAssignmentKey(null, "rest")]: "work" });
    view.grouped({}, false);
    assert.deepEqual(moves.map(m => m.id), ["rest"]);
    assert.ok(view.sidebarRows.find(r => r.w.id === "new").pendingLink);
    view.watch = () => {};
    state.exec = async (bin, args) => {
      if (bin === "sh") return { code: failed ? 1 : 0, stdout: '"replacement"' };
      return { code: 0, stdout: args.includes("--git-common-dir") ? "/.bare\n"
        : args.includes("--show-toplevel") ? "/new\n" : args.includes("symbolic-ref") ? "refs/heads/new\n" : "0 0\n" };
    };
    await view.check(key, {});
    assert.ok(!view.ordered().find(r => r.w.id === "new").pendingLink);
  }
});

test("dragging another project preserves native sibling order before and after preview expiry", async () => {
  const spaces = ["p", "b1", "b2", "solo"].map(id => ({ id, folder: `/${id}` }));
  const { view, shared, moves, state } = await sidebar(spaces);
  spaces.push({ id: "new", folder: "/new" }, { id: "old", folder: "/old" });
  shared.set("pbogut.projects.spaces", Object.fromEntries(spaces.map(s => [s.id, true])));
  const fork = { name: "new", folder: "/new", identity: "new",
    parentSpace: "p", parentProject: "/p", parentIdentity: "p", parentBranch: "p", commonDir: "/p/.bare" };
  shared.set("pbogut.projects.forks", { fork, old: { ...fork, space: "old", folder: "/old", name: "old", identity: "old" } });
  for (const { id, folder } of spaces) {
    const repo = id.startsWith("b") ? "b" : id === "solo" ? "solo" : "p";
    view.git[JSON.stringify([null, folder])] = { repo: `[null,"/${repo}/.bare"]`, identity: id, branch: id, linked: true };
  }
  view.grouped({}, false);
  assert.deepEqual(Array.from(view.sidebarRows, r => r.w.id), ["p", "new", "old", "b1", "b2", "solo"]);
  const source = view.dragRow("b1");
  view.pressed = source.project;
  view.moveRows(source, view.dragRow("solo"));
  assert.deepEqual(spaces.map(s => s.id), ["p", "solo", "b1", "b2", "new", "old"]);
  assert.deepEqual(moves.map(m => m.id), ["solo"]);
  state.now += 5100;
  view.grouped({}, false);
  view.moveRows(view.dragRow("b1"), view.dragRow("solo"));
  assert.deepEqual(spaces.map(s => s.id), ["p", "b1", "b2", "solo", "new", "old"]);
});

test("child worktrees follow the recorded parent, fold locally and reveal on selection", async () => {
  const parent = { id: "p", name: "Cart redesign", folder: "/repo/cart", active: true };
  const tax = { id: "a", folder: "/repo/cart--tax", tabs: [{ id: "shell" }] };
  const spaces = [tax, { id: "other", folder: "/repo/cart--other" }, parent,
    { id: "b", folder: "/repo/cart--receipt" }, { id: "ordinary", name: "Shell", folder: tax.folder }];
  const app = await sidebar(spaces);
  const marked = { p: true, a: true, b: true, other: true };
  app.shared.set("pbogut.projects.spaces", marked);
  app.view.projects.set(JSON.stringify([null, tax.folder]), { name: "Store", nameLoaded: true });
  app.state.panes = [{ tab: "shell", cwd: "/tmp" }];
  for (const w of spaces.filter(w => ["p", "a", "b"].includes(w.id))) {
    app.view.git[JSON.stringify([null, w.folder])] = { repo: '[null,"/repo/.bare"]', identity: w.id,
      branch: w.folder.split("/").pop(), linked: true };
  }
  const child = (space, name) => ({ space, name, identity: space, folder: `/repo/cart--${name}`, branch: `cart--${name}`, commonDir: "/repo/.bare",
    parentProject: parent.folder, parentFolder: parent.folder, parentSpace: "p", parentIdentity: "p", parentBranch: "cart" });
  app.shared.set("pbogut.projects.forks", { one: child("a", "tax"), two: child("b", "receipt") });
  const ids = view => Array.from(view.ordered(), row => row.w.id);
  const rows = () => app.shared.get("pbogut.spaces.rows");
  let tree = app.view.render(app.cx);
  assert.deepEqual(ids(app.view), ["other", "p", "a", "b", "ordinary"]);
  assert.deepEqual(Array.from(rows(), row => row.tree), [null, null, "├─", "└─", null]);
  assert.equal(rows()[2].childName, "tax");
  assert.equal(rows()[2].name, "Store");
  assert.equal(rows()[2].branch, "");
  const checkout = app.view.git[JSON.stringify([null, tax.folder])];
  checkout.ahead = 7;
  app.view.git['[null,"/tmp"]'] = { branch: "elsewhere", ahead: 90 };
  app.view.render(app.cx);
  assert.equal(rows()[2].projectGit.ahead, 7);
  assert.equal(rows()[2].projectGit.branch, "cart--tax");
  app.view.unsure.add(JSON.stringify([null, tax.folder]));
  app.view.render(app.cx);
  const unresolved = rows().find(r => r.id === "a");
  assert.equal(unresolved.projectGit.ahead, 0);
  assert.equal(unresolved.projectGit.branch, "");
  app.view.unsure.clear();
  checkout.identity = "replacement";
  app.view.render(app.cx);
  assert.equal(rows().find(r => r.id === "a").canCreateChild, false);
  checkout.identity = "a";
  delete app.view.git['[null,"/tmp"]'];
  checkout.parentCounts = { ahead: 4, behind: 6 };
  tax.status = "blocked";
  tree = app.view.render(app.cx);
  const text = el => typeof el === "string" ? [el] : el.nodes.flatMap(text);
  assert.deepEqual(text(find(tree, "space-a")), ["tax", "↓6", "↑4", "!"]);
  assert.deepEqual([rows()[2].behind, rows()[2].ahead], [6, 4], "Counts follow the child after cd");
  assert.equal(rows().find(r => r.id === "ordinary").ahead, 7, "An ordinary space here still uses its upstream");
  delete checkout.parentCounts;
  delete checkout.ahead;
  delete tax.status;
  assert.match(rows()[2].worktreeSearchText, /Cart redesign/);
  assert.match(find(tree, "space-a").attrs.tooltip[0], /cart--tax\n\/repo\/cart--tax\nParent: cart\n\/repo\/cart/);
  app.state.panes = [];
  app.view.git[JSON.stringify([null, tax.folder])].branch = "experiment";
  tree = app.view.render(app.cx);
  assert.equal(rows()[2].branch, "experiment");
  assert.match(rows()[2].worktreeTip, /cart--tax[\s\S]+Terminal branch: experiment/);
  assert.equal(find(tree, "space-a").attrs.tooltip[0], rows()[2].worktreeTip);
  const toggle = find(tree, "toggle-children-p");
  toggle.attrs["on_mouse_down:left"](null, app.cx);
  toggle.attrs["on_mouse_up:left"](null, app.cx);
  tree = app.view.render(app.cx);
  assert.ok(!find(tree, "space-a") && !find(tree, "space-b"));
  assert.equal(rows().length, 5, "Folded children remain in picker and keyboard order");
  assert.deepEqual(Array.from(app.view.hintTargets), ["other", "p", "ordinary"]);
  assert.ok(app.state.commands.every(c => c.command !== "space.select"));
  const restarted = await sidebar(spaces, app.storage, app.shared);
  restarted.view.git = app.view.git;
  assert.ok(!find(restarted.view.render(restarted.cx), "space-a"));
  const peer = await sidebar(spaces, new Map(), app.shared);
  peer.view.git = app.view.git;
  assert.ok(find(peer.view.render(peer.cx), "space-a"));
  parent.active = false;
  tax.active = true;
  const visible = restarted.view.grouped({}, false);
  assert.equal(visible[restarted.view.activeAt].attrs.id[0], "space-a");
  assert.ok(find(restarted.view.render(restarted.cx), "space-b"));
});

test("child rows keep progress details on hover and use the Agents spinner and blocked badge", async () => {
  const space = { id: "tax", folder: "/repo/cart--tax" };
  const app = await sidebar([space]);
  const child = { space: space.id, folder: space.folder, identity: "child", name: "tax", branch: "cart--tax",
    parentBranch: "cart", parentSpace: "p", lastRollUp: { state: "rolled-up", childTip: "tip" } };
  app.shared.set("pbogut.projects.spaces", { tax: true });
  app.shared.set("pbogut.projects.forks", { child });
  app.view.git[JSON.stringify([null, space.folder])] = {
    branch: child.branch, identity: child.identity, rolledUpTip: "tip", linked: true, repo: "repo",
  };
  const theme = { working: "blue", blocked: "red", ansi2: "green", dim: "dim" };
  const render = () => {
    const row = app.view.ordered()[0];
    const element = app.view.row(row, theme);
    const cells = element.nodes[0].nodes;
    assert.ok(element.attrs.tooltip[0].includes(row.worktreeProgress));
    assert.ok(!cells.some(cell => cell.nodes.includes(row.worktreeProgress)));
    return cells.at(-1);
  };
  const tick = render();
  assert.deepEqual(tick.nodes, ["✓"]);
  assert.equal(tick.attrs.text_color[0], "green");
  app.view.git[JSON.stringify([null, space.folder])].parentCounts = { ahead: 0, behind: 3 };
  const text = el => typeof el === "string" ? [el] : el.nodes.flatMap(text);
  assert.deepEqual(text(app.view.row(app.view.ordered()[0], theme)).slice(1), ["cart--tax", "↓3", "✓"],
    "With the parent closed, its branch prefix stays on the left");
  for (const state of ["rebasing", "verified", "stopped", "waiting-for-parent", "retry-limit",
    "needs-verification", "verification-failed"]) {
    child.operation = { state };
    const icon = render();
    if (["rebasing", "verified"].includes(state)) {
      assert.equal(icon.attrs.spin[0], 900);
      assert.equal(icon.attrs.text_color[0], "blue");
    } else {
      assert.deepEqual(icon.nodes, ["!"]);
      assert.equal(icon.attrs.text_color[0], "red");
    }
  }
  space.status = "working";
  assert.equal(render().attrs.spin[0], 900);
  child.operation = { state: "retrying", retries: 17, reason: "The parent advanced." };
  assert.equal(render().attrs.spin[0], 900);
  assert.match(app.view.ordered()[0].worktreeTip, /Roll-up retry 17\/50\nThe parent advanced/);
  child.operation = { state: "retry-limit", retries: 50 };
  assert.deepEqual(render().nodes, ["!"]);
  space.status = "blocked";
  assert.deepEqual(render().nodes, ["!"]);
  space.status = "idle";
  delete child.operation;
  for (const state of ["opening", "starting", "failed"]) {
    child.assignment = { state };
    if (state === "failed") assert.deepEqual(render().nodes, ["!"]);
    else assert.equal(render().attrs.spin[0], 900);
  }
  child.archived = { childTip: "tip" };
  const archived = app.view.ordered()[0];
  assert.equal(archived.indicator, undefined);
  const name = app.view.row(archived, theme).nodes[0].nodes.find(cell => cell.nodes.includes("cart--tax"));
  assert.equal(name.attrs.text_color[0], "dim");
});

test("nested folds reveal the entire selected path and leave unrelated subtrees folded", async () => {
  const root = { id: "p", name: "Seasonal offer", active: true, folder: "/repo/cart" };
  const spaces = [root], forks = {};
  function add(parent, id, name) {
    const folder = `${parent.folder}--${id}`;
    const child = { id, folder, name };
    spaces.unshift(child);
    forks[id] = { space: id, name: id, identity: id, branch: folder.slice(6), folder, commonDir: "/repo/.bare",
      parentIdentity: parent.id, parentSpace: parent.id, parentFolder: parent.folder,
      parentProject: parent.folder, parentBranch: parent.folder.slice(6) };
    return child;
  }
  const sibling = add(root, "ui", "Storefront");
  add(sibling, "css", "Theme");
  const middle = add(root, "tax", "Regional tax");
  const parent = add(middle, "calc", "Computation");
  const leaf = add(parent, "round", "Rounding");
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", Object.fromEntries(spaces.map(s => [s.id, true])));
  app.shared.set("pbogut.projects.forks", forks);
  for (const w of spaces) app.view.git[JSON.stringify([null, w.folder])] = {
    repo: '[null,"/repo/.bare"]', identity: w.id, branch: w.folder.slice(6), linked: true,
  };
  const fold = id => find(app.view.render(app.cx), `toggle-children-${id}`).attrs["on_mouse_up:left"](null, app.cx);
  const visible = client => {
    client.view.render(client.cx);
    return Array.from(client.view.hintTargets);
  };
  assert.deepEqual(visible(app), ["p", "tax", "calc", "round", "ui", "css"]);
  fold("ui");
  fold("calc");
  fold("tax");
  fold("p");
  assert.deepEqual(visible(app), ["p"]);
  const rows = () => app.shared.get("pbogut.spaces.rows");
  assert.deepEqual(Array.from(rows(), r => r.depth ?? 0), [0, 1, 2, 3, 1, 2]);
  const search = () => rows().find(r => r.id === "round").worktreeSearchText;
  for (const ancestor of [root, middle, parent]) assert.ok(search().includes(ancestor.name));
  const peer = await sidebar(spaces, new Map(), app.shared);
  peer.view.git = app.view.git;
  assert.equal(visible(peer).length, 6);
  assert.deepEqual(visible(app), ["p"]);
  root.active = false;
  leaf.active = true;
  assert.deepEqual(visible(app), ["p", "tax", "calc", "round", "ui"]);
  assert.equal(app.view.childrenFolded.size, 1);
  leaf.active = false;
  root.active = true;
  fold("p");
  spaces.splice(spaces.indexOf(middle), 1);
  assert.deepEqual(visible(app), ["p", "calc", "round"]);
  assert.ok(search().includes(root.name), "A closed intermediate space keeps its saved links");
  assert.equal(rows().find(r => r.id === "round").depth, 1);
});

test("switching parent branches separates children with the same short name, even after a terminal cd", async () => {
  const parent = { id: "p", name: "Store · payouts", folder: "/repo/feature", tabs: [{ id: "tab" }] };
  const branches = ["cart", "payouts"];
  const spaces = [parent, ...branches.map(id => ({ id, folder: `/repo/${id}--tax` }))];
  const app = await sidebar(spaces);
  app.state.panes = [{ tab: "tab", cwd: "/tmp" }];
  app.shared.set("pbogut.projects.spaces", { p: true, cart: true, payouts: true });
  app.shared.set("pbogut.projects.forks", Object.fromEntries(branches.map(branch => [branch, {
    space: branch, identity: branch, folder: `/repo/${branch}--tax`, name: "tax", branch: `${branch}--tax`, commonDir: "/repo/.bare",
    parentProject: parent.folder, parentSpace: "p", parentIdentity: "same", parentBranch: branch,
  }])));
  const key = JSON.stringify([null, parent.folder]);
  assert.ok(app.view.due(Date.now(), spaces, app.state.panes).has(key));
  for (const w of spaces) app.view.git[JSON.stringify([null, w.folder])] = {
    repo: '[null,"/repo/.bare"]', identity: w.id, branch: `${w.id}--tax`, linked: true,
  };
  app.view.git[key] = { repo: '[null,"/repo/.bare"]', identity: "same", branch: "payouts", linked: true };
  app.view.render(app.cx);
  const rows = app.shared.get("pbogut.spaces.rows");
  assert.deepEqual(Array.from(rows, r => [r.id, r.tree]), [["p", null], ["payouts", "└─"], ["cart", null]]);
  assert.doesNotMatch(rows[2].worktreeSearchText, /payouts/);
  assert.match(rows[1].worktreeSearchText, /payouts/);
  app.view.toggleChildren(app.view.ordered()[0].childrenKey, app.cx);
  app.view.git[key].branch = "cart";
  assert.ok(find(app.view.render(app.cx), "space-cart"), "Each branch folds separately");
  assert.equal(app.view.ordered()[1].w.id, "cart");
  app.view.git[key].identity = "replacement";
  assert.ok(app.view.ordered().every(row => !row.childOf && !row.childrenKey),
    "A new checkout at the same path and branch does not inherit children");
});

test("a snoozed or closed parent leaves the child accessible, even alongside a regular main checkout", async () => {
  const spaces = [{ id: "main", folder: "/repo" }, { id: "parent", folder: "/feature" },
    { id: "child", folder: "/feature--tax" }, { id: "desk/child", machine: "desk", folder: "/feature--tax" }];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", Object.fromEntries(spaces.map(w => [w.id, true])));
  app.shared.set("pbogut.projects.forks", { uuid: { space: "child", name: "tax", folder: "/feature--tax", identity: "child",
    parentSpace: "parent", parentProject: "/feature", parentIdentity: "parent", parentBranch: "feature", commonDir: "/repo/.git" } });
  for (const w of spaces.slice(0, 3)) {
    app.view.git[JSON.stringify([null, w.folder])] = { repo: '[null,"/repo/.git"]', identity: w.id, linked: w.id !== "main", branch: "feature" };
  }
  const list = () => app.view.ordered();
  const child = () => list().find(r => r.w.id === "child");
  assert.ok(child().childOf);
  assert.equal(list().find(r => r.w.id === "parent").tree, null);
  assert.equal(list().find(r => r.w.id === "desk/child").worktree, undefined);
  app.shared.set("pbogut.spaces.suspended", { child: { tab: "sleep" } });
  app.shared.set("pbogut.spaces.snoozes", { '[null,"/feature"]': null });
  assert.equal(child().tree, null);
  assert.equal(child().asleep, true);
  assert.ok(find(app.view.render(app.cx), "space-child"));
  assert.ok(!find(app.view.render(app.cx), "space-parent"));
  app.shared.set("pbogut.spaces.snoozes", { '[null,"/feature--tax"]': null });
  assert.equal(child().folder, "snoozed");
  assert.ok(!find(app.view.render(app.cx), "space-child"));
  spaces.splice(spaces.findIndex(w => w.id === "parent"), 1);
  app.shared.set("pbogut.spaces.snoozes", {});
  assert.equal(child().tree, null);
  assert.ok(find(app.view.render(app.cx), "space-child"));
});

test("invalid edited config keeps the last rules, then a corrected config changes grouping", async () => {
  const space = { id: "work", folder: "/code/gitlab.com/example-work/pms" };
  const app = await sidebar([space]);
  assert.equal(app.view.folderFor(space), "work");
  app.state.config = '{"folders":';
  await app.reload();
  assert.match(app.view.folderError, /folders.json/);
  assert.equal(app.view.folderFor(space), "work");
  app.state.config = JSON.stringify({ ...config, rules: [] });
  await app.reload();
  assert.equal(app.view.folderError, null);
  assert.equal(app.view.folderFor(space), "other");
});

test("project assignments follow a repository across marked worktrees and reopened projects, separately per machine", async () => {
  const root = "/code/gitlab.com/example-work/app";
  const spaces = [
    { id: "main", folder: `${root}/main` },
    { id: "linked", folder: "/elsewhere/task" },
    { id: "remote", folder: `${root}/main`, machine: "server" },
  ];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { main: true, linked: true, remote: true });
  for (const s of spaces) app.view.projects.set(JSON.stringify([s.machine ?? null, s.folder]), {
    root, directory: `${root}/.bare`, nameLoaded: true,
  });
  app.view.assignFolder(spaces[1], "other", app.cx);
  await app.flush();
  assert.deepEqual(spaces.map(s => app.view.folderFor(s)), ["other", "other", "work"]);
  assert.equal(app.shared.get(ASSIGNMENTS)[assignmentKey(null, `${root}/.bare/`)], "other");
  spaces.splice(0, 2, { id: "new-space", folder: "/another/worktree" });
  app.shared.set("pbogut.projects.spaces", { "new-space": true, remote: true });
  const reopened = await sidebar(spaces, app.storage, app.shared);
  reopened.view.projects.set(JSON.stringify([null, spaces[0].folder]), { root, directory: `${root}/.bare`, nameLoaded: true });
  assert.equal(reopened.view.folderFor(spaces[0]), "other");
  reopened.view.assignFolder(spaces[0], "personal", reopened.cx);
  await reopened.flush();
  assert.equal(reopened.view.folderFor(spaces[0]), "personal");
  reopened.view.folderConfig = { ...config, folders: ["work"] };
  assert.equal(reopened.view.folderFor(spaces[0]), "work", "A removed folder's assignment falls back to current rules");
});

test("an early drop resolves the common directory; a failed remote lookup never writes an assignment", async () => {
  const space = { id: "linked", folder: "/temporary/worktree", machine: "server" };
  const app = await sidebar([space]);
  app.shared.set("pbogut.projects.spaces", { linked: true });
  const calls = [];
  app.state.exec = async (_command, args, options) => {
    calls.push({ args, options });
    return { code: 0, stdout: "/repos/project/.git\n" };
  };
  app.view.assignFolder(space, "personal", app.cx);
  await app.flush();
  assert.equal(app.shared.get(ASSIGNMENTS)[assignmentKey("server", "/repos/project/.git")], "personal");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0].options)), { cwd: space.folder, on: "server" });
  assert.ok(calls[0].args.includes("--git-common-dir"));
  app.state.exec = async () => { throw new Error("offline"); };
  const before = JSON.stringify(app.shared.get(ASSIGNMENTS));
  app.view.assignFolder(space, "other", app.cx);
  await app.flush();
  assert.equal(JSON.stringify(app.shared.get(ASSIGNMENTS)), before);
  assert.match(app.state.notices.at(-1).body, /offline/);
});

test("drag markers use sidebar positions while drops use native indexes with retained spaces", async () => {
  const app = await sidebar([
    { id: "away/1", name: "Hidden", machine: "away", folder: "/notes" },
    { id: "away/2", name: "Hidden", machine: "away", folder: "/notes" },
    { id: "pc/a", name: "First", machine: "pc", folder: "/notes" },
    { id: "pc/b", name: "Second", machine: "pc", folder: "/notes" },
  ]);
  app.state.remote[0].layout = "unavailable";
  const row = id => find(app.view.render(app.cx), `space-pc/${id}`);
  row("a").attrs["on_mouse_down:left"]();
  row("b").attrs.on_mouse_move[0](null, app.cx);
  const destination = row("b");
  const line = destination.nodes.find(n => n?.attrs?.h?.[0] === 2);
  assert.equal(line.attrs.bottom?.[0], 0);
  assert.equal(line.attrs.top, undefined);
  destination.attrs["on_mouse_up:left"](null, app.cx);
  assert.deepEqual(Array.from(app.moves, m => [m.id, m.index]), [["pc/a", 4]]);
});

test("dragging project headers reorders entire groups including folded worktrees", async () => {
  const spaces = ["a1", "a2", "b1", "b2", "solo"].map(id => ({ id, name: id, folder: `/${id}` }));
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", Object.fromEntries(spaces.map(w => [w.id, true])));
  for (const w of spaces) app.view.git[JSON.stringify([null, w.folder])] = {
    repo: `${w.id[0]}/.bare`, branch: w.id, linked: true,
  };
  const rows = () => app.view.grouped({}, false);
  const headers = () => rows().filter(el => el.attrs.id[0].startsWith("project-"));
  const ids = () => spaces.map(s => s.id);
  const drop = (from, to) => {
    from.attrs["on_mouse_down:left"](null, app.cx);
    to.attrs.on_mouse_move[0](null, app.cx);
    to.attrs["on_mouse_up:left"](null, app.cx);
    rows();
    assert.equal(app.view.pressed, null);
  };
  const [a, b] = headers();
  drop(a, a);
  assert.deepEqual(Array.from(app.view.hintTargets), ["b1", "b2", "solo"]);
  drop(a, b);
  assert.deepEqual(ids(), ["b1", "b2", "a1", "a2", "solo"]);
  drop(headers()[1], rows().at(-1));
  assert.deepEqual(ids(), ["b1", "b2", "solo", "a1", "a2"]);
  drop(headers()[1], headers()[0]);
  assert.deepEqual(ids(), ["a1", "a2", "b1", "b2", "solo"]);
  assert.deepEqual(Array.from(app.view.hintTargets), ["b1", "b2", "solo"]);
  const native = id => rows().find(el => el.attrs.id[0] === `space-${id}`);
  drop(native("b2"), native("b1"));
  assert.deepEqual(ids(), ["a1", "a2", "b2", "b1", "solo"]);
  assert.ok(app.state.commands.every(c => c.command !== "space.select"));
});

test("remote header drops use the displayed group boundary even when native rows are interleaved", async () => {
  const spaces = ["a1", "a2", "b1", "solo", "b2"].map(id => ({
    id: `desk/${id}`, machine: "desk", name: id, folder: `/${id}`,
  }));
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", Object.fromEntries(spaces.map(w => [w.id, true])));
  for (const w of spaces) app.view.git[JSON.stringify(["desk", w.folder])] = {
    repo: `desk/${w.name[0]}/.bare`, branch: w.name, linked: true,
  };
  const rows = (rail = false) => app.view.grouped({}, rail);
  const [a, b] = rows().filter(el => el.attrs.id?.[0].startsWith("project-"));
  assert.deepEqual(app.moves, [], "Viewing a remote machine never auto-sorts it");
  a.attrs["on_mouse_down:left"]();
  b.attrs.on_mouse_move[0](null, app.cx);
  const last = rows().find(el => el.attrs.id?.[0] === "space-desk/b2");
  assert.ok(last.nodes.some(n => n?.attrs?.bottom?.[0] === 0), "The drop marker follows the last branch");
  b.attrs["on_mouse_up:left"](null, app.cx);
  rows();
  assert.deepEqual(Array.from(app.view.hintTargets), ["desk/b1", "desk/b2", "desk/a1", "desk/a2", "desk/solo"]);
  const rail = { nodes: rows(true) };
  find(rail, a.attrs.id[0]).attrs["on_mouse_down:left"]();
  const destination = find(rail, "space-desk/solo");
  destination.attrs.on_mouse_move[0](null, app.cx);
  destination.attrs["on_mouse_up:left"](null, app.cx);
  rows();
  assert.deepEqual(Array.from(app.view.hintTargets), ["desk/b1", "desk/b2", "desk/solo", "desk/a1", "desk/a2"]);
});

test("project folder-header drops move marked worktrees but reject drops across machines", async () => {
  const root = "/repos/gitlab.com/example-work/app";
  const spaces = [
    { id: "main", name: "app", folder: `${root}/main`, active: true },
    { id: "linked", name: "feature", folder: "/elsewhere/task" },
    { id: "remote", name: "remote", folder: `${root}/main`, machine: "server" },
  ];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { main: true, linked: true, remote: true });
  app.view.showEmptyFolders = true;
  app.view.machines = [{ name: "server", state: "connected" }];
  for (const s of spaces) app.view.projects.set(JSON.stringify([s.machine ?? null, s.folder]), {
    root, directory: `${root}/.bare`, nameLoaded: true,
  });
  let tree = app.view.render(app.cx);
  find(tree, "space-linked").attrs["on_mouse_down:left"]();
  const remote = find(tree, 'folder-["server","other"]');
  remote.attrs.on_mouse_move[0](null, app.cx);
  assert.equal(app.view.overFolder, null);
  remote.attrs["on_mouse_up:left"](null, app.cx);
  await app.flush();
  assert.equal(app.shared.has(ASSIGNMENTS), false);
  find(tree, "space-linked").attrs["on_mouse_down:left"]();
  const other = find(tree, 'folder-[null,"other"]');
  other.attrs.on_mouse_move[0](null, app.cx);
  assert.equal(app.view.overFolder, '[null,"other"]');
  tree = app.view.render(app.cx);
  assert.ok(find(tree, 'folder-[null,"other"]').attrs.border, "A valid drop target is highlighted");
  find(tree, 'folder-[null,"other"]').attrs["on_mouse_up:left"](null, app.cx);
  await app.flush();
  assert.deepEqual(spaces.map(s => app.view.folderFor(s)), ["other", "other", "work"]);
  assert.equal(app.view.pressed, null);
  assert.equal(app.view.overFolder, null);
  assert.equal(app.view.foldersFolded.has('[null,"other"]'), false);
});

test("Use matching rules resets all local worktrees while retaining remote assignments and native menu actions", async () => {
  const root = "/repos/gitlab.com/example-work/app";
  const spaces = [
    { id: "main", folder: `${root}/main` }, { id: "linked", folder: "/elsewhere/worktree" },
    { id: "remote", folder: `${root}/main`, machine: "server" },
  ];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { main: true, linked: true, remote: true });
  for (const s of spaces) app.view.projects.set(JSON.stringify([s.machine ?? null, s.folder]), {
    root, directory: `${root}/.bare`, nameLoaded: true,
  });
  const local = assignmentKey(null, `${root}/.bare`), remote = assignmentKey("server", `${root}/.bare`);
  app.shared.set(ASSIGNMENTS, { [local]: "other", [remote]: "personal" });
  app.state.exec = async (_command, args) => ({ code: 0, stdout: `${args.includes("--git-common-dir") ? root + "/.bare" : root + "/main"}\n` });
  app.view.menu(spaces[1]);
  assert.equal(app.state.overlays.at(-1).mod, "pbogut-spaces");
  const popup = app.popup();
  await app.flush();
  assert.deepEqual(Array.from(popup.popup.items(), item => item[0]), [
    "Use matching rules", "Rename", "New child worktree", "Remove worktree and branch", "git", "Snooze", "Suspend", "Keep awake", "Close",
  ]);
  popup.render(app.cx).attrs.on_key_down[0]({ key: "enter" }, app.cx);
  assert.deepEqual(spaces.map(s => app.view.folderFor(s)), ["work", "work", "personal"]);
  assert.equal(Object.keys(app.shared.get(ASSIGNMENTS)).length, 1);
  popup.popup.choose(0);
  assert.equal(app.state.commands.at(-1).command, "space.rename");
  assert.equal(app.state.commands.at(-1).args.id, "linked");
  popup.popup.choose(1);
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.new-child-worktree@linked");
  const child = { space: "linked", parentBranch: "feature/cart" };
  app.shared.set("pbogut.projects.forks", { child });
  assert.ok(popup.popup.items().some(row => row[0] === "New child worktree"));
  assert.ok(popup.popup.items().some(row => row[0] === "Archive child worktree"));
  assert.equal(popup.popup.items()[1][0], "Go to parent");
  popup.popup.choose(1);
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.go-to-parent@linked");
  assert.deepEqual(Array.from(popup.popup.items().slice(2, 5), row => row[0]),
    ["Compare with parent", "Update from parent", "Roll up to parent · feature/cart"]);
  popup.popup.choose(4);
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.child-roll-up@linked");
  const all = () => popup.popup.items().findIndex(item => item[0] === "Roll up all children");
  assert.equal(all(), -1);
  const nested = { space: "leaf", parentSpace: "linked" };
  app.shared.set("pbogut.projects.forks", { child, nested });
  popup.popup.choose(all());
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.child-roll-up-all@linked");
  nested.archived = {};
  assert.equal(all(), -1);
  delete nested.archived;
  child.operation = { state: "waiting-for-parent" };
  assert.equal(all(), -1);
  assert.deepEqual(Array.from(popup.popup.items().slice(3, 5), row => row[0]),
    ["Resume child worktree operation", "Abort child worktree operation"]);
  child.operation = { state: "parent-conflicts", parentStash: { oid: "stash" } };
  assert.equal(popup.popup.items()[3][0], "Resume restoring parent changes");
  assert.ok(popup.popup.items().every(row => row[0] !== "Abort child worktree operation"));
  delete child.operation;
  child.archived = { childTip: "tip", parentTip: "tip" };
  assert.ok(popup.popup.items().some(row => row[0] === "Reopen child worktree"));
  assert.ok(popup.popup.items().every(row => !["New child worktree", "Update from parent"].includes(row[0])));
  popup.popup.choose(popup.popup.items().findIndex(item => item[0] === "Remove worktree and branch"));
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.remove-worktree@linked");
  popup.popup.choose(popup.popup.items().findIndex(item => item[0] === "git"));
  assert.deepEqual(Array.from(popup.popup.items(), item => item[0]), ["Back", "New worktree", "Open worktree"]);
  popup.popup.choose(2);
  assert.equal(app.state.overlays.at(-1).mod, "worktree");
  assert.equal(app.state.overlays.at(-1).props.action, "open");
});

test("git submenu supports clicks and arrows and targets the original space", async () => {
  const space = { id: "desk/topic", folder: "/repo/topic", machine: "desk" };
  const app = await sidebar([space]);
  app.state.exec = async (_cmd, args) => ({ code: 0, stdout: args.includes("--git-common-dir") ? "/repo/.git" : space.folder });
  app.view.menu(space);
  const view = app.popup();
  await app.flush();
  const menu = view.popup;
  const index = label => menu.items().findIndex(item => item[0] === label);
  const click = label => find(view.render(app.cx), `space-menu-${index(label)}`).attrs.on_click[0]({}, app.cx);
  const key = key => view.render(app.cx).attrs.on_key_down[0]({ key }, app.cx);
  assert.equal(index("Remove worktree"), -1);
  click("git");
  assert.deepEqual(Array.from(menu.items(), row => row[0]), ["Back", "New worktree", "Open worktree", "Remove worktree"]);
  click("Back");
  assert.equal(menu.at, index("git"));
  key("right");
  assert.equal(menu.at, index("New worktree"));
  key("left");
  assert.equal(menu.at, index("git"));
  assert.equal(app.state.overlays.length, 1);
  key("enter");
  key("down");
  key("down");
  key("enter");
  const last = app.state.overlays.at(-1);
  assert.equal(last.mod, "worktree");
  assert.equal(last.props.space, space.id);
  assert.equal(last.props.action, "remove");
});

test("force removal requires a click or a fresh F keystroke, and Escape cancels", async () => {
  const app = await sidebar([]);
  const command = "pbogut-tabs.remove-worktree@desk/child@token";
  const forceRemoval = { folder: "/repo", branch: "topic", warnings: ["Unmerged"], command };
  app.state.overlays.push({ props: { forceRemoval } });
  const open = () => app.popup().render(app.cx);
  const key = (el, key, held = false) => el.attrs.on_key_down[0]({ key, keystroke: key, is_held: held }, app.cx);
  const cancelled = open();
  key(cancelled, "enter");
  key(cancelled, "f", true);
  key(cancelled, "escape");
  key(cancelled, "f");
  find(open(), "cancel").attrs.on_click[0]();
  assert.deepEqual(app.state.commands, []);
  find(open(), "force-remove").attrs.on_click[0]();
  key(open(), "f");
  assert.deepEqual(app.state.commands.map(call => call.command), [command, command]);
});

test("New child worktree stays available when the terminal leaves the remote project folder", async () => {
  const project = { id: "desk/main", machine: "desk", folder: "/repo/main", tabs: [{ id: "desk/tab" }] };
  const app = await sidebar([project]);
  app.shared.set("pbogut.projects.spaces", { [project.id]: true });
  app.state.panes = [{ tab: "desk/tab", cwd: "/tmp" }];
  app.state.exec = async (_cmd, _args, { cwd, on }) =>
    ({ code: cwd === project.folder && on === "desk" ? 0 : 1, stdout: "" });
  app.view.menu(project);
  const menu = app.popup().popup;
  await app.flush();
  assert.ok(menu.items().some(row => row[1] === "pbogut-tabs.new-child-worktree@desk/main"));
  assert.ok(menu.items().some(row => row[1] === "pbogut-tabs.remove-worktree@desk/main"));
  assert.ok(menu.items().every(row => row[1] !== "worktree" && row[1] !== "git"));
});

test("an in-flight drop is discarded if its space closes before repository resolution", async () => {
  const spaces = [{ id: "closing", folder: "/temporary/worktree" }];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { closing: true });
  let release;
  app.state.exec = () => new Promise(resolve => { release = resolve; });
  app.view.assignFolder(spaces[0], "personal", app.cx);
  spaces.length = 0;
  release({ code: 0, stdout: "/repo/.git\n" });
  await app.flush();
  assert.equal(app.shared.has(ASSIGNMENTS), false);
});

test("snoozing a worktree preserves its home folder, sibling, filter preferences and focus", async () => {
  const main = { id: "main", name: "Main", folder: "/repo/main", active: true };
  const task = { id: "task", name: "Task", folder: "/repo/task", tabs: [{ id: "shell", named: true, name: "shell" }] };
  const spaces = [main, task];
  const shared = new Map([
    ["pbogut.projects.spaces", { main: true, task: true }],
    ["pbogut.folders.hidden", ["other"]],
    [ASSIGNMENTS, { [assignmentKey(null, "/repo/.git")]: "personal" }],
  ]);
  const app = await sidebar(spaces, new Map(), shared);
  for (const s of spaces) {
    const key = JSON.stringify([null, s.folder]);
    app.view.projects.set(key, { root: "/repo", directory: "/repo/.git", nameLoaded: true });
    app.view.git[key] = { repo: "/repo/.git", linked: s === task };
  }
  const choose = (space, label) => {
    app.view.menu(space);
    const menu = app.popup().popup;
    const index = menu.items().findIndex(item => item[0] === label);
    assert.notEqual(index, -1);
    menu.choose(index);
  };
  assert.deepEqual(Array.from(shared.get("pbogut.folders.hidden")), ["other", "snoozed"]);
  choose(task, "Snooze");
  const press = (view, key) => view.render(app.cx).attrs.on_key_down[0]({ key }, app.cx);
  press(app.popup(), "escape");
  assert.equal(app.view.folderFor(task), "personal");
  choose(task, "Snooze");
  press(app.popup(), "enter");
  assert.equal(app.view.folderFor(task), "personal", "Choosing a duration waits for confirmation");
  press(app.popup(), "k");
  let tree = app.view.render(app.cx);
  assert.ok(find(tree, "space-main"));
  assert.equal(find(tree, "space-task"), undefined);
  const metadata = shared.get("pbogut.spaces.rows").find(row => row.id === "task");
  assert.equal(metadata.folder, "snoozed", "The existing Agents filter uses the effective folder");
  assert.equal(metadata.tree, null, "A worktree in a separate folder has no parent there");
  assert.deepEqual(Array.from(shared.get("pbogut.spaces.hintTargets")), ["main"]);

  app.state.overlays.push({ props: { folderFilter: ["snoozed"], folderHints: { snoozed: "f" } } });
  find(app.popup().render(app.cx), "filter-snoozed").attrs.on_click[0]();
  const snoozedRow = find(app.view.render(app.cx), "space-task");
  assert.equal(snoozedRow.attrs.tooltip[0], "Snoozed until you unsnooze it");
  assert.equal(metadata.snoozeTip, snoozedRow.attrs.tooltip[0], "The picker gets the same row tooltip");
  const reopened = await sidebar(spaces, app.storage, shared);
  assert.equal(reopened.view.folderFor(task), "snoozed");
  assert.deepEqual(Array.from(shared.get("pbogut.folders.hidden")), ["other"]);
  choose(task, "Unsnooze now");
  assert.equal(app.view.folderFor(task), "personal");
  app.view.showEmptyFolders = true;
  tree = app.view.render(app.cx);
  assert.equal(shared.get("pbogut.spaces.rows").find(row => row.id === task.id).returned, true);
  find(tree, "space-task").attrs["on_mouse_down:left"]();
  find(tree, 'folder-[null,"snoozed"]').attrs["on_mouse_up:left"](null, app.cx);
  assert.equal(app.view.folderFor(task), "personal", "Dropping waits for a snooze choice");
  press(app.popup(), "enter");
  press(app.popup(), "k");
  assert.equal(app.view.folderFor(main), "personal");
  assert.equal(app.view.folderFor(task), "snoozed");
  tree = app.view.render(app.cx);
  find(tree, "space-task").attrs["on_mouse_down:left"]();
  find(tree, 'folder-[null,"personal"]').attrs["on_mouse_up:left"](null, app.cx);
  assert.equal(app.view.folderFor(task), "personal");
  assert.equal(app.state.commands.some(c => c.command === "space.select"), false);
  assert.deepEqual(shared.get(ASSIGNMENTS), { [assignmentKey(null, "/repo/.git")]: "personal" });
  await app.flush();
});

test("an ordinary folder assignment follows a newly imported project marker after Git resolves", async () => {
  const space = { id: "desk/id", machine: "desk", folder: "/project/main" };
  const app = await sidebar([space]);
  const old = spaceAssignmentKey("desk", space.id);
  app.shared.set(ASSIGNMENTS, { [old]: "personal" });
  app.shared.set("pbogut.projects.spaces", { [space.id]: true });
  app.view.ordered();
  assert.equal(app.shared.get(ASSIGNMENTS)[old], "personal");
  app.view.projects.set(JSON.stringify(["desk", space.folder]), { directory: "/project/.bare" });
  app.view.ordered();
  assert.equal(app.shared.get(ASSIGNMENTS)[old], undefined);
  assert.equal(app.shared.get(ASSIGNMENTS)[assignmentKey("desk", "/project/.bare")], "personal");
});

test("Keep awake follows one project worktree across restarts without changing focus or snooze", async () => {
  const task = { id: "task", folder: "/repo/task/" };
  const main = { id: "main", folder: "/repo/main", active: true };
  const remote = { id: "server/task", machine: "server", folder: "/repo/task" };
  const plain = { id: "plain", folder: "/repo/task" };
  const spaces = [main, task, remote, plain];
  const marked = { main: true, task: true, "server/task": true };
  const key = assignmentKey(null, task.folder);
  const shared = new Map([
    ["pbogut.projects.spaces", marked],
    ["pbogut.spaces.snoozes", { [key]: null }],
  ]);
  let app = await sidebar(spaces, new Map(), shared);
  function toggle(space) {
    app.view.menu(space);
    const menu = app.popup().popup;
    const index = menu.items().findIndex(item => item[0] === "Keep awake");
    return find(menu.render(app.cx), `space-menu-${index}`);
  }
  assert.equal(toggle(plain), undefined);
  assert.equal(toggle(task).attrs.checked[0], false);
  toggle(task).attrs.on_click[0]();
  assert.equal(toggle(task).attrs.checked[0], true);
  assert.equal(toggle(main).attrs.checked[0], false);
  assert.equal(toggle(remote).attrs.checked[0], false);
  assert.deepEqual(shared.get("pbogut.spaces.snoozes"), { [key]: null });
  assert.deepEqual(app.state.commands, []);

  task.id = "reopened";
  task.folder = "/repo/task";
  marked.reopened = true;
  app = await sidebar(spaces, app.storage, shared);
  assert.equal(toggle(task).attrs.checked[0], true);
  toggle(task).attrs.on_click[0]();
  assert.equal(toggle(task).attrs.checked[0], false);
  assert.deepEqual(app.state.commands, []);
});

test("the project menu suspends and wakes the clicked worktree without moving or focusing it", async () => {
  const task = { id: "task", name: "Task", folder: "/repo/task", tabs: [{ id: "shell", name: "shell", named: true }] };
  const other = { id: "other", name: "Other", active: true };
  const app = await sidebar([other, task]);
  app.shared.set("pbogut.projects.spaces", { task: true });
  const menu = (space) => {
    app.view.menu(space);
    return app.popup().popup;
  };
  const choose = (space, action) => {
    const popup = menu(space);
    const at = popup.items().findIndex(item => item[0] === action);
    assert.notEqual(at, -1);
    popup.choose(at);
  };
  assert.ok(menu(other).items().every(item => item[1] !== "suspend"));
  choose(task, "Suspend");
  assert.equal("until" in app.state.overlays.at(-1).props.confirmSnooze, false);
  const confirm = app.popup();
  const panel = confirm.render(app.cx);
  assert.ok(find(panel, "snooze-c").nodes.includes("Suspend"));
  assert.equal(find(panel, "snooze-k"), undefined);
  confirm.popup.choose("c");
  const request = JSON.parse(decodeURIComponent(app.state.commands.at(-1).command.split("@")[1]));
  assert.equal(request.id, task.id);
  assert.equal(request.key, assignmentKey(null, task.folder));
  assert.equal("until" in request, false);
  app.shared.set("pbogut.spaces.suspended", { task: request });
  const row = app.view.ordered().find(r => r.w.id === task.id);
  assert.equal(row.folder, "other");
  const hasMoon = el => el?.attrs?.accessibility_label?.[0] === "Suspended" || el?.nodes?.some(hasMoon);
  assert.ok(hasMoon(app.view.row(row, {})));
  assert.ok(hasMoon(app.view.compact(row, {})));
  choose(task, "Wake up");
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.restore@task");
  assert.equal(app.shared.has("pbogut.spaces.snoozes"), false);
  const deadline = app.state.now + 3600000;
  const schedule = () => app.shared.get("pbogut.spaces.snoozes")[request.key];
  app.shared.set("pbogut.spaces.snoozes", { [request.key]: deadline });
  app.state.commands.length = 0;
  choose(task, "Wake up");
  assert.equal(schedule(), deadline);
  assert.equal(app.view.folderFor(task), "snoozed");
  assert.deepEqual(app.state.commands.map(c => c.command), ["pbogut-tabs.restore@task"]);
  app.state.commands.length = 0;
  choose(task, "Unsnooze now");
  assert.equal(schedule(), "returned");
  assert.equal(app.view.folderFor(task), "other");
  assert.deepEqual(app.state.commands, [], "Unsnooze leaves the worktree suspended");
  app.shared.set("pbogut.spaces.snoozes", { [request.key]: null });
  app.view.assignFolder(task, "other", app.cx);
  assert.equal(schedule(), "returned");
  assert.deepEqual(app.state.commands, [], "Dragging out of snoozed leaves the worktree suspended");
  assert.equal(app.shared.get("pbogut.spaces.suspended").task, request);
  app.shared.set("pbogut.spaces.snoozes", { [request.key]: deadline });
  const popup = menu(task);
  const index = popup.items().findIndex(item => item[0] === "Wake up");
  const button = find(popup.render(app.cx), `space-menu-${index}`);
  app.state.now = deadline;
  app.view.ordered();
  button.attrs.on_click[0]();
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.restore@task", "Expiry cannot turn Wake up into Close");
  assert.ok(app.state.commands.every(c => c.command !== "space.select"));
});

test("snooze confirmation binds the original tabs and rescheduling preserves a suspended layout", async () => {
  const task = { id: "task", name: "Task", tabs: [{ id: "original", named: true, name: "oc-4", active: true }] };
  const app = await sidebar([task]);
  const key = spaceAssignmentKey(null, task.id);
  const press = hint => app.popup().render(app.cx).attrs.on_key_down[0]({ key: hint, keystroke: hint }, app.cx);
  const choose = () => {
    app.view.assignFolder(task, "snoozed", app.cx);
    press("f");
  };
  choose();
  press("escape");
  assert.equal(app.shared.has("pbogut.spaces.snoozes"), false);
  assert.deepEqual(app.state.commands, []);
  choose();
  const panel = app.popup().render(app.cx);
  assert.ok(find(panel, "snooze-c").nodes.includes("Suspend and snooze"));
  assert.ok(find(panel, "snooze-k").nodes.includes("Just snooze (keep tabs running)"));
  const focused = find(panel, "snooze-tabs").nodes[0];
  assert.equal(focused.attrs.tooltip[0], "Focused on wake");
  assert.equal(focused.nodes[0].nodes[0], "oc-4");
  task.tabs.push({ id: "added" });
  press("c");
  const [command] = app.state.commands;
  assert.match(command.command, /^pbogut-tabs\.suspend@/);
  const request = JSON.parse(decodeURIComponent(command.command.split("@")[1]));
  assert.deepEqual(request.tabs.map(tab => [tab.id, tab.role]), [["original", "oc-4"]]);
  assert.equal(app.shared.has("pbogut.spaces.snoozes"), false, "Only the controller can finish suspension");
  app.shared.set("pbogut.spaces.suspended", { task: request });
  choose();
  assert.equal(app.shared.get("pbogut.spaces.snoozes")[key], null);
  assert.equal(app.state.commands.length, 1);
  app.state.overlays.push({ props: { suspendedSpace: task.id } });
  find(app.popup().render(app.cx), "snooze-wake").attrs.on_click[0]();
  assert.equal(app.state.commands.at(-1).command, "pbogut-tabs.restore@task");
  assert.equal(app.shared.get("pbogut.spaces.snoozes")[key], null);
});

test("the visible Suspended tab wakes its own core when a second machine has the same bare ID", async () => {
  const local = { id: "s1", name: "Local", tabs: [{ id: "placeholder", active: true }] };
  const remote = { id: "desk/s1", machine: "desk", name: "Remote", active: true,
    tabs: [{ id: "desk/placeholder", active: true }] };
  const app = await sidebar([local, remote]);
  app.shared.set("pbogut.spaces.suspended", {
    s1: { tab: "placeholder", tabs: [] },
    "desk/s1": { tab: "desk/placeholder", tabs: [] },
  });
  app.state.overlays.push({ props: { suspendedSpace: "s1" } });
  const button = find(app.popup().render(app.cx), "snooze-wake");
  assert.equal(button.nodes[0], "Wake up");
  assert.equal(button.nodes[1].nodes[0], "w");
  assert.ok(button.nodes[1].attrs.border_1);
  const press = (keystroke, is_held = false) => button.attrs.on_key_down[0]({ keystroke, is_held }, app.cx);
  app.state.panes = [{ tab: "desk/placeholder", focused: true, terminal: "shell" }];
  press("w");
  app.state.panes = [{ tab: "desk/placeholder", focused: true, mod: "pbogut-spaces" }];
  press("shift-w");
  press("ctrl-w");
  press("w", true);
  assert.deepEqual(app.state.commands, []);
  press("w");
  assert.deepEqual(app.state.commands.map(c => c.command), ["pbogut-tabs.restore@desk/s1"]);
  button.attrs.on_click[0]();
  assert.deepEqual(app.state.commands.map(c => c.command), ["pbogut-tabs.restore@desk/s1", "pbogut-tabs.restore@desk/s1"]);
});

test("timed and manual returns keep their bell until the actual space is focused", async () => {
  const main = { id: "main", name: "Main", active: true };
  const task = { id: "task", name: "Task", tabs: [{ id: "tab" }] };
  const app = await sidebar([main, task]);
  const key = spaceAssignmentKey(null, task.id);
  const start = new Date(2026, 11, 31, 23, 45).getTime();
  app.state.now = start;
  const choose = hint => {
    app.view.assignFolder(task, "snoozed", app.cx);
    const dialog = app.popup().popup;
    dialog.render().attrs.on_key_down[0]({ key: hint, keystroke: hint }, app.cx);
    if (hint !== "k") app.popup().popup.choose("k");
    return hint === "k" ? app.popup().popup : dialog;
  };
  const saved = () => app.shared.get("pbogut.spaces.snoozes")?.[key];
  choose("f");
  assert.equal(saved(), null);
  choose("d");
  assert.equal(saved(), new Date(2027, 0, 1, 9).getTime(), "Tomorrow uses local calendar time");
  const custom = choose("k");
  const click = id => find(custom.render(), id).attrs.on_click[0](null, app.cx);
  const press = key => custom.render().attrs.on_key_down[0]({ key }, app.cx);
  press("left");
  press("enter");
  assert.match(custom.error, /valid future/);
  assert.equal(saved(), new Date(2027, 0, 1, 9).getTime(), "A past time preserves the existing snooze");
  click("month-next"); // Dec 31 -> Jan 31
  click("month-next"); // Jan 31 -> Feb 28
  click("day-2027-02-28");
  click("hour-more");
  click("minute-less");
  click("snooze-save");
  app.popup().popup.choose("k");
  assert.equal(saved(), new Date(2027, 1, 28, 10, 59).getTime());
  choose("j");
  const deadline = start + 3600000;
  assert.equal(saved(), deadline);
  app.view.render(app.cx);
  assert.equal(app.view.nextWake, deadline);
  const snoozed = app.view.ordered().find(row => row.w.id === task.id);
  for (const row of [app.view.row(snoozed, {}), app.view.compact(snoozed, {})]) {
    assert.equal(row.attrs.tooltip[0], "Snoozed until 2027-01-01 00:45");
  }
  app.state.now = deadline - 1;
  assert.equal(find(app.view.render(app.cx), "space-task"), undefined);
  app.state.now = deadline;
  let redraw = false;
  app.view.checkNew({ ...app.cx, notify() { redraw = true; } });
  assert.equal(redraw, true);
  app.shared.set("pbogut.sidebar.hints", { mode: "spaces", selected: task.id, hints: {} });
  assert.equal(find(app.view.render(app.cx), "space-task").attrs.tooltip, undefined);
  assert.equal(app.shared.get("pbogut.spaces.rows").find(row => row.id === task.id).snoozeTip, undefined);
  assert.equal(saved(), "returned", "Highlighting a row is not a visit");
  assert.equal(app.state.commands.some(c => c.command === "space.select"), false);
  const reopened = await sidebar([main, task], app.storage, app.shared);
  reopened.view.render(reopened.cx);
  assert.equal(saved(), "returned");
  reopened.state.windowActive = false;
  main.active = false;
  task.active = true;
  reopened.view.render(reopened.cx);
  assert.equal(saved(), "returned", "Background selection is not a visit");
  reopened.state.windowActive = true;
  reopened.view.render(reopened.cx);
  assert.equal(saved(), undefined);
  assert.equal(app.shared.get("pbogut.spaces.rows").find(row => row.id === task.id).returned, undefined);
  await Promise.all([app.flush(), reopened.flush()]);
});

test("dragging ordinary spaces and marked projects in the same repository uses separate assignments", async () => {
  const root = "/repos/gitlab.com/example-work/app";
  const project = { id: "project", name: "app", folder: `${root}/main`, active: true };
  const linked = { id: "linked", name: "feature", folder: "/elsewhere/task" };
  const ordinary = { id: "ordinary", name: "scratch", folder: project.folder };
  const sibling = { id: "sibling", name: "another scratch", folder: linked.folder };
  const spaces = [project, linked, ordinary, sibling];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { project: true, linked: true });
  app.view.showEmptyFolders = true;
  for (const space of spaces) app.view.projects.set(JSON.stringify([null, space.folder]), {
    root, directory: `${root}/.bare`, nameLoaded: true,
  });
  const groups = () => [project, linked, ordinary, sibling].map(space => app.view.folderFor(space));
  assert.deepEqual(groups(), ["work", "work", "work", "work"]);
  let tree = app.view.render(app.cx);
  find(tree, "space-ordinary").attrs["on_mouse_down:left"]();
  find(tree, 'folder-[null,"personal"]').attrs["on_mouse_up:left"](null, app.cx);
  await app.flush();
  assert.deepEqual(groups(), ["work", "work", "personal", "work"]);
  assert.equal(app.shared.get(ASSIGNMENTS)[spaceAssignmentKey(null, ordinary.id)], "personal");
  assert.equal(app.shared.get(ASSIGNMENTS)[assignmentKey(null, `${root}/.bare`)], undefined);
  tree = app.view.render(app.cx);
  find(tree, "space-project").attrs["on_mouse_down:left"]();
  find(tree, 'folder-[null,"other"]').attrs["on_mouse_up:left"](null, app.cx);
  await app.flush();
  assert.deepEqual(groups(), ["other", "other", "personal", "work"]);
  assert.equal(app.shared.get(ASSIGNMENTS)[assignmentKey(null, `${root}/.bare`)], "other");
});

test("ordinary assignments survive reloads but never transfer to a recreated space or another machine", async () => {
  const folder = "/repos/gitlab.com/example-work/app";
  const ordinary = { id: "scratch", name: "scratch", folder, machine: "server" };
  const peer = { id: "peer", name: "peer", folder, machine: "server" };
  const local = { id: "scratch", name: "local", folder };
  const spaces = [ordinary, peer, local];
  const app = await sidebar(spaces);
  app.state.exec = async () => { throw new Error("offline"); };
  app.view.assignFolder(ordinary, "other", app.cx);
  await app.flush();
  assert.deepEqual(spaces.map(space => app.view.folderFor(space)), ["other", "work", "work"]);
  assert.deepEqual(app.state.notices, [], "An ordinary move needs no remote Git lookup");
  const reopened = await sidebar(spaces, app.storage, app.shared);
  assert.equal(reopened.view.folderFor(ordinary), "other");
  spaces.splice(0, 1, { ...ordinary, id: "new-scratch" });
  assert.equal(reopened.view.folderFor(spaces[0]), "work", "A new ordinary space follows the initial directory rules");
});

test("Use matching rules resets only the selected assignment scope", async () => {
  const root = "/repos/gitlab.com/example-work/app";
  const project = { id: "project", folder: `${root}/main` };
  const linked = { id: "linked", folder: `${root}/feature` };
  const ordinary = { id: "ordinary", folder: project.folder };
  const peer = { id: "peer", folder: project.folder };
  const spaces = [project, linked, ordinary, peer];
  const app = await sidebar(spaces);
  app.shared.set("pbogut.projects.spaces", { project: true, linked: true });
  for (const space of spaces) app.view.projects.set(JSON.stringify([null, space.folder]), {
    root, directory: `${root}/.bare`, nameLoaded: true,
  });
  app.view.assignFolder(project, "personal", app.cx);
  app.view.assignFolder(ordinary, "other", app.cx);
  app.view.assignFolder(peer, "personal", app.cx);
  await app.flush();
  app.view.menu(ordinary);
  const ordinaryMenu = app.popup();
  await app.flush();
  assert.equal(ordinaryMenu.popup.items()[0][0], "Use matching rules");
  ordinaryMenu.popup.choose(0);
  assert.deepEqual(spaces.map(space => app.view.folderFor(space)), ["personal", "personal", "work", "personal"]);
  app.view.menu(project);
  const projectMenu = app.popup();
  await app.flush();
  projectMenu.popup.choose(0);
  assert.deepEqual(spaces.map(space => app.view.folderFor(space)), ["work", "work", "work", "personal"]);
  assert.deepEqual(Object.keys(app.shared.get(ASSIGNMENTS)), [spaceAssignmentKey(null, peer.id)]);
});
