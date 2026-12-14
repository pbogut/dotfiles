import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

async function picker() {
  const machines = [{ name: "dev", layout: "ready" }];
  const spaces = [
    { id: "local", name: "Local", status: "working", active: true,
      tabs: [{ id: "a", name: "Editor", active: true }] },
    { id: "dev/s", machine: "dev", name: "Remote", status: "working",
      tabs: [{ id: "dev/a", name: "Editor", active: true }] },
  ];
  const calls = [], events = {};
  const input = { on: (name, fn) => { events[name] = fn; }, focus() {}, value: () => "Editor" };
  const element = () => {
    const node = new Proxy({}, { get: (_, key) => (...args) => {
      if (key === "on_key_down") events.key = args[0];
      if (key === "when" && args[0]) args[1](node);
      return node;
    } });
    return node;
  };
  const context = vm.createContext({});
  const mock = values => new vm.SyntheticModule(Object.keys(values), function () {
    for (const [key, value] of Object.entries(values)) this.setExport(key, value);
  }, { context });
  const root = new URL("../../../dot_config/herdr-app/mods/pbogut-picker/", import.meta.url);
  const script = async file => new vm.SourceTextModule(await readFile(new URL(file, root), "utf8"), { context });
  const modules = {
    "./availability.js": await script("availability.js"),
    "gpui-kit": mock({ View: class {}, div: element, svg: element }),
    "gpui-base": mock({ v_flex: element, h_flex: element, InputState: { new: () => input }, Input: { new: element } }),
    herdr: mock({
      machines: () => machines, spaces: () => spaces, agents: () => [], terminals: () => [],
      shared: () => ({}), setShared() {}, theme: () => ({}), settings: () => ({ zoom: 1 }),
      props: () => ({ overlay: "picker" }), closeOverlay: () => calls.push("close"), openOverlay() {},
      run: (command, args) => calls.push([command, args?.id]),
    }),
  };
  const main = await script("main.js");
  await main.link(name => modules[name]);
  await main.evaluate();
  const cx = { focus_handle() {}, notify() {}, stop_propagation() {}, timer: { after() {} } };
  const view = new main.namespace.default();
  view.init({}, cx);
  const render = () => view.render();
  const key = keystroke => events.key({ keystroke, key: keystroke, modifiers: {} }, cx);
  render();
  key("ctrl-j");
  render();
  return { machines, spaces, calls, render, key, submit: () => events.submit(null, cx) };
}

test("Enter cannot create a tab or space when the selected remote tab disappears", async () => {
  const app = await picker();
  app.machines[0].layout = "unavailable";
  app.submit();
  app.render();
  app.submit();
  assert.deepEqual(app.calls, []);
  app.key("down");
  app.submit();
  assert.deepEqual(app.calls, ["close", ["tab.select", "a"]]);
});

test("a priority change moves the selected tab without changing the Enter target", async () => {
  const app = await picker();
  app.spaces[1].status = "blocked";
  app.render();
  app.submit();
  assert.deepEqual(app.calls, ["close", ["tab.select", "dev/a"]]);
});
