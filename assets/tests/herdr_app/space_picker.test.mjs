import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

async function picker() {
  const state = {
    machines: [],
    spaces: [
      { id: "second", name: "Second", active: true, status: "blocked" },
      { id: "first", name: "First", status: null },
    ],
    rows: [{ id: "first", name: "Project", branch: "main" }, { id: "second", name: "Project", branch: "feature" }],
    calls: [], scrolled: [], suspended: {}, hidden: [],
  };
  const context = vm.createContext({ window: { viewport_size: () => ({ height: 800 }) } });
  const element = () => {
    const attrs = {};
    const el = new Proxy({ attrs }, { get(target, key) {
      if (key in target) return target[key];
      if (key === "when") return (condition, callback) => condition ? callback(el) : el;
      return (...args) => { attrs[key] = args; return el; };
    } });
    return el;
  };
  const events = {};
  let query = "";
  const input = { on: (event, callback) => { events[event] = callback; }, value: () => query, focus() {} };
  const mock = values => new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
  const modules = {
    "./snooze.js": mock({ returnBell: element, snoozeClock: element, sleepIcon: element }),
    "./snooze-state.js": mock({ suspended: () => state.suspended }),
    "gpui-kit": mock({ View: class {}, div: element, svg: element }),
    "gpui-base": mock({
      v_flex: element, h_flex: element, InputState: { new: () => input }, Input: { new: element },
      v_virtual_list: element, Scrollbar: { vertical: element },
      VirtualListScrollHandle: { new: () => ({ scroll_to_item: index => state.scrolled.push(index) }) },
    }),
    herdr: mock({
      machines: () => state.machines,
      spaces: () => state.spaces, shared: key => key === "pbogut.folders.hidden" ? state.hidden : state.rows,
      props: () => ({ overlay: "spaces" }),
      settings: () => ({ zoom: 1 }), theme: () => ({}),
      closeOverlay: () => state.calls.push(["close"]),
      run: (command, args) => state.calls.push([command, args.id]),
    }),
  };
  const source = new URL("../../../dot_config/herdr-app/mods/pbogut-spaces/picker.js", import.meta.url);
  modules["./availability.js"] = new vm.SourceTextModule(await readFile(new URL("availability.js", source), "utf8"), { context });
  const main = new vm.SourceTextModule(await readFile(source, "utf8"), { context });
  await main.link(name => modules[name]);
  await main.evaluate();
  const cx = { focus_handle() {}, notify() {}, stop_propagation() {} };
  const view = new main.namespace.default({ overlay: "spaces" }, cx);
  view.render();
  return {
    view, state,
    ids: () => Array.from(view.rows(), row => row.w.id),
    search(value) { query = value; events.change(null, cx); view.render(); },
    key(key) { view.render().attrs.on_key_down[0]({ key, keystroke: key }, cx); view.render(); },
    submit: () => events.submit(),
  };
}

test("the space picker respects the snoozed folder filter when searching", async () => {
  const app = await picker();
  app.state.rows[0].folder = "snoozed";
  app.state.hidden = ["snoozed"];
  assert.deepEqual(app.ids(), ["second"]);
  app.search("snoozed");
  assert.deepEqual(app.ids(), []);
  app.state.hidden = [];
  app.view.render();
  assert.deepEqual(app.ids(), ["first"]);
  app.submit();
  assert.deepEqual(app.state.calls, [["close"], ["space.select", "first"]]);
});

test("stale sidebar rows and newly discovered spaces on disconnected machines stay out", async () => {
  const app = await picker();
  app.state.spaces[0].machine = "pc";
  app.state.spaces.push({ id: "new", name: "New", machine: "pc" });
  app.state.machines.push({ name: "pc", layout: "ready" });
  const stale = app.view.rows()[1];
  app.state.machines[0].layout = "unavailable";
  assert.deepEqual(app.ids(), ["first"]);
  app.view.open(stale);
  assert.deepEqual(app.state.calls, []);
});

test("space results follow the sidebar rather than activity, and filtering retains that order", async () => {
  const app = await picker();
  app.state.suspended.first = {};
  assert.deepEqual(Array.from(app.view.rows(), row => row.asleep), [true, false]);
  assert.deepEqual(app.ids(), ["first", "second"]);
  assert.equal(app.view.selected, "second");
  app.search("project");
  assert.deepEqual(app.ids(), ["first", "second"]);
  assert.equal(app.view.selected, "first");
  app.search("project FEATURE");
  assert.deepEqual(app.ids(), ["second"]);
  app.submit();
  assert.deepEqual(app.state.calls, [["close"], ["space.select", "second"]]);
});

test("a child worktree is searchable by its parent label and short name together", async () => {
  const app = await picker();
  Object.assign(app.state.rows[1], { childName: "tax", worktreeSearchText: "tax Cart redesign Checkout", tree: "└─", depth: 2 });
  app.search("checkout redesign TAX");
  assert.deepEqual(app.ids(), ["second"]);
  app.submit();
  assert.deepEqual(app.state.calls, [["close"], ["space.select", "second"]]);
});

test("live sidebar reordering retains the selected space, and closed rows are removed", async () => {
  const app = await picker();
  app.state.rows.reverse();
  app.view.render();
  assert.equal(app.view.at, 0);
  assert.equal(app.view.selected, "second");
  assert.equal(app.state.scrolled.at(-1), 0);
  app.state.spaces = app.state.spaces.filter(w => w.id !== "second");
  app.submit();
  assert.deepEqual(app.state.calls, [], "A selection removed before the next frame does nothing");
  app.view.render();
  assert.deepEqual(app.ids(), ["first"]);
  assert.equal(app.view.selected, "first");
  app.state.spaces.push({ id: "new", name: "New space" });
  assert.deepEqual(app.ids(), ["first", "new"], "A new space remains reachable before the sidebar resolves it");
});

test("empty results cannot switch spaces, navigation recovers after clearing the search", async () => {
  const app = await picker();
  app.search("missing");
  app.key("ctrl-j");
  app.key("ctrl-k");
  app.submit();
  assert.deepEqual(app.state.calls, []);
  assert.equal(app.view.at, 0);
  app.search("");
  app.key("ctrl-k");
  assert.equal(app.view.selected, "second");
  app.key("down");
  assert.equal(app.view.selected, "first");
  app.key("escape");
  assert.deepEqual(app.state.calls, [["close"]]);
});
