import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

function element() {
  const value = { attrs: {}, nodes: [] };
  const el = new Proxy(value, { get(target, key) {
    if (key in target) return target[key];
    if (key === "child") return child => { value.nodes.push(child); return el; };
    if (key === "children") return children => { value.nodes.push(...children); return el; };
    if (key === "when") return (condition, callback) => condition ? callback(el) : el;
    return (...args) => { value.attrs[key] = args; return el; };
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

function text(el) {
  return typeof el === "string" ? el : (el?.nodes ?? []).map(text).filter(Boolean).join(" ");
}

function tooltips(el) {
  return [...(el?.attrs?.tooltip ?? []), ...(el?.nodes ?? []).flatMap(tooltips)];
}

function agent(address, space, status, extra = {}) {
  return { address, space, status, space_name: space, pane: `pane-${address}`, tab: `tab-${address}`,
    seq: 0, program: { name: "OpenCode", key: "opencode", agent: true }, ...extra };
}

async function sidebar(list, sort) {
  const shared = new Map(sort ? [["agents.sort", sort]] : []);
  const storage = new Map();
  const state = {
    machines: ["server", "remote"].map(name => ({ name, layout: "ready" })),
    agents: list, terminals: [], panes: [], props: {}, width: 268, commands: [], overlays: [], order: [],
    spaces: [...new Set(list.map(a => a.space))].map(id => ({
      id, name: id, tabs: list.filter(a => a.space === id).map(a => ({ id: a.tab, name: "oc-1", named: true })),
    })),
  };
  const context = vm.createContext({ Date, localStorage: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } });
  const mock = values => new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
  const modules = {
    "gpui-kit": mock({ View: class {}, div: element, svg: element, image: element }),
    "gpui-base": mock({
      v_flex: element, h_flex: element, InputState: {}, Input: {},
      v_virtual_list: element, VirtualListScrollHandle: {}, ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
    }),
    herdr: mock({
      machines: () => state.machines,
      agents: () => state.agents, terminals: () => state.terminals, panes: () => state.panes,
      focused: () => ({}), spaces: () => state.spaces, theme: () => ({}), props: () => state.props,
      window: () => ({}), layout: () => ({ id: "sidebar", size: { px: state.width } }),
      shared: key => shared.get(key), setShared: (key, value) => shared.set(key, value),
      setAgentOrder: addresses => { state.order = Array.from(addresses); },
      checking: () => true, nextCommand() {}, settings: () => ({ zoom: 1 }),
      run: (command, args) => state.commands.push([command, args]),
      openOverlay: options => state.overlays.push(options), closeOverlay() {},
    }),
  };
  const source = new URL("../../../dot_config/herdr-app/mods/pbogut-agents/main.js", import.meta.url);
  modules["./availability.js"] = new vm.SourceTextModule(await readFile(new URL("availability.js", source), "utf8"), { context });
  const appearance = new vm.SourceTextModule(await readFile(new URL("appearance.js", source), "utf8"), { context });
  await appearance.link(name => modules[name]);
  const picker = new vm.SourceTextModule(await readFile(new URL("picker.js", source), "utf8"), { context });
  await picker.link(name => name === "./appearance.js" ? appearance : modules[name]);
  const main = new vm.SourceTextModule(await readFile(source, "utf8"), { context });
  await main.link(name => name === "./appearance.js" ? appearance : name === "./picker.js" ? picker : modules[name]);
  await main.evaluate();
  const cx = { timer: { every() {} }, notify() {}, stop_propagation() {} };
  const view = new main.namespace.default();
  view.init({}, cx);
  const render = () => view.render(cx);
  return { view, state, shared, cx, render,
    rows: () => Array.from(find(render(), "ag-list").nodes, row => row.attrs.id[0]) };
}

test("disconnected machines lose even pinned and urgent agents until the layout returns", async () => {
  const app = await sidebar([agent("local", "notes", "idle"), agent("server/t1", "server/api", "blocked", { pinned: true })]);
  app.state.terminals = [{ address: "server/t2", parent: "server/t1", state: "live", status: "working" }];
  app.render();
  assert.deepEqual(app.state.order, ["server/t1", "local"]);
  for (const layout of ["unavailable", "loading"]) {
    app.state.machines[0].layout = layout;
    app.render();
    assert.deepEqual(app.state.order, ["local"]);
    assert.deepEqual(Array.from(app.shared.get("pbogut.agents.rows"), r => r.address), ["local"]);
    assert.deepEqual(Array.from(app.shared.get("pbogut.agents.hintTargets")), ["local"]);
  }
  app.state.machines[0].layout = "ready";
  app.render();
  assert.deepEqual(app.state.order, ["server/t1", "local"]);
});

test("existing sort selection, pinned agents, and priority navigation survive the custom mod", async () => {
  const app = await sidebar([
    agent("idle", "work", "idle"), agent("working", "personal", "working"),
    agent("blocked", "work", "blocked"), agent("pin", "personal", "idle", { pinned: true }),
  ]);
  assert.deepEqual(app.rows(), ["pinned", "ag-pin", "sec-4", "ag-blocked", "sec-2", "ag-working", "sec-1", "ag-idle"]);
  assert.deepEqual(app.state.order, ["pin", "blocked", "working", "idle"]);
  assert.deepEqual(Array.from(app.shared.get("pbogut.agents.rows"), row => row.address), app.state.order);
  assert.equal(app.shared.has("agents.sort"), false);
  app.shared.set("agents.sort", "grouped");
  assert.deepEqual(app.rows(), ["pinned", "ag-pin", "sp-work", "ag-idle", "sp-personal", "ag-working", "sp-work", "ag-blocked"]);
  assert.equal(app.shared.get("agents.sort"), "grouped");
  assert.deepEqual(Array.from(app.shared.get("pbogut.agents.rows"), row => row.address), app.state.order);
  find(app.render(), "ag-working").attrs.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(app.state.commands)), [["pane.focus", { pane: "pane-working" }]]);
});

const folder = name => JSON.stringify(["folder", name]);
const section = (name, rank) => JSON.stringify(["folder-section", name, rank]);

function resolved(app, rows) {
  app.shared.set("pbogut.spaces.folders", { names: ["work", "personal", "other"], fallback: "other" });
  app.shared.set("pbogut.spaces.rows", rows);
}

test("Folder + priority nests nonempty priority sections in configured folder order, with global pins", async () => {
  const app = await sidebar([
    agent("personal-blocked", "dotfiles", "blocked"), agent("work-idle", "api", "idle"),
    agent("work-done", "api", "done"), agent("work-busy", "api", "working"),
    agent("server/blocked", "remote-api", "blocked"), agent("pin", "dotfiles", "idle", { pinned: true }),
  ], "folder-priority");
  resolved(app, [
    { id: "dotfiles", folder: "personal" }, { id: "api", folder: "work" }, { id: "remote-api", folder: "work" },
  ]);
  assert.deepEqual(app.rows(), [
    "pinned", "ag-pin", folder("work"),
    section("work", 4), "ag-server/blocked", section("work", 3), "ag-work-done",
    section("work", 2), "ag-work-busy", section("work", 1), "ag-work-idle",
    folder("personal"), section("personal", 4), "ag-personal-blocked",
  ]);
  assert.deepEqual(app.state.order, ["pin", "server/blocked", "work-done", "work-busy", "work-idle", "personal-blocked"]);
  const snapshot = app.shared.get("pbogut.agents.rows");
  assert.deepEqual(Array.from(snapshot, row => row.address), app.state.order);
  const order = [...app.state.order];
  find(app.render(), folder("work")).attrs.on_click[0](null, app.cx);
  assert.deepEqual(app.rows(), ["pinned", "ag-pin", folder("work"), folder("personal"), section("personal", 4), "ag-personal-blocked"]);
  assert.deepEqual(app.state.order, order, "Folding keeps agents reachable through next/previous");
  assert.equal(app.shared.get("pbogut.agents.rows"), snapshot, "Folding neither hides picker rows nor republishes unchanged data");
  find(app.render(), folder("work")).attrs.on_click[0](null, app.cx);
  find(app.render(), section("work", 4)).attrs.on_click[0](null, app.cx);
  assert.equal(app.rows().includes("ag-server/blocked"), false);
  assert.equal(app.rows().includes("ag-personal-blocked"), true, "Same priority in another folder folds independently");
  app.state.width = 44;
  assert.deepEqual(app.rows(), order.map(address => `ag-${address}`), "The rail uses the same agent order");
});

test("published picker rows include remote project metadata and live children, with pinned children only once", async () => {
  const app = await sidebar([
    agent("server/parent", "api", "working"),
    agent("server/pinned", "api", "idle", { pinned: true }),
  ], "folder-priority");
  app.state.spaces[0].folder = "/srv/repos/api/feature";
  app.state.spaces[0].machine = "server";
  app.state.terminals = [
    { address: "server/pinned", parent: "server/parent", state: "live", status: "idle" },
    { address: "server/child", parent: "server/parent", state: "live", status: "working",
      program: { icon: "icons/claude.svg", tint: true } },
    { address: "server/grandchild", parent: "server/pinned", state: "live", status: "working" },
  ];
  resolved(app, [{ id: "api", name: "API", branch: "2026-11-18-feature", folder: "work" }]);
  app.render();
  let rows = app.shared.get("pbogut.agents.rows");
  assert.deepEqual(Array.from(rows, row => row.address), ["server/pinned", "server/grandchild", "server/parent", "server/child"]);
  assert.deepEqual(JSON.parse(JSON.stringify(rows[3])), {
    address: "server/child", parent: "server/parent", depth: 1, name: "API", branch: "2026-11-18-feature",
    folder: "work", machine: "server", path: "/srv/repos/api/feature",
    program: { icon: "icons/claude.svg", tint: true }, status: "working", compact: true,
  });
  resolved(app, [{ id: "api", name: "Store", childName: "tax", branch: "", folder: "work",
    worktreeSearchText: "tax Cart redesign" }]);
  app.render();
  assert.ok(app.shared.get("pbogut.agents.rows").every(row =>
    row.name === "Store" && row.branch === "" && row.worktreeSearchText === "tax Cart redesign"));
  app.state.terminals[1].state = "exited";
  app.render();
  rows = app.shared.get("pbogut.agents.rows");
  assert.deepEqual(Array.from(rows, row => row.address), ["server/pinned", "server/grandchild", "server/parent"]);
});

test("agents follow changed assignments, renamed folders, and unresolved spaces without reading folder rules", async () => {
  const app = await sidebar([
    agent("one", "local", "working"), agent("two", "remote", "blocked"), agent("new", "new-space", "idle"),
  ], "folder-priority");
  resolved(app, [{ id: "local", folder: "personal" }, { id: "remote", folder: "work" }]);
  assert.deepEqual(app.rows(), [
    folder("work"), section("work", 4), "ag-two", folder("personal"), section("personal", 2), "ag-one",
    folder("other"), section("other", 1), "ag-new",
  ]);
  app.shared.set("pbogut.spaces.folders", { names: ["home", "clients", "unfiled"], fallback: "unfiled" });
  app.shared.set("pbogut.spaces.rows", [{ id: "local", folder: "clients" }, { id: "remote", folder: "home" }]);
  assert.deepEqual(app.rows(), [
    folder("home"), section("home", 4), "ag-two", folder("clients"), section("clients", 2), "ag-one",
    folder("unfiled"), section("unfiled", 1), "ag-new",
  ]);
  app.shared.get("pbogut.spaces.rows")[0].folder = "home";
  assert.deepEqual(app.rows(), [
    folder("home"), section("home", 4), "ag-two", section("home", 2), "ag-one",
    folder("unfiled"), section("unfiled", 1), "ag-new",
  ]);
  app.state.agents = app.state.agents.filter(a => a.space !== "remote");
  app.state.spaces = app.state.spaces.filter(s => s.id !== "remote");
  assert.equal(app.rows().includes("ag-two"), false, "Stale published rows cannot resurrect a closed agent");
});

test("sub-agent urgency promotes its parent inside the same folder and state changes move sections", async () => {
  const app = await sidebar([
    agent("parent", "api", "idle"), agent("child", "api", "blocked"), agent("done", "api", "done"),
  ], "folder-priority");
  app.state.terminals = [{ address: "child", parent: "parent", state: "live", status: "blocked" }];
  resolved(app, [{ id: "api", folder: "work" }]);
  assert.deepEqual(app.rows(), [
    folder("work"), section("work", 4), "ag-parent", "sub-child", section("work", 3), "ag-done",
  ]);
  assert.deepEqual(app.state.order, ["parent", "done"]);
  find(app.render(), "sub-child").attrs.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(app.state.commands.at(-1))), ["pane.focus", { terminal: "child" }]);
  app.state.agents[1].status = "done";
  assert.deepEqual(app.rows(), [
    folder("work"), section("work", 3), "ag-done", section("work", 1), "ag-parent", "sub-child",
  ]);
});

