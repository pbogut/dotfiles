import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../../dot_config/herdr-app/", import.meta.url);
const plain = value => JSON.parse(JSON.stringify(value));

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

const walk = el => [el, ...(el?.nodes ?? []).flatMap(walk)];
const text = el => walk(el).filter(node => typeof node === "string").join(" ");

async function palette(fs) {
  const calls = [], tasks = [], events = {}, storage = new Map(), bindings = [];
  let query = "";
  const context = vm.createContext({
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  });
  const mock = values => new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
  const input = { on: (event, callback) => { events[event] = callback; }, value: () => query, focus() {} };
  const command = (name, args = []) => ({ name, args, about: "" });
  const modules = {
    "gpui-kit": mock({ View: class {}, div: element, svg: element }),
    "gpui-base": mock({
      v_flex: element, h_flex: element, InputState: { new: () => input }, Input: { new: element },
    }),
    "fs/promises": mock(fs ?? {
      readFile, readdir, exists: path => access(path).then(() => true, () => false),
    }),
    herdr: mock({
      appHome: () => fileURLToPath(root).replace(/\/$/, ""),
      commands: () => [
        command("tab.new"), command("tab.close"),
        command("mod.open", [{ name: "name", required: true }]),
        command("mod.clone", [{ name: "name" }, { name: "as" }]),
        command("layout.clone", [{ name: "name" }, { name: "as" }]),
        command("pane.go", [{ name: "direction", required: true }, { name: "pane" }]),
      ],
      layouts: () => [], keys: () => bindings, theme: () => ({}), window: () => ({ platform: "linux" }),
      props: () => ({ overlay: "palette" }), shared: () => "pbogut",
      closeOverlay: id => calls.push(["close", id]),
      openOverlay: spec => calls.push(["overlay", plain(spec)]),
      run: (name, args) => calls.push([name, plain(args)]),
    }),
  };
  const main = new vm.SourceTextModule(
    await readFile(new URL("mods/pbogut-palette/main.js", root), "utf8"), { context },
  );
  await main.link(name => modules[name]);
  await main.evaluate();
  const cx = {
    focus_handle() {}, notify() {}, stop_propagation() {},
    timer: { after() {} }, spawn: callback => tasks.push(callback(cx)),
  };
  const view = new main.namespace.default();
  view.init({}, cx);
  const before = plain(view.rows());
  await Promise.all(tasks);
  return {
    view, before, calls, bindings, storage,
    entries: () => plain(view.rows().map(row => row.e)),
    search(value) { query = value; events.change(null, cx); },
    key(keystroke) {
      view.render().attrs.on_key_down[0]({ key: keystroke.replace("ctrl-", ""), keystroke }, cx);
      view.render();
    },
    submit: () => events.submit(),
  };
}

function manifests(files) {
  return {
    readdir: async () => Object.keys(files),
    readFile: async path => {
      const file = files[path.split("/").at(-2)];
      if (typeof file === "string") return file;
      if (!file) throw new Error("Unreadable");
      return JSON.stringify({ palette: file });
    },
    exists: async path => path.endsWith("/pbogut-picker/main.js"),
  };
}

test("project commands are discovered from the source manifest, searchable, and dispatched", async () => {
  const app = await palette();
  assert.equal(app.before.some(({ e }) => e.name.startsWith("pbogut-tabs.")), false);
  assert.equal(app.entries().find(e => e.name === "pbogut-keys.snooze-current").title, "Snooze space");
  const projects = app.entries().filter(e => e.name.startsWith("pbogut-tabs."));
  assert.deepEqual(projects.map(e => [e.name, e.title, e.group]), [
    ["pbogut-tabs.new-project", "New project", "Space"],
    ["pbogut-tabs.new-child-worktree", "New child worktree", "Space"],
    ["pbogut-tabs.go-to-parent", "Go to parent", "Space"],
    ["pbogut-tabs.child-compare", "Compare with parent", "Space"],
    ["pbogut-tabs.child-update", "Update from parent", "Space"],
    ["pbogut-tabs.child-roll-up", "Roll up to parent", "Space"],
    ["pbogut-tabs.child-roll-up-all", "Roll up all children", "Space"],
    ["pbogut-tabs.child-resume", "Resume child worktree operation", "Space"],
    ["pbogut-tabs.child-abort", "Abort child worktree operation", "Space"],
    ["pbogut-tabs.child-archive", "Archive child worktree", "Space"],
    ["pbogut-tabs.child-reopen", "Reopen child worktree", "Space"],
    ["pbogut-tabs.reload-project", "Reload project config", "Space"],
    ["pbogut-tabs.tasks", "Run project task", "Space"],
    ["pbogut-tabs.suspend", "Suspend space", "Space"],
    ["pbogut-tabs.wake", "Wake up space", "Space"],
    ["pbogut-tabs.unsnooze", "Unsnooze space", "Space"],
    ["pbogut-tabs.close-project", "Close project", "Space"],
    ["pbogut-tabs.remove-worktree", "Remove worktree and branch", "Space"],
  ]);
  for (const [query, name] of [
    ["new project", "pbogut-tabs.new-project"],
    ["new child worktree", "pbogut-tabs.new-child-worktree"],
    ["go to parent", "pbogut-tabs.go-to-parent"],
    ["compare with parent", "pbogut-tabs.child-compare"],
    ["update from parent", "pbogut-tabs.child-update"],
    ["roll up to parent", "pbogut-tabs.child-roll-up"],
    ["roll up all children", "pbogut-tabs.child-roll-up-all"],
    ["resume child worktree operation", "pbogut-tabs.child-resume"],
    ["abort child worktree operation", "pbogut-tabs.child-abort"],
    ["archive child worktree", "pbogut-tabs.child-archive"],
    ["reopen child worktree", "pbogut-tabs.child-reopen"],
    ["toggle child worktrees", "pbogut-spaces.toggle-children"],
    ["snooze space", "pbogut-keys.snooze-current"],
    ["snooze workspace", "pbogut-keys.snooze-current"],
    ["suspend space", "pbogut-tabs.suspend"],
    ["wake up", "pbogut-tabs.wake"],
    ["unsnooze", "pbogut-tabs.unsnooze"],
    ["refresh", "pbogut-tabs.reload-project"],
    ["custom command", "pbogut-tabs.tasks"],
    ["remove worktree and branch", "pbogut-tabs.remove-worktree"],
    ["teardown", "pbogut-tabs.close-project"],
  ]) {
    app.search(query);
    assert.equal(app.entries()[0].name, name);
    app.submit();
    assert.deepEqual(app.calls.splice(0), [["close", "palette"], [name, {}]]);
  }
  app.search("");
  assert.equal(app.view.rows()[0].head, "Recent");
  assert.equal(app.entries()[0].id, "pbogut-tabs.close-project:{}");
});