test("kept children keep done on their own rows without promoting a working parent", async () => {
  const app = await sidebar([agent("parent", "api", "working"), agent("child", "api", "done")]);
  resolved(app, [{ id: "api", folder: "work" }]);
  app.state.terminals = [
    { address: "child", parent: "parent", state: "live", status: "idle" },
    { address: "unkept", parent: "parent", state: "live", status: "done" },
  ];
  assert.deepEqual(app.rows(), ["sec-2", "ag-parent", "sub-child", "sub-unkept"]);
  assert.deepEqual(Array.from(app.shared.get("pbogut.agents.rows"), row => row.status),
    ["working", "done", "idle"]);
  assert.equal(find(app.render(), "sub-child").nodes.at(-1).attrs.border, undefined);
  assert.deepEqual(Array.from(find(app.render(), "sub-unkept").nodes.at(-1).attrs.border), [1.5]);
  app.shared.set("pbogut.folders.hidden", ["work"]);
  for (const width of [268, 44]) {
    app.state.width = width;
    for (const sort of ["priority", "grouped", "folder-priority"]) {
      app.shared.set("agents.sort", sort);
      assert.deepEqual(app.rows().filter(id => /^(ag|sub)-/.test(id)).sort(), ["ag-child", "ag-parent"]);
      assert.equal(app.shared.get("pbogut.agents.rows").find(row => row.address === "child").status, "done");
    }
  }
  app.state.width = 268;
  app.shared.set("agents.sort", "priority");
  assert.deepEqual(app.rows(), ["sec-3", "ag-child", "sec-2", "ag-parent"]);
  app.state.agents[1].status = "idle";
  assert.deepEqual(app.rows(), ["sec-2", "ag-parent"]);
});

test("priority ordering and age use core timestamps with a local fallback for older cores", async () => {
  const now = Date.now();
  const app = await sidebar([
    agent("older", "api", "working", { since: now - 600000, seq: 100 }),
    agent("newer", "api", "working", { since: now - 120000 }),
    agent("remote/legacy", "api", "working", { since: null }),
    agent("remote/oldest", "api", "working"),
    agent("epoch", "api", "working", { since: 0 }),
  ]);
  for (const a of app.state.agents)
    app.view.changed[a.address] = { s: "working", at: now - 300000 };
  app.view.changed["remote/oldest"].at = now - 900000;
  for (const sort of ["priority", "folder-priority"]) {
    app.shared.set("agents.sort", sort);
    app.render();
    assert.deepEqual(app.state.order, ["newer", "remote/legacy", "older", "remote/oldest", "epoch"]);
  }
  assert.match(text(find(app.render(), "ag-older")), /10m$/);
  assert.match(text(find(app.render(), "ag-remote/legacy")), /5m$/);
  app.state.agents[1].since = now - 1200000;
  app.render();
  assert.deepEqual(app.state.order, ["remote/legacy", "older", "remote/oldest", "newer", "epoch"]);
  app.view.track([agent("legacy-change", "api", "working")], 100);
  app.view.track([agent("legacy-change", "api", "done")], 200);
  app.view.track([agent("legacy-change", "api", "idle")], 300);
  assert.equal(app.view.since({ address: "legacy-change" }), 200);
});