test("discovery tolerates unreadable manifests and validates and deduplicates entries", async () => {
  const app = await palette(manifests({
    broken: "{", unreadable: null, wrong: '{"palette":{}}',
    ".hidden": [{ title: "Hidden", command: ".hidden.run" }],
    "pbogut-picker": [],
    sample: [
      null, [], "bad",
      { title: " ", command: "sample.empty" },
      { title: "Wrong owner", command: "other.run" },
      { title: "No action", command: "sample." },
      { title: "Custom args", command: "sample.run", args: { name: "x" } },
      { title: "Array args", command: "sample.run", args: [] },
      { title: "Own action", command: "sample.run", group: "Recent" },
      { title: "Duplicate action", command: "sample.run" },
      { title: "Duplicate built-in", command: "tab.new" },
      { title: "Missing argument", command: "pane.go" },
      { title: "Unknown argument", command: "pane.go", args: { direction: "left", extra: true } },
      { title: "Invalid target", command: "pane.go", args: { direction: "left", pane: 5 } },
      { title: "Target pane", command: "pane.go", args: { direction: "left", pane: "p1" } },
      { title: "Duplicate target", command: "pane.go", args: { pane: "p1", direction: "left" } },
      { title: "Missing mod", command: "mod.open", args: { name: "missing" } },
      { title: "No main", command: "mod.open", args: { name: "sample" } },
      { title: "Duplicate picker", command: "mod.open", args: { name: "pbogut-picker" } },
    ],
  }));
  const entries = app.entries();
  assert.deepEqual(entries.filter(e => e.words.includes("sample")).map(e => e.title),
    ["Own action", "Target pane"]);
  assert.equal(entries.find(e => e.name === "sample.run").group, "Mod");
  assert.equal(entries.filter(e => e.name === "tab.new").length, 1);
  assert.equal(entries.filter(e => e.name === "mod.open").length, 1);
  assert.equal(entries.some(e => e.title === "Hidden"), false);
  app.search("Target pane");
  app.submit();
  assert.deepEqual(app.calls, [["close", "palette"], ["pane.go", { direction: "left", pane: "p1" }]]);
});

test("Ctrl+J/K stop at the ends and Go to still opens the custom picker", async () => {
  const app = await palette();
  app.key("ctrl-k");
  assert.equal(app.view.at, 0);
  app.key("ctrl-j");
  assert.equal(app.view.at, 1);
  app.key("up");
  assert.equal(app.view.at, 0);
  app.view.at = app.entries().length - 1;
  app.key("ctrl-j");
  assert.equal(app.view.at, app.entries().length - 1);
  app.search("Go to space or tab");
  assert.equal(app.entries()[0].title, "Go to space or tab");
  app.submit();
  assert.deepEqual(app.calls, [["close", "palette"], ["mod.open", { name: "pbogut-picker" }]]);
  app.search("no-such-command");
  app.key("ctrl-j");
  app.key("ctrl-k");
  app.submit();
  assert.equal(app.calls.length, 2);
  app.key("escape");
  assert.deepEqual(app.calls.at(-1), ["close", "palette"]);
});

test("manifest clone arguments reach the command and JSON keybindings match all arguments", async () => {
  const app = await palette(manifests({ sample: [
    { title: "Copy mod", command: "mod.clone", args: { name: "picker", as: "my-picker" } },
    { title: "Copy layout", command: "layout.clone", args: { name: "main", as: "my-layout" } },
  ] }));
  app.bindings.push(
    { section: "global", keys: "ctrl-w", action: "mod.clone:picker" },
    { section: "global", keys: "alt-c", action: JSON.stringify({
      command: "mod.clone", args: { as: "my-picker", name: "picker" },
    }) },
  );
  app.search("Copy mod");
  assert.match(text(app.view.render()), /alt c/);
  assert.doesNotMatch(text(app.view.render()), /ctrl w/);
  app.submit();
  app.search("Copy layout");
  app.submit();
  assert.deepEqual(app.calls, [
    ["close", "palette"], ["mod.clone", { name: "picker", as: "my-picker" }],
    ["close", "palette"], ["layout.clone", { name: "main", as: "my-layout" }],
  ]);
});

test("a missing mods directory leaves built-in commands usable", async () => {
  const app = await palette({
    readdir: async () => { throw new Error("Missing mods directory"); },
    readFile() { assert.fail("Should not read a manifest"); }, exists() { return false; },
  });
  assert.equal(app.entries().some(e => e.name === "tab.new"), true);
  assert.equal(app.entries().some(e => e.name.startsWith("pbogut-tabs.")), false);
});