test("hidden folders suppress idle pins across every sort and keep busy children reachable", async () => {
  const app = await sidebar([agent("idle", "api", "idle", { pinned: true }), agent("finished", "api", "done"),
    agent("busy", "api", "working"), agent("waiting", "api", "blocked"), agent("home", "notes", "idle")]);
  resolved(app, [{ id: "api", folder: "work" }, { id: "notes", folder: "personal" }]);
  app.state.terminals = [
    { address: "child", parent: "idle", state: "live", status: "blocked" },
    { address: "sleeping", parent: "busy", state: "live", status: "idle" },
  ];
  find(app.render(), "ag-folder-filter").attrs.on_click[0]();
  assert.equal(app.state.commands.at(-1)[0], "pbogut-keys.folder-filter-at-pointer");
  app.shared.set("pbogut.folders.hidden", ["work"]);
  for (const width of [268, 44]) {
    app.state.width = width;
    for (const sort of ["priority", "grouped", "folder-priority"]) {
      app.shared.set("agents.sort", sort);
      assert.deepEqual(app.rows().filter(id => /^(ag|sub)-/.test(id)).sort(),
        ["ag-busy", "ag-child", "ag-finished", "ag-home", "ag-waiting"]);
      assert.deepEqual(Array.from(app.shared.get("pbogut.agents.hintTargets")).sort(),
        ["busy", "child", "finished", "home", "waiting"]);
    }
  }
  find(app.render(), "ag-child").attrs.on_click[0]();
  assert.deepEqual(JSON.parse(JSON.stringify(app.state.commands.at(-1))), ["terminal.peek", { terminal: "child" }]);
  app.state.agents[0].status = "working";
  app.state.agents[1].status = "idle";
  assert.ok(app.rows().includes("ag-idle"));
  assert.ok(!app.rows().includes("ag-finished"));
  app.shared.set("pbogut.folders.hidden", []);
  assert.ok(app.rows().includes("ag-finished"));
});

test("the sort menu opts into Folder + priority and can return to the existing modes", async () => {
  const app = await sidebar([], "grouped");
  find(app.render(), "ag-sort").attrs.on_click[0]();
  assert.equal(app.state.overlays.at(-1).mod, "pbogut-agents");
  app.state.props = { sortMenu: true, overlay: "sort" };
  find(app.render(), "sort-folder-priority").attrs.on_click[0]();
  assert.equal(app.shared.get("agents.sort"), "folder-priority");
  find(app.render(), "sort-priority").attrs.on_click[0]();
  assert.equal(app.shared.get("agents.sort"), "priority");
});

test("all sort modes show project and per-worktree branch on one line without tab names", async () => {
  const app = await sidebar([
    agent("one", "raw-main", "working"),
    agent("two", "raw-feature", "blocked"),
    agent("server/three", "raw-remote", "idle", { pinned: true }),
  ]);
  resolved(app, [
    { id: "raw-main", name: "PMS", branch: "main", folder: "work" },
    { id: "raw-feature", name: "PMS", branch: "2026-11-18-feature-branch", folder: "work" },
    { id: "raw-remote", name: "Remote API", branch: "master", folder: "work" },
  ]);
  for (const sort of ["priority", "grouped", "folder-priority"]) {
    app.shared.set("agents.sort", sort);
    const tree = app.render();
    assert.match(text(find(tree, "ag-one")), /PMS main/);
    assert.match(text(find(tree, "ag-two")), /PMS feature-branch/);
    assert.match(text(find(tree, "ag-server/three")), /Remote API master server/);
    assert.equal(find(tree, "ag-two").attrs.h[0], 30);
    assert.ok(tooltips(find(tree, "ag-two")).includes("2026-11-18-feature-branch"));
    assert.doesNotMatch(text(find(tree, "ag-two")), /raw-feature|2026-11-18|oc-1/);
    if (sort === "grouped") assert.match(text(find(tree, "sp-raw-feature")), /^PMS/);
  }
  assert.equal(app.state.agents[1].space_name, "raw-feature", "Only the display label changes");
  app.state.width = 44;
  assert.equal(find(app.render(), "ag-two").attrs.tooltip[0], "PMS · 2026-11-18-feature-branch");
});

test("labels follow refreshed shared data and fall back to the native name while a space resolves", async () => {
  const app = await sidebar([agent("one", "scratch", "idle")], "folder-priority");
  let row = find(app.render(), "ag-one");
  assert.match(text(row), /^scratch /);
  assert.doesNotMatch(text(row), /·/);
  resolved(app, [{ id: "scratch", name: "Project name", branch: "main", folder: "personal" }]);
  assert.match(text(find(app.render(), "ag-one")), /^Project name main/);
  app.shared.set("pbogut.spaces.rows", [{ id: "scratch", name: "Renamed", branch: "2026-11-19-fix", folder: "personal" }]);
  assert.match(text(find(app.render(), "ag-one")), /^Renamed fix/);
  app.shared.set("pbogut.spaces.rows", [{ id: "scratch", name: "Non-Git project", branch: "", folder: "personal" }]);
  row = find(app.render(), "ag-one");
  assert.match(text(row), /^Non-Git project /);
  assert.doesNotMatch(text(row), /·|main|fix/);
});

test("session titles distinguish agents in the same project and tab; untitled rows stay compact", async () => {
  const app = await sidebar([
    agent("one", "space", "working", { tab: "split", title: "✦ Fix login" }),
    agent("two", "space", "working", { tab: "split", title: "[ ! ] Review login" }),
  ]);
  resolved(app, [{ id: "space", name: "API", branch: "fix", folder: "work" }]);
  app.state.spaces[0].tabs = [{ id: "split", name: "oc-1", named: true }];
  for (const { address, title } of app.state.agents) {
    const row = find(app.render(), `ag-${address}`);
    assert.match(text(row), /^API fix/);
    assert.ok(text(row).includes(title));
    assert.doesNotMatch(text(row), /oc-1/);
    assert.deepEqual(tooltips(row), ["API", "fix", title]);
    row.attrs.on_click[0]();
    assert.equal(app.state.commands.at(-1)[1].pane, `pane-${address}`);
  }
  app.state.agents = [agent("one", "first", "idle"), agent("two", "second", "idle", { title: "  " })];
  app.state.spaces = [{ id: "first", tabs: [{ id: "tab-one", name: "1", named: true }] },
    { id: "second", tabs: [{ id: "tab-two", name: "2", named: true }] }];
  resolved(app, [{ id: "first", name: "API", branch: "main", folder: "work" },
    { id: "second", name: "API", branch: "main", folder: "work" }]);
  for (const address of ["one", "two"]) {
    const row = find(app.render(), `ag-${address}`);
    assert.equal(text(row), "API main <1m");
    assert.equal(row.attrs.h[0], 30);
  }
});
