import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { bareId, translate } from "../../../dot_config/herdr-app/mods/pbogut-tabs/project-state.js";

const root = new URL("../../../dot_config/herdr-app/mods/pbogut-tabs/", import.meta.url);
const setupHash = "a".repeat(64);

async function fixture(checking = false, initialTabs = [{ id: "original", name: "1", named: false }], marked = true,
    options = { pocketPorts: [] }) {
  const calls = [], commands = [], operations = [], timers = [], intervals = [], reads = [], overlays = [];
  const files = new Map(), persisted = new Map();
  const sockets = [];
  if (options.pocketTokenPath) files.set(options.pocketTokenPath, "  test-token\n");
  files.set("/config/herdr-app/herdr-project.json", '{"tabs":["nvim"]}');
  const failures = new Set();
  const native = [], extraPanes = [], executions = [], setupChecks = new Map(), coreResults = new Map(), sends = [];
  const spaces = [
    { id: "one", active: true, folder: "/project one", tabs: initialTabs },
    { id: "two", active: false, folder: "/project two", tabs: [{ id: "other", name: "shell", named: true }] },
  ];
  if (marked) persisted.set("pbogut.projects.spaces", { one: true, two: true });
  const creation = {};
  const screen = { active: true, now: Date.now(), focus: null, agents: [], writes: 0 };
  const machines = [{ name: null, layout: "ready" }];
  let receive, serial = 0;
  const storage = new Map();
  const context = vm.createContext({
    Date: class extends Date { static now() { return screen.now; } },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem(key, value) { screen.writes++; storage.set(key, value); },
    },
  });
  const element = { h: () => element };
  function mock(values) {
    return new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
  }
  const modules = {
    "./documents.js": mock({ default: class {
      ready(on) { return !failures.has(`sync:${on ?? "local"}`); }
      async layout(on) {
        if (creation.layout) return creation.layout;
        return spaces.filter(s => (s.machine ?? null) === on).map(s => ({ id: bareId(s.id, on), folder: s.folder }));
      }
      async sync(on, change) {
        const key = "pbogut.projects.forks";
        const forks = persisted.get(key), pending = creation.pendingForks;
        const value = { forks: translate("forks", forks, on, null), pendingForks: pending,
          projects: translate("projects", persisted.get("pbogut.projects.spaces"), on, null) };
        if (change) await change(value);
        if (creation.pendingForks !== pending || persisted.get(key) !== forks) return this.sync(on, change);
        creation.pendingForks = structuredClone(value.pendingForks);
        persisted.set(key, { ...persisted.get(key), ...translate("forks", value.forks, null, on) });
        return value;
      }
      busy(space) { return failures.has(`claim:${space.id}`); }
      update() {}
      watch() {}
      close() {}
      async claim() {
        return {
          cancel() {}, release() {},
          async commit() {
            if (failures.has("document")) throw new Error("Cannot save the tab list");
          },
        };
      }
    } }),
    "gpui-kit": mock({ View: class {}, div: () => element }),
    crypto: mock({ randomUUID }),
    net: mock({
      async connect(host, port) {
        let next;
        const socket = {
          host, port, messages: [],
          read: () => new Promise(resolve => { next = resolve; }),
          async send(text) {
            next(Buffer.from(text));
            await new Promise(setImmediate);
          },
          async write(text) {
            assert.ok(text.endsWith("\n"));
            socket.messages.push(JSON.parse(text));
          },
          close() { socket.closed = true; next?.(null); },
        };
        sockets.push(socket);
        return socket;
      },
    }),
    herdr: mock({
      props: () => options,
      checking: () => checking, spaces: () => structuredClone(spaces), terminals: () => structuredClone(native),
      machines: () => machines, window: () => screen,
      focused: () => screen.focus, agents: () => screen.agents,
      hc: async (args) => {
        if (args[0] === "send") {
          sends.push({ terminal: args[1], command: args[2], spaces: structuredClone(spaces) });
          const terminal = native.find(terminal => terminal.address === args[1]);
          if (terminal) terminal.labels = {
            "pbogut.teardown": args[2].match(/'([^']+:\d+:\d+)'(?: |$)/)[1], "pbogut.teardown.state": "running",
          };
          return { code: 0, stdout: "" };
        }
        return { code: 0, stdout: JSON.stringify(coreResults.get(args[1]) ??
          native.find(terminal => terminal.address === args[1])) };
      },
      panes: () => spaces.flatMap(space => space.tabs.filter(tab => tab.terminal)
        .map(tab => ({ tab: tab.id, terminal: tab.terminal }))).concat(extraPanes),
      exec: async (name, args, options) => {
        executions.push([name, [...args], { ...options }]);
        if (name === "/home/test/.scripts/herdr-app-child-worktree" && args[0] === "identity")
          return { code: 0, stdout: JSON.stringify(creation.identity ?? "tax") };
        if (name === "/home/test/.scripts/herdr-app-child-worktree" || name === "/remote/home/.scripts/herdr-app-child-worktree")
          return { code: 0, stdout: JSON.stringify(creation.fork(...args, options.cwd)) };
        if (name === "env") {
          if (args[4] === "--check-clean") {
            if (failures.has("editor")) throw new Error("Editor timed out");
            return creation.editorCheck ?? { code: 0 };
          }
          if (args[3] === "tab.new") {
            const options = JSON.parse(args[4]);
            calls.push(["tab.new", options]);
            if (failures.has(options.name)) return { code: 1, stderr: "tab failed" };
            const id = `new-${++serial}`;
            spaces.find(s => s.id === options.space).tabs.push({
              id, name: options.name, named: !!options.name, panes: 1,
            });
            extraPanes.push({ tab: id, pane: `pane-${serial}`, mod: options.mod });
            creation.beforeReturn?.();
            return { code: 0, stdout: JSON.stringify({ tab: id }) };
          }
          assert.deepEqual([...args.slice(0, 4)], ["HERDR_APP_HOME=/config/herdr-app", "herdr-app", "do", "space.new"]);
          if (failures.has("space.new")) throw new Error("space.new unavailable");
          const options = JSON.parse(args[4]);
          const id = `${options.machine ? `${options.machine}/` : ""}space-${++serial}`;
          calls.push(["space.new", options]);
          operations.push(["space.new", options, id]);
          creation.beforeReturn?.();
          return creation.reply ?? { code: 0, stdout: JSON.stringify({ space: id }), stderr: "" };
        }
        if (name === "bash") return setupChecks.get(`${options.on ?? ""}:${options.cwd}`)
          ?? { code: 75, stdout: `${setupHash}\n`, stderr: "" };
        return { code: 0, stdout: name === "sh" ? "/remote/home\n/remote/app\n" : `${options.cwd}/.bare\n` };
      },
      readTextFile: async (path, { on } = {}) => {
        reads.push(path);
        return files.get(on ? `${on}:${path}` : path) ?? null;
      },
      shared: (key) => persisted.get(key),
      setShared: (key, value) => persisted.set(key, JSON.parse(JSON.stringify(value))),
      appHome: () => "/config/herdr-app", home: () => "/home/test",
      settings: () => ({ zoom: 1 }),
      notify: (args) => calls.push(["notify", args]),
      openOverlay: (args) => overlays.push(JSON.parse(JSON.stringify(args))),
      nextCommand: () => commands.length ? Promise.resolve(commands.shift())
        : new Promise((resolve) => { receive = resolve; }),
      run: (name, args) => {
        if (failures.has(name)) throw new Error(`${name} unavailable`);
        const operation = [name, JSON.parse(JSON.stringify(args ?? {}))];
        calls.push(operation);
        if (!name.startsWith("pbogut-")) operations.push(operation);
      },
    }),
    "./roles.js": new vm.SourceTextModule(await readFile(new URL("roles.js", root), "utf8"), { context }),
    "./project.js": new vm.SourceTextModule(await readFile(new URL("project.js", root), "utf8"), { context }),
    "./definition.js": new vm.SourceTextModule(await readFile(new URL("definition.js", root), "utf8"), { context }),
    "./hints.js": new vm.SourceTextModule(await readFile(new URL("hints.js", root), "utf8"), { context }),
    "./close.js": new vm.SourceTextModule(await readFile(new URL("close.js", root), "utf8"), { context }),
    "./tasks.js": new vm.SourceTextModule(await readFile(new URL("tasks.js", root), "utf8"), { context }),
    "./forks.js": new vm.SourceTextModule(await readFile(new URL("forks.js", root), "utf8"), { context }),
    "./pocket.js": new vm.SourceTextModule(await readFile(new URL("pocket.js", root), "utf8"), { context }),
    "./activity.js": new vm.SourceTextModule(await readFile(new URL("activity.js", root), "utf8"), { context }),
    "./project-state.js": new vm.SourceTextModule(await readFile(new URL("project-state.js", root), "utf8"), { context }),
    "./idle.js": new vm.SourceTextModule(await readFile(new URL("idle.js", root), "utf8"), { context }),
    "./suspend.js": new vm.SourceTextModule(await readFile(new URL("suspend.js", root), "utf8"), { context }),
    "./snooze-state.js": new vm.SourceTextModule(await readFile(new URL("snooze-state.js", root), "utf8"), { context }),
    "./folders.js": new vm.SourceTextModule(await readFile(new URL("folders.js", root), "utf8"), { context }),
  };
  const main = new vm.SourceTextModule(await readFile(new URL("main.js", root), "utf8"), { context });
  await main.link((name) => modules[name]);
  await main.evaluate();
  const sleeps = [];
  const cx = { spawn: (fn) => fn(cx), sleep: ms => new Promise(resolve => sleeps.push({ ms, resolve })), notify: () => {
    // Queued commands take effect before the next native render.
    if (!operations.length) view.render(cx);
  }, timer: { every: (ms, fn) => {
    const timer = { ms, tick: () => fn(cx) };
    intervals.push(timer);
    return { cancel: () => intervals.splice(intervals.indexOf(timer), 1) };
  }, after: (_ms, fn) => {
    timers.push(fn);
    return { cancel: () => timers.splice(timers.indexOf(fn), 1) };
  } } };
  let view = new main.namespace.default();
  view.init({}, cx);
  return {
    cx, sockets, close: () => view.close(),
    calls, spaces, timers, sleeps, intervals, files, reads, overlays, failures, persisted, native, extraPanes, executions, setupChecks, coreResults, sends, creation,
    roles: modules["./roles.js"].namespace,
    snooze: modules["./snooze-state.js"].namespace, machines, screen,
    activity: () => JSON.parse(storage.get("pbogut.projects.activity") ?? "{}"),
    render: () => view.render(cx),
    async confirm() {
      const overlay = overlays.pop();
      assert.equal(overlay?.mod, "confirm");
      await this.command(overlay.props.command.name.replace(/^pbogut-tabs\./, ""));
    },
    restart() {
      view.close();
      view = new main.namespace.default();
      view.init({}, cx);
    },
    async command(value) {
      if (receive) {
        const resolve = receive;
        receive = null;
        resolve(value);
      } else commands.push(value);
      await new Promise(setImmediate);
    },
    flush() {
      while (operations.length) {
        for (const [name, args, created] of operations.splice(0)) {
          if (name === "space.new") {
            if (args.focus !== false) spaces.forEach((space) => { space.active = false; });
            const id = created;
            spaces.push({ id, folder: args.folder, name: args.name, machine: args.machine || null, active: args.focus !== false,
              tabs: [{ id: `${id}-initial`, name: "1", named: false, panes: 1, active: true }] });
          } else if (name === "space.select") {
            spaces.forEach((space) => { space.active = space.id === args.id; });
          } else if (name === "space.close") {
            const index = spaces.findIndex(space => space.id === args.id);
            if (index >= 0) spaces.splice(index, 1);
          } else if (name === "tab.new") {
            if (failures.has(args.name)) continue;
            const tab = { id: `new-${++serial}`, name: args.name, named: true, panes: 1 };
            if (args.name === "setup" || args.name === "teardown") {
              tab.terminal = `terminal-${serial}`;
              native.push({ address: tab.terminal, labels: args.name === "teardown" ? {} : {
                [`pbogut.${args.name}`]: args.argv.at(-1), "pbogut.setup.hash": setupHash,
                [`pbogut.${args.name}.state`]: "running",
              } });
            }
            spaces.find((space) => space.id === args.space).tabs.push(tab);
            creation.tabOpened?.(args);
          } else {
            const space = spaces.find((space) => space.tabs.some((tab) => tab.id === args.id));
            const index = space.tabs.findIndex((tab) => tab.id === args.id);
            if (name === "tab.move") space.tabs.splice(args.index - 1, 0, ...space.tabs.splice(index, 1));
            if (name === "tab.rename") space.tabs[index].name = args.name;
            if (name === "tab.close") {
              const [closed] = space.tabs.splice(index, 1);
              // Herdr selects a surviving tab locally, even in a background project.
              if (closed.active && space.tabs.length) {
                const next = space.tabs[Math.min(index, space.tabs.length - 1)];
                next.active = true;
                space.selected = next.id;
              }
            }
            if (name === "tab.select") {
              spaces.forEach((candidate) => { candidate.active = candidate === space; });
              space.tabs.forEach(tab => { tab.active = tab.id === args.id; });
              space.selected = args.id;
            }
          }
        }
        view.render(cx);
      }
    },
  };
}

test("Pocket sends only resolved live rows and pane addresses after each independent handshake", async () => {
  const app = await fixture(false, undefined, true, { pocketTokenPath: "/token" });
  const { spaces, persisted, sockets, machines, extraPanes } = app;
  const row = { folder: "personal", branch: "main", color: "#abc", ahead: 1, behind: 0,
    projectId: "group", canCreateChild: true, worktreeTip: "private details" };
  persisted.set("pbogut.spaces.rows", [
    { ...row, id: "desk/a", name: "Łódź", parentSpaceId: "desk/b", childName: "tax",
      projectGit: { branch: "main--tax", ahead: 4, behind: 3 }, worktreeProgress: "Working" },
    { ...row, id: "one", name: "Home", folder: "snoozed" },
    { ...row, id: "gone", name: "Closed" },
    { ...row, id: "old/a", name: "Disconnected" },
  ]);
  spaces.push({ id: "desk/a", machine: "desk", tabs: [
    { id: "desk/tab", name: "oc-3", terminal: "desk/t", argv: ["sensitive"] },
    { id: "desk/mod", name: "Other" },
  ] }, { id: "old/a", machine: "old", tabs: [] });
  machines.push({ name: "desk", layout: "ready" }, { name: "old", layout: "loading" });
  extraPanes.push({ tab: "desk/tab", terminal: "desk/t2", cwd: "/private" });
  persisted.set("pbogut.spaces.suspended", { one: { tabs: [{ argv: ["secret"] }] } });
  await new Promise(setImmediate);
  assert.deepEqual(sockets.map(s => [s.host, s.port]), [["127.0.0.1", 47654], ["127.0.0.1", 47655]]);
  const [prod, dev] = sockets;
  await prod.send('{"type":"rea');
  for (const socket of sockets) assert.deepEqual(socket.messages, [{ type: "hello", version: 1, token: "test-token" }]);
  await prod.send('dy"}\n');
  const initial = prod.messages[1];
  assert.deepEqual(initial, { type: "spaces", spaces: [
    { id: "desk/a", machine: "desk", name: "Łódź", folder: "personal", branch: "main--tax", color: "#abc",
      projectId: "one", parentSpaceId: "desk/b", childName: "tax", ahead: 4, behind: 3, suspended: false,
      snoozed: false, progress: "Working", canCreateChild: true, tabs: [
        { id: "desk/tab", name: "oc-3", terminals: ["desk/t", "desk/t2"] },
        { id: "desk/mod", name: "Other", terminals: [] },
      ] },
    { id: "one", machine: null, name: "Home", folder: "snoozed", branch: "main", color: "#abc",
      projectId: "one", parentSpaceId: null, childName: null, ahead: 1, behind: 0, suspended: true,
      snoozed: true, canCreateChild: false, tabs: [{ id: "original", name: "1", terminals: [] }] },
  ] });
  await dev.send('{"type":"ready"}\n');
  assert.deepEqual(dev.messages[1], initial);
  app.render();
  assert.equal(prod.messages.length, 2);
  prod.close();
  await new Promise(setImmediate);
  machines[1].layout = "unavailable";
  app.render();
  assert.deepEqual(dev.messages.at(-1).spaces, initial.spaces.slice(1));
  app.files.set("/token", "new-token");
  app.timers.pop()(app.cx);
  await new Promise(setImmediate);
  assert.equal(sockets[2].messages[0].token, "new-token");
  await sockets[2].send('{"type":"ready"}\n');
  assert.deepEqual(sockets[2].messages[1], dev.messages.at(-1));
  app.close();
  await new Promise(setImmediate);
  assert.ok(sockets.every(s => s.closed));
  assert.deepEqual(app.timers, []);
});

test("Pocket disabled, checking and missing tokens never connect", async () => {
  for (const app of [await fixture(), await fixture(true, undefined, true, {})]) {
    app.render();
    await new Promise(setImmediate);
    assert.deepEqual(app.sockets, []);
    assert.deepEqual(app.reads, []);
    assert.deepEqual(app.timers, []);
    app.close();
  }
  const missing = await fixture(false, undefined, true, {});
  await new Promise(setImmediate);
  assert.deepEqual(missing.reads, Array(2).fill("/home/test/.local/state/opencode-pocket/plugin-token"));
  assert.deepEqual(missing.sockets, []);
  missing.close();
});

async function pocket() {
  const app = await fixture(false, undefined, true, { pocketTokenPath: "/token", pocketPorts: [12345, 12346] });
  await new Promise(setImmediate);
  for (const socket of app.sockets) await socket.send('{"type":"ready"}\n');
  let serial = 0;
  app.request = async (action, args = {}, socket = app.sockets[0]) => {
    const id = String(++serial);
    await socket.send(JSON.stringify({ type: "request", id, action, spaceId: "one", ...args }) + "\n");
    const reply = socket.messages.find(m => m.id === id);
    assert.equal(reply?.type, "result", action);
    return reply;
  };
  return app;
}

test("Pocket coalesces queued slots, preserves focus, and rejects commands and stale targets", async () => {
  const app = await pocket();
  const socket = app.sockets[0];
  assert.equal(socket.port, 12345);
  const request = { type: "request", action: "open", spaceId: "one", slot: "oc-37" };
  await socket.send([1, 2].map(n => JSON.stringify({ ...request, id: String(n + 50) }) + "\n").join(""));
  assert.deepEqual(socket.messages.slice(-2).map(m => m.result), Array(2).fill({ spaceId: "one", slot: "oc-37" }));
  app.flush();
  assert.deepEqual((await app.request("open", { slot: "oc-37" })).result, { spaceId: "one", slot: "oc-37" });
  assert.equal(creations(app).length, 1);
  assert.equal(creations(app)[0].focus, false);
  assert.deepEqual(creations(app)[0].argv.slice(-3), ["herdr-app-opencode", "--start", "oc-37"]);
  for (const slot of ["shell", "oc-0", "oc-01", "oc-9007199254740992", "oc-1@two", ["oc-1"], "opencode"])
    assert.match((await app.request("open", { slot })).error, /numbered/);
  assert.match((await app.request("exec", { command: "ignored" })).error, /Unknown/);
  assert.match((await app.request("open", { spaceId: "gone", slot: "oc-1" })).error, /available/);
  app.spaces[1].machine = "vps";
  app.spaces[1].id = "vps/two";
  assert.match((await app.request("open", { spaceId: "vps/two", slot: "oc-3" })).error, /available/);
  app.machines.push({ name: "vps", layout: "ready" });
  assert.deepEqual((await app.request("open", { spaceId: "vps/two", slot: "oc-3" })).result,
    { spaceId: "vps/two", slot: "oc-3" });
  app.flush();
  assert.ok(creations(app).at(-1).argv.includes("HERDR_APP_SPACE_ID=two"));
  app.failures.add("tab.new");
  assert.match((await app.request("open", { slot: "oc-2" })).error, /could not open/);
  assert.ok(app.calls.every(([name]) => !name.endsWith(".select")));
});

test("Pocket waits for suspension data when the layout arrives first", async () => {
  const app = await pocket();
  app.persisted.set("pbogut.spaces.rows", [{ id: "one", name: "Home", folder: "personal" }]);
  app.failures.add("sync:local");
  app.render();
  assert.deepEqual(app.sockets[0].messages.at(-1).spaces, []);
  assert.match((await app.request("wake")).error, /available/);
  assert.match((await app.request("open", { slot: "oc-3" })).error, /available/);
  assert.equal(creations(app).length, 0);
  app.snooze.saveSuspension("one", { tab: "original", machine: null });
  app.failures.clear();
  app.render();
  assert.equal(app.sockets[0].messages.at(-1).spaces[0].suspended, true);
});

test("Pocket never executes a request before ready or replies to an old connection", async () => {
  const app = await fixture(false, undefined, true, { pocketTokenPath: "/token", pocketPorts: [12345] });
  await new Promise(setImmediate);
  const socket = app.sockets[0];
  await socket.send('{"type":"request","id":"early","spaceId":"one","action":"open","slot":"oc-3"}\n');
  assert.equal(socket.closed, true);
  assert.equal(socket.messages.length, 1);
  assert.equal(creations(app).length, 0);
  app.timers.pop()(app.cx);
  await new Promise(setImmediate);
  const next = app.sockets[1];
  await next.send('{"type":"ready"}\n{"type":"request","id":"late","spaceId":"one","action":"open","slot":"oc-2"}\n');
  assert.deepEqual(next.messages.map(m => m.type), ["hello", "spaces", "result"]);
  assert.equal(next.messages.at(-1).id, "late");
  assert.equal(socket.messages.length, 1);
  app.close();
});

test("Pocket wake restores an active space without scheduling a desktop tab selection", async () => {
  const app = await pocket();
  app.spaces[0].tabs[0].active = true;
  await app.command(suspendCommand(app));
  await settle(app);
  assert.match((await app.request("open", { slot: "oc-2" })).error, /Wake/);
  assert.deepEqual((await app.request("wake")).result, { spaceId: "one" });
  await settle(app);
  assert.equal(app.snooze.suspended().one, undefined);
  assert.deepEqual((await app.request("wake")).result, { spaceId: "one" });
  assert.ok(app.calls.every(([name]) => !name.endsWith(".select")));
  assert.ok(creations(app).every(tab => tab.focus === false));
});

async function pocketFork() {
  const app = await pocket();
  const parent = { folder: "/project one", prefix: "/feature--", identity: "parent", branch: "feature",
    commonDir: "/.bare", head: "parent-head" };
  const pending = { id: "uuid", name: "tax", folder: "/feature--tax", branch: "feature--tax",
    parentIdentity: parent.identity, parentBranch: parent.branch, parentFolder: parent.folder,
    commonDir: parent.commonDir, baseCommit: "base" };
  const child = { ...pending, identity: "child", head: "child-head", parentSpace: "one", parentProject: parent.folder };
  app.creation.fork = (action, input) => {
    if (action === "inspect") return input === child.folder ? child : parent;
    if (action === "prepare") return pending;
    assert.equal(action, "create");
    const request = JSON.parse(input);
    assert.equal(request.name, "tax");
    assert.deepEqual(request.parent, parent);
    return child;
  };
  app.preview = async () => (await app.request("preview", { name: "tax" })).result;
  return { app, child, pending };
}

test("Pocket keeps previews local to one connection, parent, reservation and confirmation", async () => {
  const { app, pending, child } = await pocketFork();
  for (const name of ["", "a/b", "-task", "bad name", "../x", ["tax"]])
    assert.match((await app.request("preview", { name })).error, /letter/);
  const preview = await app.preview();
  assert.deepEqual(preview, { previewId: preview.previewId, branch: child.branch, folder: child.folder,
    head: "parent-head", mode: "create" });
  assert.equal(app.creation.pendingForks, undefined);
  const confirmation = { previewId: preview.previewId, openCode: true };
  assert.match((await app.request("create", { ...confirmation, spaceId: "two" })).error, /Preview/);
  assert.match((await app.request("create", confirmation, app.sockets[1])).error, /Preview/);
  assert.match((await app.request("create", { ...confirmation, openCode: "true" })).error, /Specify/);
  app.creation.pendingForks = { [pending.folder]: pending };
  assert.match((await app.request("create", confirmation)).error, /changed/);
  const retry = await app.preview();
  assert.equal(retry.mode, "retry");
  assert.equal(retry.head, "base");
  app.creation.pendingForks = {};
  app.persisted.set("pbogut.projects.forks", { uuid: child });
  assert.match((await app.request("create", { previewId: retry.previewId, openCode: false })).error, /changed/);
  const reopen = await app.preview();
  assert.equal(reopen.mode, "open");
  assert.equal(reopen.head, "child-head");
  app.screen.now += 300_000;
  assert.match((await app.request("create", { previewId: reopen.previewId, openCode: false })).error, /Preview/);
  assert.equal(app.calls.length, 0);
  app.failures.add("space.new");
  const fresh = await app.preview();
  assert.match((await app.request("create", { previewId: fresh.previewId, openCode: false })).error, /create the child space/);
});

test("Pocket consumes an attempted confirmation even when the parent is asleep", async () => {
  const { app } = await pocketFork();
  const { previewId } = await app.preview();
  const confirm = { previewId, openCode: true };
  app.snooze.saveSuspension("one", { tab: "sleep" });
  assert.match((await app.request("create", confirm)).error, /Wake/);
  app.snooze.saveSuspension("one", null);
  assert.match((await app.request("create", confirm)).error, /Preview/);
  app.creation.fork = () => { throw new Error("Command failed: git ... sensitive input"); };
  const reply = await app.request("preview", { name: "test" });
  assert.match(reply.error, /could not complete/);
  assert.doesNotMatch(reply.error, /git|sensitive/);
});

test("Pocket rechecks queued tabs and reports later suspension on the desktop", async () => {
  const { app, child } = await pocketFork();
  const { previewId } = await app.preview();
  app.spaces[1].folder = child.folder;
  await app.request("open", { slot: "oc-3" });
  await app.request("open", { slot: "oc-4", spaceId: "two" });
  const queued = await app.request("create", { previewId, openCode: true });
  assert.equal(queued.result.branch, child.branch);
  app.snooze.saveSuspension("two", { tab: "other", machine: null });
  await settle(app);
  assert.deepEqual(creations(app).map(t => t.name), ["oc-3"]);
  assert.deepEqual(app.calls.filter(([name]) => name === "notify").map(([, o]) => o.title),
    ["Could not open oc-4", "Could not open child"]);
});

test("Pocket returns the exact child ID and runs oc-1 only after setup succeeds", async () => {
  for (const success of [true, false]) {
    const { app, child } = await pocketFork();
    app.files.set(`${child.folder}/herdr-project.json`, withSetup());
    const { previewId } = await app.preview();
    const request = { previewId, openCode: true, name: "ignored", parent: {}, folder: "/ignored" };
    const { result } = await app.request("create", request);
    assert.deepEqual(result, { spaceId: "space-1", slot: "oc-1" });
    assert.match((await app.request("create", request)).error, /Preview/);
    app.flush();
    const space = app.spaces.find(s => s.id === result.spaceId);
    assert.equal(space.folder, child.folder);
    assert.equal(space.active, false);
    // The user can visit the child while its setup check is in flight.
    app.spaces[0].active = false;
    space.active = true;
    await settle(app);
    assert.deepEqual(space.tabs.map(t => t.name), ["1", "setup"]);
    space.active = false;
    app.spaces[0].active = true;
    setupResult(app, space, success ? "success" : "failed");
    assert.deepEqual(space.tabs.map(t => t.name), success ? ["shell", "dev", "oc-1", "1"] : ["1", "setup"]);
    assert.equal(space.tabs.find(t => t.active).id, `${space.id}-initial`);
    assert.ok(app.calls.every(([name]) => !name.endsWith(".select")));
    assert.deepEqual(app.overlays, []);
  }
});

test("Pocket reports a suspended child while the configured layout is opening", async () => {
  const { app, child } = await pocketFork();
  app.files.set(`${child.folder}/herdr-project.json`, '{"tabs":["shell"]}');
  const { previewId } = await app.preview();
  const { result } = await app.request("create", { previewId, openCode: true });
  app.creation.tabOpened = () =>
    app.snooze.saveSuspension(result.spaceId, { tab: `${result.spaceId}-initial`, machine: null });
  await settle(app);
  assert.deepEqual(creations(app).map(t => t.name), ["shell"]);
  assert.deepEqual(app.calls.filter(([name]) => name === "notify").map(([, o]) => o.title),
    ["Could not open oc-1"]);
});

test("Pocket checks reconnects and competing child claims before a queued project can launch", async () => {
  for (const problem of ["sync:local", "claim:two"]) {
    const { app, child } = await pocketFork();
    app.files.set(`${child.folder}/herdr-project.json`, withSetup());
    if (problem === "claim:two") app.spaces[1].folder = child.folder;
    const { previewId } = await app.preview();
    await app.request("open", { slot: "oc-3" });
    const queued = await app.request("create", { previewId, openCode: true });
    assert.equal(queued.result.branch, child.branch);
    app.failures.add(problem);
    await settle(app);
    assert.equal(app.calls.some(([name]) => name === "space.new"), false);
    assert.equal(app.executions.some(([name]) => name === "bash"), false);
    assert.ok(app.calls.some(([name, o]) => name === "notify" && o.title === "Could not open child"));
  }
});

test("Pocket returns the branch while a different tab holds the queue", async () => {
  const { app, child } = await pocketFork();
  app.files.set(`${child.folder}/herdr-project.json`, '{"tabs":["shell"]}');
  const { previewId } = await app.preview();
  await app.request("open", { slot: "oc-9" });
  assert.deepEqual((await app.request("create", { previewId, openCode: false })).result,
    { branch: child.branch, slot: null });
  await settle(app);
  assert.deepEqual(app.spaces.find(s => s.folder === child.folder).tabs.map(t => t.name), ["shell"]);
  assert.ok(app.spaces[0].active);
});

test("brief visits, repeated renders and background output do not refresh project activity", async () => {
  const app = await fixture(false, [{ id: "dev", name: "dev", active: true, named: true }]);
  const { spaces: [one, two], screen } = app;
  const start = screen.now;
  assert.deepEqual(app.activity().one, { machine: null, lastUsed: start, reason: "first-seen" });
  screen.now += 29999;
  one.tabs[0].changed_at = screen.now;
  app.render();
  one.active = false;
  two.active = true;
  app.render();
  screen.now += 800;
  screen.active = false;
  app.render();
  screen.now += 3600000;
  app.render();
  assert.equal(screen.writes, 1);
  assert.equal(app.activity().one.lastUsed, start);
  assert.equal(app.activity().two.lastUsed, start);
  assert.deepEqual(app.timers, []);
  assert.deepEqual(app.executions, []);
  screen.active = true;
  app.render();
  screen.now += 30000;
  screen.active = false;
  app.render();
  assert.deepEqual(app.activity().two, { machine: null, lastUsed: screen.now, reason: "focus" });
  assert.equal(screen.writes, 2);
  const before = app.activity();
  screen.now += 3600000;
  app.restart();
  assert.deepEqual(app.activity(), before);
});

test("only changes within a focused project count as tab or pane activity", async () => {
  const app = await fixture(false, [{ id: "a", active: true }, { id: "b" }]);
  const { spaces: [one, two], screen } = app;
  screen.now++;
  screen.focus = { space: "one", tab: "a", pane: "p1" };
  app.render();
  assert.equal(screen.writes, 1);
  screen.focus.pane = "p2";
  app.render();
  assert.equal(app.activity().one.reason, "pane");
  screen.now++;
  one.tabs.forEach(tab => { tab.active = tab.id === "b"; });
  screen.focus = { space: "one", tab: "b", pane: "p3" };
  app.render();
  assert.equal(app.activity().one.reason, "tab");
  assert.equal(app.activity().one.lastUsed, screen.now);
  screen.now++;
  one.active = false;
  two.active = true;
  two.tabs[0].active = true;
  screen.focus = { space: "two", tab: "other", pane: "p4" };
  app.render();
  screen.active = false;
  screen.focus.pane = "p5";
  app.render();
  assert.equal(app.activity().two.reason, "first-seen");
  assert.equal(screen.writes, 3);
});

test("each agent starting work counts once even when another agent masks its status", async () => {
  const app = await fixture();
  const { screen } = app;
  screen.now += 1000;
  screen.agents.push({ address: "t1", space: "two", status: "blocked" });
  app.render();
  assert.equal(screen.writes, 1);
  screen.agents.push({ address: "t2", space: "two", status: "working", since: screen.now });
  app.render();
  const first = app.activity().two.lastUsed;
  assert.equal(first, screen.now);
  assert.equal(app.activity().two.reason, "agent");
  screen.now += 1000;
  app.render();
  app.restart();
  screen.agents[1].status = "done";
  app.render();
  screen.agents[1].status = "idle";
  app.render();
  assert.equal(app.activity().two.lastUsed, first);
  assert.equal(screen.writes, 2);
  screen.agents.push({ address: "t3", space: "two", status: "working", since: null });
  app.render();
  screen.now += 1000;
  app.render();
  assert.equal(screen.writes, 3);
});

test("activity survives an offline layout, drops closed spaces and ignores ordinary spaces", async () => {
  const app = await fixture(false, undefined, false);
  assert.equal(app.screen.writes, 0);
  const remote = { name: "server", layout: "ready" };
  app.machines.push(remote);
  const project = { id: "server/one", machine: "server", folder: "/project one", tabs: [] };
  app.persisted.set("pbogut.projects.spaces", { [project.id]: true });
  app.spaces.push(project);
  app.render();
  const first = app.screen.now;
  assert.deepEqual(app.activity(), {
    [project.id]: { machine: "server", lastUsed: first, reason: "first-seen" },
  });
  remote.layout = "unavailable";
  app.spaces.pop();
  app.screen.now += 3600000;
  app.restart();
  assert.equal(app.activity()[project.id].lastUsed, first);
  remote.layout = "ready";
  app.spaces.push(project);
  app.render();
  assert.equal(app.activity()[project.id].lastUsed, first);
  app.spaces.pop();
  app.render();
  assert.deepEqual(app.activity(), {});
});

test("closing the app ends a long focused visit even without another render", async () => {
  const app = await fixture();
  app.screen.now += 30000;
  app.restart();
  assert.equal(app.activity().one.lastUsed, app.screen.now);
  assert.equal(app.activity().one.reason, "focus");
  assert.equal(app.activity().two.reason, "first-seen");
});

test("an existing role only focuses its tab in the requested space", async () => {
  const app = await fixture();
  await app.command("shell@two");
  assert.deepEqual(app.calls, [["tab.select", { id: "other" }]]);
});

test("last follows external selection per space, toggles and skips closed tabs", async () => {
  const app = await fixture(false, ["a", "b", "c"].map(id => ({ id, active: id === "a" })));
  const [one, two] = app.spaces;
  const select = (id) => one.tabs.forEach(tab => { tab.active = tab.id === id; });
  const toggle = async () => { await app.command("last"); app.flush(); };
  await toggle();
  assert.deepEqual(app.calls, []);
  select("b");
  app.render();
  select("c");
  await toggle(); // The command can arrive before the next render.
  assert.equal(one.selected, "b");
  one.active = false;
  two.active = true;
  two.tabs[0].active = true;
  app.render();
  app.calls.length = 0;
  await toggle();
  assert.deepEqual(app.calls, []);
  one.active = true;
  two.active = false;
  await toggle();
  assert.equal(one.selected, "c");
  one.tabs = one.tabs.filter(tab => tab.id !== "b");
  await toggle();
  assert.equal(one.selected, "a");
});

test("last-oc recalls a visited tab in this space while any of its panes runs OpenCode", async () => {
  const app = await fixture(false, ["shell", "oc-2", "oc-10", "scratch"].map(name =>
    ({ id: name, name, named: name !== "scratch", active: name === "shell" })));
  const [space, other] = app.spaces;
  const opencode = { key: "opencode" };
  const slotPane = { tab: "oc-10", program: opencode };
  app.extraPanes.push({ tab: "oc-2", program: opencode }, slotPane,
    { tab: "scratch", program: { key: "zsh" } }, { tab: "scratch", program: opencode });
  const visit = (id) => {
    space.tabs.forEach(tab => { tab.active = tab.id === id; });
    app.render();
  };
  const recall = async () => {
    app.calls.length = 0;
    await app.command("last-oc");
    app.flush();
    return app.calls;
  };
  assert.deepEqual(await recall(), []);
  visit("oc-2");
  visit("scratch");
  visit("oc-10");
  visit("shell");
  assert.deepEqual(await recall(), [["tab.select", { id: "oc-10" }]]);
  assert.deepEqual(await recall(), []);
  visit("shell");
  slotPane.program = { key: "zsh" };
  assert.deepEqual(await recall(), [["tab.select", { id: "scratch" }]]);
  visit("shell");
  space.active = false;
  other.active = true;
  other.tabs[0].active = true;
  assert.deepEqual(await recall(), []);
  space.active = true;
  other.active = false;
  space.tabs = space.tabs.filter(tab => tab.id !== "scratch");
  assert.deepEqual(await recall(), [["tab.select", { id: "oc-2" }]]);
});

test("loading the mod restores fixed order without changing existing tabs or selection", async () => {
  const tabs = ["oc-10", "shell", "nvim", "oc-2"].map(name => ({ id: name, name, named: true }));
  const app = await fixture(false, tabs);
  app.spaces[0].selected = "oc-10";
  app.flush();
  assert.deepEqual(app.spaces[0].tabs.map(tab => tab.name), ["nvim", "shell", "oc-2", "oc-10"]);
  assert.equal(app.spaces[0].selected, "oc-10");
  assert.ok(app.calls.every(([name]) => name === "tab.move"));
});

test("switching to a named tab preserves manual order until a new tab appears in that space", async () => {
  const app = await fixture(false, ["nvim", "git"].map(name => ({ id: name, name, named: true })));
  const [space, other] = app.spaces;
  space.tabs.reverse();
  app.render();
  await app.command("git");
  app.flush();
  assert.deepEqual(app.calls, [["tab.select", { id: "git" }]]);

  other.tabs.unshift({ id: "other-shell", named: false });
  app.render();
  app.flush();
  assert.deepEqual(other.tabs.map(tab => tab.id), ["other", "other-shell"]);
  assert.deepEqual(space.tabs.map(tab => tab.id), ["git", "nvim"]);

  space.tabs.splice(1, 0, { id: "plain", named: false });
  space.selected = "plain";
  app.render();
  app.flush();
  assert.deepEqual(space.tabs.map(tab => tab.id), ["nvim", "git", "plain"]);
  assert.equal(space.selected, "plain");
});

test("rapid repeated requests create one tab and preserve the original terminal", async () => {
  const app = await fixture();
  for (let i = 0; i < 20; i++) await app.command("shell");
  assert.deepEqual(app.calls, [["tab.new", { name: "shell", space: "one", folder: "/project one", focus: false }]]);
  app.flush();
  assert.deepEqual(app.spaces[0].tabs.map((tab) => tab.name), ["shell", "1"]);
  assert.equal(app.spaces[0].tabs[1].id, "original");
  await app.command("shell");
  assert.equal(app.calls.filter(([name]) => name === "tab.new").length, 1);
});

test("creation is serialized and OpenCode slots sort numerically", async () => {
  const app = await fixture();
  for (const role of ["oc-10", "oc-2", "nvim"]) await app.command(role);
  assert.equal(app.calls.length, 1);
  app.flush();
  assert.deepEqual(app.spaces[0].tabs.map((tab) => tab.name), ["nvim", "oc-2", "oc-10", "1"]);
  const editor = app.calls.find(([name, args]) => name === "tab.new" && args.name === "nvim")[1];
  assert.equal(editor.folder, "/project one");
  assert.deepEqual(editor.argv, ["exec", "env", "HERDR_APP_HOME=/config/herdr-app", "HERDR_APP_SPACE_ID=one",
    "herdr-app-tab", "--start", "nvim", "herdr-app-vim", "--start"]);
  const opencode = app.calls.find(([name, args]) => name === "tab.new" && args.name === "oc-2")[1];
  assert.deepEqual(opencode.argv, ["exec", "env", "HERDR_APP_HOME=/config/herdr-app", "HERDR_APP_SPACE_ID=one",
    "herdr-app-opencode", "--start", "oc-2"]);
});

test("a space switch during creation does not redirect the new tab or steal focus", async () => {
  const app = await fixture();
  app.spaces[0].tabs.push({ id: "editor", name: "nvim", named: true });
  await app.command("shell");
  await app.command("nvim");
  app.spaces[0].active = false;
  app.spaces[1].active = true;
  app.flush();
  assert.equal(app.spaces[1].active, true);
  assert.equal(app.spaces[1].tabs.length, 1);
  assert.ok(app.calls.every(([name]) => name !== "tab.select"));
});

test("the opencode alias reuses its existing tab", async () => {
  const app = await fixture();
  app.spaces[0].tabs.push({ id: "old-agent", name: "opencode", named: true });
  await app.command("oc-1");
  app.flush();
  assert.deepEqual(app.spaces[0].tabs.map(tab => tab.name), ["oc-1", "1"]);
  assert.equal(app.spaces[0].selected, "old-agent");
  assert.ok(app.calls.every(([name]) => ["tab.rename", "tab.move", "tab.select"].includes(name)));
});

test("unknown roles, stale spaces and check mode never create tabs", async () => {
  const app = await fixture();
  for (const command of ["1", "oc-0", "oc-01", "unknown", "shell@missing", "shell@one@two"]) await app.command(command);
  assert.deepEqual(app.calls, []);
  const check = await fixture(true);
  await check.command("nvim");
  assert.deepEqual(check.calls, []);
});

test("project task picker ignores ordinary spaces and reports empty or invalid definitions", async () => {
  const ordinary = await fixture(false, [], false);
  await ordinary.command("tasks");
  assert.deepEqual(ordinary.reads, []);
  assert.ok(ordinary.calls.some(([name, o]) => name === "notify" && /open a project/i.test(o.body)));
  const app = await fixture();
  await app.command("tasks");
  assert.ok(app.calls.some(([name, o]) => name === "notify" && /no tasks/i.test(o.body)));
  app.files.set("/project one/herdr-project.json", '{"tasks":"make test"}');
  await app.command("tasks");
  assert.ok(app.calls.some(([name, o]) => name === "notify" && o.body.includes("/project one/herdr-project.json")));
  assert.equal(app.overlays.length, 0);
});

const projectCommand = (project) => `project@${encodeURIComponent(JSON.stringify(project))}`;

test("a competing reservation between preview and save prevents starting Git", async () => {
  const app = await fixture();
  const parent = { folder: "/project one", prefix: "/feature--", identity: "parent", branch: "feature" };
  const proposal = { id: "local", folder: "/feature--tax", name: "tax" };
  const winner = { ...proposal, id: "other" };
  const actions = [];
  app.creation.fork = action => {
    actions.push(action);
    app.creation.pendingForks = { [winner.folder]: winner };
    return proposal;
  };
  const request = { space: "one", machine: null, parent, name: "tax" };
  await app.command(`create-child-worktree@${encodeURIComponent(JSON.stringify(request))}`);
  assert.deepEqual(actions, ["prepare"]);
  assert.match(app.calls.at(-1)[1].body, /child worktree list changed/);
  assert.deepEqual(app.creation.pendingForks[winner.folder], winner);
});

test("roll up all children confirms the selected remote parent and rejects stale previews", async () => {
  const app = await fixture();
  const selected = app.spaces[1];
  Object.assign(selected, { id: "desk/two", machine: "desk" });
  app.persisted.set("pbogut.projects.spaces", { one: true, "desk/two": true });
  const preview = { branch: "cart", count: 3, folder: selected.folder, space: "two", digest: "old" };
  app.creation.fork = (action, input, folder) => {
    assert.equal(action, "check-roll-up-all");
    assert.deepEqual(JSON.parse(input), { space: "two" });
    assert.equal(folder, selected.folder);
    return preview;
  };
  await app.command("child-roll-up-all@desk/two");
  assert.match(app.overlays.at(-1).props.detail, /3 worktrees under cart.*\n.*Archive.*nested/);
  preview.digest = "new";
  await app.confirm();
  assert.match(app.calls.at(-1)[1].body, /Confirm again/);
  assert.ok(!app.calls.some(([name]) => name === "tab.new"));
  await app.command("child-roll-up-all@desk/two");
  await app.confirm();
  const [name, tab] = app.calls.at(-1);
  assert.equal(name, "tab.new");
  assert.equal(tab.space, "desk/two");
  assert.equal(tab.focus, false);
  assert.equal(tab.folder, selected.folder);
  assert.deepEqual(tab.argv.slice(-3, -1), ["/remote/home/.scripts/herdr-app-opencode", "--roll-up-all"]);
  assert.deepEqual(JSON.parse(tab.argv.at(-1)), preview);
});

test("child worktree actions bind the selected project, parent and interrupted operation", async () => {
  const app = await fixture();
  const fork = { id: "uuid", space: "two", parentSpace: "one", folder: "/project two",
    parentBranch: "cart", branch: "cart--tax", name: "tax" };
  const save = () => app.persisted.set("pbogut.projects.forks", { uuid: fork });
  save();
  await app.command("child-update");
  assert.match(app.calls.at(-1)[1].body, /Select a child/);
  await app.command("child-compare@two");
  assert.equal(app.calls.at(-1)[1].argv.at(-1), "--compare-child");
  await app.command("child-update@two");
  const tab = app.calls.at(-1)[1];
  assert.equal(tab.space, "two");
  assert.equal(tab.focus, false);
  assert.equal(tab.folder, fork.folder);
  assert.deepEqual(JSON.parse(tab.argv.at(-1)), { child: "uuid", parent: "cart", action: "update" });
  fork.integration = { state: "sent", owner: "t1", session: "ses_previous", tab: "other" };
  app.native.push({ state: "live", address: "t1", foreground: { pid: 7 },
    labels: { "herdr.tab": "other", "pbogut.oc.session": "ses_previous", "pbogut.oc.session-pid": "7" } });
  save();
  await app.command("child-update@two");
  assert.match(app.calls.at(-1)[1].body, /integration tab is open/);
  app.native[0].foreground.pid = 8; // Only a shell remains in the previous split.
  await app.command("child-roll-up@two");
  assert.match(app.overlays.at(-1).props.detail, /cart--tax → cart/);
  await app.confirm();
  assert.equal(JSON.parse(app.calls.at(-1)[1].argv.at(-1)).action, "roll-up");
  fork.operation = { action: "roll-up", id: "first" };
  save();
  await app.command("child-update@two");
  assert.match(app.calls.at(-1)[1].body, /Resume or Abort/);
  await app.command("child-resume@two");
  await app.confirm();
  assert.equal(JSON.parse(app.calls.at(-1)[1].argv.at(-1)).operation, "first");
  await app.command("child-abort@two");
  fork.operation.id = "second";
  save();
  await app.confirm();
  assert.match(app.calls.at(-1)[1].body, /operation changed/);
  app.creation.fork = (action, input, folder) => {
    assert.equal(folder, fork.folder);
    assert.equal(action, "abort");
    assert.deepEqual(JSON.parse(input), { operation: "second" });
    return { state: "aborted" };
  };
  await app.command("child-abort@two");
  await app.confirm();
  assert.match(app.calls.at(-1)[1].title, /aborted/);
  fork.operation = { action: "roll-up", id: "third", parentStash: { oid: "stash" } };
  save();
  await app.command("child-abort@two");
  assert.match(app.calls.at(-1)[1].body, /restoring parent/);
  await app.command("child-resume@two");
  assert.equal(app.overlays.at(-1).props.title, "Restore parent changes");
  await app.confirm();
  assert.equal(JSON.parse(app.calls.at(-1)[1].argv.at(-1)).operation, "third");
});

test("pending children block the parent actions and archived checkouts require an explicit reopen", async () => {
  const app = await fixture();
  const fork = { id: "uuid", space: "two", parentSpace: "one", folder: "/project two",
    parentBranch: "cart", branch: "cart--tax", name: "tax", identity: "child" };
  const save = () => app.persisted.set("pbogut.projects.forks", { uuid: fork });
  save();
  app.creation.pendingForks = { "/cart--tax--new": { parentIdentity: "child", branch: "cart--tax--new" } };
  for (const command of ["child-update", "child-roll-up", "child-archive"]) {
    await app.command(`${command}@two`);
    assert.match(app.calls.at(-1)[1].body, /cart--tax--new \(pending\)/);
    assert.equal(app.overlays.length, 0);
  }
  await app.command("child-compare@two");
  assert.equal(app.calls.at(-1)[1].argv.at(-1), "--compare-child");
  app.creation.pendingForks = {};
  const seen = [];
  app.creation.fork = (action, input, cwd) => {
    seen.push(action);
    assert.deepEqual(JSON.parse(input), { child: fork.id });
    assert.equal(cwd, fork.folder);
    return { state: action === "archive" ? "archived" : "reopened" };
  };
  await app.command("child-archive@two");
  assert.match(app.overlays.at(-1).props.title, /Archive tax/);
  await app.confirm();
  fork.archived = { childTip: "tip", parentTip: "tip" };
  save();
  await app.command("child-update@two");
  assert.match(app.calls.at(-1)[1].body, /Reopen cart--tax/);
  await app.command("child-reopen@two");
  await app.confirm();
  assert.deepEqual(seen, ["archive", "reopen"]);
});

test("New project retries a failed space launch using the checkout Git already created", async () => {
  const app = await fixture();
  const folder = "/team/test/master";
  const command = projectCommand({ folder, machine: "vps", label: "test", createdByGit: true });
  app.failures.add("space.new");
  await app.command(command);
  const { props } = app.overlays.at(-1);
  assert.match(props.detail, /vps.*\/team\/test\/master.*\nspace.new unavailable/);
  assert.equal(props.command.name, `pbogut-tabs.${command}`);
  app.failures.clear();
  await app.confirm();
  app.flush();
  const space = app.spaces.find(s => s.folder === folder && s.machine === "vps");
  assert.equal(app.persisted.get("pbogut.projects.spaces")[space.id], true);
  assert.ok(!app.executions.some(([name, args]) => name === "git" && args[0] === "new"));
});

test("a late New project layout uses the returned ID without blocking tabs or duplicating the space", async () => {
  const app = await fixture();
  const folder = "/team/test/master";
  app.files.set(`vps:${folder}/herdr-project.json`, '{"tabs":["shell"]}');
  const command = projectCommand({ folder, machine: "vps", createdByGit: true });
  await app.command(command);
  app.spaces.push({ id: "vps/ordinary", machine: "vps", folder, tabs: [] });
  app.timers.at(-1)(app.cx);
  const expire = app.timers.at(-1);
  await app.command(command);
  await app.command("git@one");
  assert.ok(app.calls.some(([name, args]) => name === "tab.new" && args.space === "one"));
  app.flush();
  const created = app.spaces.find(s => s.id.startsWith("vps/space-"));
  assert.equal(app.calls.filter(([name]) => name === "space.new").length, 1);
  assert.equal(app.persisted.get("pbogut.projects.spaces")[created.id], true);
  assert.equal(app.persisted.get("pbogut.projects.spaces")["vps/ordinary"], undefined);
  assert.deepEqual(created.tabs.map(tab => tab.name), ["shell"]);
  expire();
  assert.ok(!app.calls.some(([name, args]) => name === "notify" && args.level === "error"));
});

test("a failed space launch keeps the verified child worktree and retries with the returned space ID", async () => {
  const app = await fixture();
  const parent = { folder: "/project one", prefix: "/feature--", identity: "parent", branch: "feature" };
  const child = { id: "uuid", name: "tax", folder: "/feature--tax", identity: "child", branch: "feature--tax",
    parentIdentity: parent.identity, parentBranch: parent.branch };
  const requests = [];
  app.creation.fork = (action, input) => {
    if (action === "inspect") return input === child.folder ? child : parent;
    if (action === "prepare") return { ...child, identity: undefined, baseCommit: "abcdef" };
    const request = JSON.parse(input);
    requests.push(request);
    if (!request.existing.identity)
      assert.deepEqual(app.creation.pendingForks[child.folder], request.existing, "Core reserved before Git");
    return { ...request.existing, identity: child.identity };
  };
  const open = async () => {
    await app.command("new-child-worktree@one");
    const { fork, children } = app.overlays.pop().props;
    const request = { ...fork, name: "tax", reopen: children[0]?.id };
    await app.command(`create-child-worktree@${encodeURIComponent(JSON.stringify(request))}`);
    const [launch, details] = app.calls.at(-1);
    assert.match(launch, /^pbogut-tabs\.project@/, details.body);
    await app.command(launch.slice("pbogut-tabs.".length));
    app.flush();
    await new Promise(setImmediate);
  };
  app.failures.add("space.new");
  await open();
  const saved = app.persisted.get("pbogut.projects.forks").uuid;
  assert.equal(saved.space, undefined);
  assert.equal(saved.parentSpace, "one");
  assert.ok(app.calls.some(([name, o]) => name === "notify" && o.body.includes("space.new unavailable")));
  const stale = { space: "one", machine: null, parent, name: "tax" };
  await app.command(`create-child-worktree@${encodeURIComponent(JSON.stringify(stale))}`);
  assert.match(app.calls.at(-1)[1].body, /child worktree list changed/);
  assert.equal(requests.length, 1, "A stale Create cannot open a newly registered child worktree");
  app.failures.clear();
  app.creation.beforeReturn = () => app.spaces.unshift({ id: "ordinary", folder: child.folder, tabs: [] });
  await open();
  assert.equal(requests[0].existing.id, child.id);
  assert.equal(requests[0].existing.identity, undefined);
  assert.equal(Object.keys(app.creation.pendingForks).length, 0);
  assert.deepEqual(requests[1].existing, saved);
  const linked = app.persisted.get("pbogut.projects.forks").uuid;
  assert.equal(linked.space, app.spaces.find(s => s.id.startsWith("space-")).id);
  assert.equal(app.persisted.get("pbogut.projects.spaces")[linked.space], true);
  app.creation.fork = () => ({ ...child, prefix: child.folder + "--" });
  await app.command(`new-child-worktree@${linked.space}`);
  const preview = app.overlays.pop().props.fork;
  assert.equal(preview.parent.branch, child.branch);
  assert.equal(preview.space, linked.space);
  app.creation.fork = action => {
    assert.equal(action, "prepare");
    app.persisted.set("pbogut.projects.forks", { uuid: { ...linked, operation: { action: "update" } } });
    return { id: "another", folder: child.folder + "--next", branch: child.branch + "--next" };
  };
  await app.command(`create-child-worktree@${encodeURIComponent(JSON.stringify({ ...preview, name: "next" }))}`);
  assert.match(app.calls.at(-1)[1].body, /pending update/);
  assert.equal(Object.keys(app.creation.pendingForks).length, 0);
});

test("New sibling previews the immediate parent's checkout without changing focus", async () => {
  const app = await fixture();
  const [child, parent] = app.spaces;
  const checkout = { folder: parent.folder, branch: "cart--tax", prefix: "/cart--tax--",
    commonDir: "/.bare", identity: "parent", head: "latest" };
  const record = { id: "uuid", name: "rate", space: child.id, folder: child.folder, identity: "tax",
    branch: "cart--tax--rate", parentSpace: parent.id, parentProject: parent.folder,
    parentFolder: parent.folder, parentIdentity: checkout.identity, parentBranch: checkout.branch,
    commonDir: checkout.commonDir, baseCommit: "earlier" };
  app.persisted.set("pbogut.projects.forks", {
    uuid: record,
    parent: { ...checkout, id: "parent", space: parent.id, parentSpace: "root", parentBranch: "cart" },
  });
  app.creation.fork = (action, folder) => {
    assert.equal(action, "inspect");
    assert.equal(folder, parent.folder);
    return checkout;
  };
  await app.command("new-sibling-worktree");
  const { sibling, fork, children } = app.overlays.pop().props;
  assert.equal(sibling, true);
  assert.deepEqual(fork, { space: parent.id, machine: null, parent: checkout });
  assert.deepEqual(children.map(c => c.name), ["rate"]);
  assert.deepEqual(app.calls, []);
});

test("New sibling never falls back to creating a child when the parent is missing or changed", async () => {
  const app = await fixture();
  await app.command("new-sibling-worktree");
  assert.match(app.calls.pop()[1].body, /Select a child worktree/);
  const [child, parent] = app.spaces;
  const checkout = { folder: parent.folder, branch: "cart", commonDir: "/.bare", identity: "parent" };
  app.persisted.set("pbogut.projects.forks", {
    uuid: { id: "uuid", space: child.id, folder: child.folder, identity: "tax", parentSpace: parent.id,
      parentProject: parent.folder, parentFolder: parent.folder, parentBranch: checkout.branch,
      parentIdentity: checkout.identity, commonDir: checkout.commonDir },
  });
  app.creation.fork = () => ({ ...checkout, branch: "different" });
  await app.command("new-sibling-worktree");
  assert.match(app.calls.pop()[1].body, /parent worktree changed/);
  app.spaces.pop();
  app.creation.fork = () => checkout;
  await app.command("new-sibling-worktree");
  assert.match(app.calls.pop()[1].body, /Go to parent/);
  assert.deepEqual(app.overlays, []);
  assert.deepEqual(app.calls, []);
});

test("Go to parent focuses the recorded project and verifies its checkout before reopening", async () => {
  const app = await fixture();
  const [child, parent] = app.spaces;
  const checkout = { folder: parent.folder, branch: "cart", commonDir: "/.bare", identity: "original" };
  const record = { id: "uuid", space: child.id, folder: child.folder, branch: "cart--tax", identity: "tax",
    parentSpace: parent.id, parentProject: parent.folder, parentFolder: parent.folder, parentBranch: "cart",
    parentIdentity: "original", commonDir: checkout.commonDir };
  const key = "pbogut.projects.forks";
  app.persisted.set(key, { uuid: record, other: { ...record, id: "other", folder: "/other", space: "sibling" } });
  app.creation.fork = (action, folder) => {
    assert.equal(action, "inspect");
    assert.equal(folder, parent.folder);
    return checkout;
  };
  app.spaces.unshift({ id: "plain", folder: parent.folder, tabs: [] });
  app.persisted.set("pbogut.spaces.suspended", { two: { tab: "other" } });
  app.creation.identity = "replacement";
  await app.command("go-to-parent");
  assert.match(app.calls.pop()[1].body, /child worktree changed/);
  app.creation.identity = "tax";
  await app.command("go-to-parent");
  assert.deepEqual(app.calls, [["space.select", { id: parent.id }]]);
  assert.deepEqual(app.reads, []);
  app.flush();
  app.spaces.splice(app.spaces.indexOf(parent), 1);
  app.persisted.delete("pbogut.spaces.suspended");
  for (const change of [{ branch: "different" }, { identity: "replacement" }, { commonDir: "/other" }]) {
    app.creation.fork = () => ({ ...checkout, ...change });
    await app.command("go-to-parent@one");
    assert.match(app.calls.at(-1)[1].body, /parent worktree changed/);
  }
  app.creation.fork = () => checkout;
  await app.command("go-to-parent@one");
  const [launch] = app.calls.at(-1);
  assert.match(launch, /^pbogut-tabs\.project@/);
  // The controller can be busy with another request when the launch arrives.
  await app.command("shell@one");
  await app.command(launch.slice("pbogut-tabs.".length));
  app.creation.fork = () => ({ ...checkout, branch: "payouts" });
  await settle(app);
  assert.match(app.calls.at(-1)[1].body, /parent worktree changed/);
  assert.ok(!app.calls.some(([name]) => name === "space.new"));
  app.creation.fork = () => checkout;
  await app.command(launch.slice("pbogut-tabs.".length));
  await settle(app);
  const reopened = app.spaces.find(s => s.id.startsWith("space-"));
  assert.equal(reopened.folder, parent.folder);
  assert.ok(Object.values(app.persisted.get(key)).every(f => f.parentSpace === reopened.id));
  assert.equal(app.persisted.get(key).uuid.space, child.id);
  await app.command("go-to-parent@plain");
  assert.match(app.calls.at(-1)[1].body, /Select a child worktree/);
});

async function closedParent(config) {
  const app = await fixture();
  const folder = "/cart";
  const checkout = { folder, branch: "cart", commonDir: "/.bare", identity: "original" };
  app.persisted.set("pbogut.projects.forks", {
    uuid: { id: "uuid", space: "one", folder: "/project one", identity: "tax", parentSpace: "closed", parentProject: folder,
      parentFolder: folder, parentBranch: "cart", parentIdentity: "original", commonDir: checkout.commonDir },
  });
  app.files.set(`${folder}/herdr-project.json`, config);
  app.creation.fork = () => checkout;
  await app.command("go-to-parent");
  const command = app.calls.at(-1)[0].slice("pbogut-tabs.".length);
  return { app, checkout, command };
}

for (const delayed of [false, true]) test(`a changed checkout before ${delayed ? "layout" : "space.new reply"} never launches project programs`, async () => {
  const { app, checkout, command } = await closedParent(delayed ? '{"tabs":["dev"]}' : withSetup());
  if (!delayed) app.creation.beforeReturn = () => { checkout.identity = "replacement"; };
  await app.command(command);
  if (delayed) checkout.branch = "payouts";
  await settle(app);
  assert.match(app.calls.at(-1)[1].body, /parent worktree changed/);
  const created = app.spaces.find(s => s.folder === checkout.folder);
  assert.equal(app.persisted.get("pbogut.projects.spaces")[created.id], undefined);
  assert.ok(!app.calls.some(([name]) => name === "tab.new"));
});

for (const [during, expected] of [
  ["setup", ["setup"]],
  ["the first tab", ["setup", "shell"]],
  [null, ["setup", "shell", "dev"]],
]) test(during ? `Go to parent stops on a branch change during ${during}` : "Go to parent completes a verified layout", async () => {
  const { app, checkout, command } = await closedParent(withSetup());
  await app.command(command);
  await settle(app);
  const parent = app.spaces.find(s => s.folder === checkout.folder);
  if (during === "setup") checkout.branch = "payouts";
  setupResult(app, parent, "success");
  await new Promise(setImmediate);
  if (during === "the first tab") {
    assert.deepEqual(creations(app).map(t => t.name), ["setup", "shell"]);
    checkout.branch = "payouts";
  }
  await settle(app);
  assert.deepEqual(creations(app).map(t => t.name), expected);
  if (during) {
    assert.match(app.calls.at(-1)[1].body, /parent worktree changed/);
    assert.equal(app.calls.filter(([name]) => name === "notify").length, 1);
    await app.command("shell-3@two");
    app.flush();
    assert.equal(creations(app).at(-1).name, "shell-3");
  }
});

test("the project picker reattaches a child only when the checkout identity still matches", async () => {
  const app = await fixture();
  const key = "pbogut.projects.forks";
  const record = { id: "uuid", space: "closed", folder: "/cart--tax", identity: "child", branch: "cart--tax",
    commonDir: "/.bare", parentSpace: "one", parentProject: "/project one" };
  app.persisted.set(key, { uuid: record, "desk/uuid": { ...record, space: "desk/closed", parentSpace: "desk/one" } });
  const open = async identity => {
    app.creation.fork = () => ({ ...record, identity });
    await app.command(projectCommand({ folder: record.folder, label: "Cart" }));
    await settle(app);
  };
  await open("different");
  assert.equal(app.persisted.get(key).uuid.space, "closed");
  const project = app.spaces.find(s => s.folder === record.folder);
  await open("child");
  assert.equal(app.persisted.get(key).uuid.space, project.id);
  assert.equal(app.persisted.get(key)["desk/uuid"].space, "desk/closed");
});

test("restart repairs interrupted links only for unique marked projects with matching checkouts", async () => {
  const app = await fixture();
  const key = "pbogut.projects.forks";
  const record = { id: "uuid", space: "closed", folder: "/cart--tax", identity: "child", branch: "cart--tax",
    commonDir: "/.bare", parentSpace: "one", parentProject: "/project one" };
  app.render();
  app.persisted.set(key, { uuid: record });
  app.creation.fork = () => { throw new Error("Disconnected during inspection"); };
  await app.command(projectCommand({ folder: record.folder, label: "Cart" }));
  await settle(app);
  assert.equal(app.persisted.get(key).uuid.space, "closed");
  const project = app.spaces.find(s => s.folder === record.folder);
  app.spaces.unshift({ id: "ordinary", folder: record.folder, tabs: [] });
  assert.ok(app.persisted.get("pbogut.projects.spaces")[project.id]);
  app.creation.fork = () => record;
  app.restart();
  app.render();
  await settle(app);
  assert.equal(app.persisted.get(key).uuid.space, project.id);
  const count = app.executions.length;
  app.render();
  await settle(app);
  assert.equal(app.executions.length, count, "Do not repeat inspection on every render");
});

test("reconnect waits for the owning Core before repairing only that machine's child worktree", async () => {
  const app = await fixture();
  const machine = { name: "desk", layout: "ready" };
  app.machines.push(machine);
  app.render();
  machine.layout = "unavailable";
  app.render();
  const key = "pbogut.projects.forks";
  const record = { id: "uuid", space: "closed", folder: "/project one", identity: "child", branch: "cart--tax",
    commonDir: "/.bare", parentSpace: "two", parentProject: "/project two" };
  app.persisted.set(key, { uuid: record, "desk/uuid": { ...record, space: "desk/closed", parentSpace: "desk/two" } });
  app.spaces.push({ ...app.spaces[0], machine: "desk", id: "desk/one", active: false, tabs: [] });
  app.persisted.get("pbogut.projects.spaces")["desk/one"] = true;
  app.creation.fork = () => record;
  app.failures.add("sync:desk");
  machine.layout = "ready";
  app.render();
  await settle(app);
  assert.equal(app.persisted.get(key)["desk/uuid"].space, "desk/closed");
  app.failures.delete("sync:desk");
  app.render();
  await settle(app);
  assert.equal(app.persisted.get(key)["desk/uuid"].space, "desk/one");
  assert.equal(app.persisted.get(key).uuid.space, "closed");
  assert.equal(app.executions.find(([, args]) => args[0] === "inspect")[2].on, "desk");
});

test("recovery respects a concurrent link and stops when the marked project becomes ambiguous", async () => {
  for (const visible of [true, false]) {
    const app = await fixture();
    const key = "pbogut.projects.forks";
    const record = { id: "uuid", space: "closed", folder: "/project one", identity: "child", branch: "cart--tax",
      commonDir: "/.bare", parentSpace: "two", parentProject: "/project two" };
    app.persisted.set(key, { uuid: record });
    app.creation.fork = () => {
      if (visible) app.spaces[1].folder = record.folder;
      else app.persisted.set(key, { uuid: { ...record, space: "other-client" } });
      return record;
    };
    app.render();
    await settle(app);
    assert.equal(app.persisted.get(key).uuid.space, visible ? "closed" : "other-client");
  }
});

test("reopening a parent on another branch restores its space ID without changing the saved target", async () => {
  const app = await fixture();
  const key = "pbogut.projects.forks";
  const record = { id: "uuid", space: "one", folder: "/project one", identity: "tax", parentIdentity: "parent", parentBranch: "cart",
    parentProject: "/cart", parentFolder: "/cart", commonDir: "/.bare", parentSpace: "closed" };
  app.persisted.set(key, { uuid: record });
  const checkout = { folder: "/cart", branch: "payouts", commonDir: "/.bare", identity: "parent" };
  app.creation.fork = () => checkout;
  await app.command(projectCommand({ folder: "/cart", label: "Store" }));
  await settle(app);
  const reopened = app.spaces.find(s => s.folder === "/cart");
  assert.deepEqual(app.persisted.get(key).uuid, { ...record, parentSpace: reopened.id });
  await app.command("go-to-parent@one");
  assert.match(app.calls.at(-1)[1].body, /parent worktree changed/);
  checkout.branch = "cart";
  await app.command("go-to-parent@one");
  assert.deepEqual(app.calls.at(-1), ["space.select", { id: reopened.id }]);
});

for (const timing of ["immediate", "delayed", "before retry"]) test(`a child reopened on another branch reattaches with Core layout timing: ${timing}`, async () => {
  const app = await fixture();
  const key = "pbogut.projects.forks";
  const record = { id: "uuid", space: "closed", folder: "/cart--tax", identity: "tax", branch: "cart--tax",
    parentProject: "/project one", parentFolder: "/project one", parentBranch: "cart",
    parentIdentity: "parent", parentSpace: "one", commonDir: "/.bare" };
  app.persisted.set(key, { uuid: record });
  const checkout = { ...record, branch: "experiment" };
  app.creation.fork = (_, folder) => folder === record.folder ? checkout :
    { folder, identity: "parent", branch: "cart", commonDir: "/.bare" };
  if (timing !== "immediate") app.creation.layout = [];
  await app.command(projectCommand({ folder: record.folder, label: "Cart" }));
  await settle(app);
  const reopened = app.spaces.find(s => s.folder === record.folder);
  if (timing === "delayed") {
    let elapsed = 0;
    while (elapsed < 2200) {
      assert.equal(app.persisted.get(key).uuid.space, "closed");
      const retry = app.sleeps.shift();
      assert.ok(retry?.ms > 0);
      elapsed += retry.ms;
      if (elapsed >= 2200) delete app.creation.layout;
      retry.resolve();
      await settle(app);
    }
    assert.equal(app.sleeps.length, 0);
  }
  if (timing === "before retry") {
    assert.equal(app.persisted.get(key).uuid.space, "closed");
    delete app.creation.layout;
  } else assert.equal(app.persisted.get(key).uuid.space, reopened.id);
  checkout.branch = record.branch;
  await app.command(`go-to-parent@${reopened.id}`);
  assert.deepEqual(app.calls.at(-1), ["space.select", { id: "one" }]);
  assert.deepEqual(app.persisted.get(key).uuid, { ...record, space: reopened.id });
  if (timing === "before retry") {
    app.sleeps.shift().resolve();
    await settle(app);
    assert.equal(app.sleeps.length, 0);
  }
});

test("ordinary spaces ignore project definitions and keep manual tool shortcuts and normal close", async () => {
  for (const machine of [null, "vps"]) {
    const app = await fixture(false, undefined, false);
    const space = app.spaces[0];
    space.machine = machine;
    const config = JSON.stringify({
      name: "Must not apply", tabs: ["sql"], dev: ["must-not-run"],
      setup: { script: "setup.sh" }, teardown: { script: "teardown.sh" },
    });
    for (const path of ["/project one/herdr-project.json", "/config/herdr-app/herdr-project.json", "/remote/app/herdr-project.json"]) {
      app.files.set(machine ? `${machine}:${path}` : path, config);
    }
    app.render();
    assert.deepEqual(app.calls, []);
    await app.command("reload-project");
    await app.command(projectCommand({ id: space.id, folder: space.folder, machine }));
    await app.command("dev");
    await settle(app);
    await app.command("nvim");
    await settle(app);
    assert.deepEqual(app.reads, [], "Neither project nor global herdr-project.json is read");
    assert.deepEqual(creations(app).map(tab => tab.name), ["dev", "nvim"]);
    assert.deepEqual(creations(app)[0].argv, devArgv(space, "zsh", "-ic", "if [[ -f Makefile ]]; then exec make dev; fi"));
    assert.equal(app.persisted.has("pbogut.projects.spaces"), false);
    app.calls.length = 0;
    await app.command("close-project");
    assert.deepEqual(app.calls, [["space.close", { id: space.id }]]);
    assert.deepEqual(app.reads, []);
    assert.ok(app.executions.every(([name]) => name !== "bash"), "No setup or teardown runs");
  }
});

test("only the CLI's returned space ID becomes a project, even beside ordinary spaces in the same folder", async () => {
  const app = await fixture(false, undefined, false);
  const ordinary = app.spaces[0];
  const originalTabs = structuredClone(ordinary.tabs);
  app.creation.beforeReturn = () => {
    app.spaces.unshift({ id: "concurrent", folder: ordinary.folder, machine: null, tabs: [] });
  };
  await app.command(projectCommand({ folder: ordinary.folder, label: "Project" }));
  app.flush();
  const project = app.spaces.find(space => space.id.startsWith("space-"));
  assert.deepEqual(app.persisted.get("pbogut.projects.spaces"), { [project.id]: true });
  assert.deepEqual(app.persisted.get("pbogut.projects.names"), { [project.id]: "Project" });
  assert.deepEqual(ordinary.tabs, originalTabs);
  assert.deepEqual(project.tabs.map(tab => tab.name), ["nvim"]);
  assert.equal(app.spaces.find(space => space.id === "concurrent").tabs.length, 0);
  app.restart();
  await app.command(projectCommand({ folder: ordinary.folder }));
  app.flush();
  assert.equal(app.calls.filter(([name]) => name === "space.new").length, 1, "A marked project is reused after a controller reload");
  assert.equal(project.active, true);
  app.spaces.splice(app.spaces.indexOf(project), 1);
  app.spaces.push({ id: "replacement", folder: ordinary.folder, tabs: [] });
  await app.command(projectCommand({ folder: ordinary.folder }));
  app.flush();
  assert.equal(app.calls.filter(([name]) => name === "space.new").length, 2);
  assert.equal(app.persisted.get("pbogut.projects.spaces").replacement, undefined);
  assert.equal(app.persisted.get("pbogut.projects.spaces").concurrent, undefined);
});

test("failed or incomplete CLI replies never infer a project ID from a directory", async () => {
  for (const reply of [
    { code: 1, stderr: "creation failed" },
    { code: 0, stdout: "{}" },
    { code: 0, stdout: "invalid JSON" },
  ]) {
    const app = await fixture(false, undefined, false);
    app.creation.reply = reply;
    await app.command(projectCommand({ folder: "/project one" }));
    app.flush();
    assert.equal(app.persisted.has("pbogut.projects.spaces"), false);
    assert.deepEqual(creations(app), []);
    assert.ok(app.calls.some(([name]) => name === "notify"));
    assert.equal(app.calls.filter(([name]) => name === "space.new").length, 1, "No automatic retry");
  }
});

test("a project without a definition opens the fallback nvim tab", async () => {
  const app = await fixture();
  await app.command(projectCommand({ folder: "/no-config", label: "Default" }));
  app.flush();
  const space = app.spaces.find((space) => space.folder === "/no-config");
  assert.deepEqual(space.tabs.map((tab) => tab.name), ["nvim"]);
  assert.equal(space.selected, space.tabs[0].id);
  assert.equal(app.calls.filter(([name]) => name === "tab.new").length, 1);
});

test("a project opens only configured tabs in fixed order and later shortcuts use that same order", async () => {
  const app = await fixture();
  app.files.set("/new project/herdr-project.json", '{"tabs":["oc-2","shell","nvim"]}');
  const command = projectCommand({ folder: "/new project", label: "New" });
  for (let i = 0; i < 5; i++) await app.command(command);
  app.flush();
  const space = app.spaces.find((space) => space.folder === "/new project");
  assert.deepEqual(space.tabs.map((tab) => tab.name), ["nvim", "shell", "oc-2"]);
  assert.equal(space.selected, space.tabs.find(tab => tab.name === "oc-2").id);
  assert.equal(app.calls.filter(([name]) => name === "space.new").length, 1);
  assert.equal(app.calls.filter(([name]) => name === "tab.new").length, 3);
  await app.command("oc-1");
  app.flush();
  assert.deepEqual(space.tabs.map((tab) => tab.name), ["nvim", "shell", "oc-1", "oc-2"]);
  assert.equal(app.persisted.get("pbogut.projects.spaces")[space.id], true);
});

test("reopening a project fills missing tabs and preserves existing programs, extra tabs, and selection", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  space.tabs.push({ id: "existing-editor", name: "nvim", named: true });
  space.selected = "original";
  app.files.set("/project one/herdr-project.json", '{"tabs":["shell","nvim"]}');
  const command = projectCommand({ id: "one", folder: "/project one", label: "Existing" });
  await app.command(command);
  app.flush();
  await app.command(command);
  app.flush();
  assert.deepEqual(space.tabs.map((tab) => tab.name), ["nvim", "shell", "1"]);
  assert.equal(space.tabs[0].id, "existing-editor");
  assert.equal(space.selected, "original");
  assert.equal(app.calls.filter(([name]) => name === "tab.new").length, 1);
  assert.equal(app.calls.filter(([name]) => name === "tab.close" || name === "space.new").length, 0);
});

test("invalid project definitions report their path and open just a default shell", async () => {
  const app = await fixture();
  app.files.set("/broken/herdr-project.json", '{"tabs":["nvim","oops"]}');
  await app.command(projectCommand({ folder: "/broken", label: "Broken" }));
  app.flush();
  assert.equal(app.calls.filter(([name]) => name === "tab.new").length, 0);
  assert.equal(app.spaces.find((space) => space.folder === "/broken").tabs.length, 1);
  assert.match(app.calls.find(([name]) => name === "notify")[1].body, /\/broken\/herdr-project\.json:.*oops/);
});

test("a stale project selection does not recreate a closed space", async () => {
  const app = await fixture();
  await app.command(projectCommand({ id: "closed", folder: "/gone", label: "Gone" }));
  app.flush();
  assert.deepEqual(app.calls, []);
});

test("the bootstrap shell stays until layout creation finishes, including a failed last tab", async () => {
  const app = await fixture();
  app.files.set("/new/herdr-project.json", '{"tabs":["shell","nvim"]}');
  app.failures.add("nvim");
  await app.command(projectCommand({ folder: "/new", label: "New" }));
  app.flush();
  const space = app.spaces.find((space) => space.folder === "/new");
  assert.deepEqual(space.tabs.map((tab) => tab.name), ["shell", "1"]);
  app.timers.at(-1)();
  app.flush();
  assert.deepEqual(space.tabs.map((tab) => tab.name), ["shell"]);
});

test("a rejected space creation does not block the next project request", async () => {
  const app = await fixture();
  app.failures.add("space.new");
  await app.command(projectCommand({ folder: "/failed", label: "Failed" }));
  app.flush();
  assert.match(app.calls.find(([name]) => name === "notify")[1].body, /space.new unavailable/);
  app.failures.clear();
  await app.command(projectCommand({ folder: "/next", label: "Next" }));
  app.flush();
  assert.ok(app.spaces.some((space) => space.folder === "/next"));
});

const creations = (app) => app.calls.filter(([name]) => name === "tab.new").map(([, args]) => args);
const devArgv = (space, ...args) => ["exec", "env",
  `HERDR_APP_HOME=${space.machine ? "/remote/app" : "/config/herdr-app"}`,
  `HERDR_APP_SPACE_ID=${space.id.replace(/^[^/]+\//, "")}`,
  "herdr-app-tab", "--start", "dev", "env", "-u", "HERDR_ENV", "--", ...args];

test("manual reload applies fresh tabs and dev, refreshes labels, and preserves running tabs and selection", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  space.selected = "original";
  const path = "/project one/herdr-project.json";
  app.files.set(path, '{"name":"First","tabs":["shell","dev"],"dev":["old-dev"]}');
  await app.command("reload-project");
  app.flush();
  const dev = space.tabs.find(tab => tab.name === "dev");
  app.files.set(path, '{"name":"Second","tabs":["dev","nvim"],"dev":["new-dev"]}');
  await app.command("reload-project");
  app.flush();
  assert.deepEqual(space.tabs.map(tab => tab.name), ["nvim", "shell", "dev", "1"]);
  assert.equal(space.tabs[2].id, dev.id);
  assert.equal(space.selected, "original");
  assert.equal(creations(app).filter(tab => tab.name === "dev").length, 1);
  assert.ok(app.calls.every(([name]) => !["tab.close", "space.select", "tab.select"].includes(name)));
  const updates = app.calls.filter(([name]) => name.startsWith("pbogut-spaces.reload@"));
  assert.equal(updates.length, 2);
  assert.deepEqual(JSON.parse(decodeURIComponent(updates[1][0].split("@")[1])),
    { folder: space.folder, machine: null });
  space.tabs = space.tabs.filter(tab => tab.id !== dev.id);
  await app.command("reload-project");
  app.flush();
  assert.deepEqual(creations(app).at(-1).argv, devArgv(space, "new-dev"));
});

test("invalid reloads and picker reopens preserve existing tabs and never refresh labels", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  const path = "/project one/herdr-project.json";
  app.files.set(path, '{"tabs":["shell","dev"],"dev":["valid"]}');
  await app.command("reload-project");
  app.flush();
  const tabs = structuredClone(space.tabs);
  for (const [command, source] of [
    ["reload-project", "{"],
    ["reload-project", '{"name":"Wrong","tabs":["nvim"],"dev":[]}'],
    [projectCommand({ id: space.id, folder: space.folder }), '{"tabs":["unknown"]}'],
  ]) {
    app.calls.length = 0;
    app.files.set(path, source);
    await app.command(command);
    app.flush();
    assert.deepEqual(space.tabs, tabs);
    assert.ok(app.calls.some(([name]) => name === "notify"));
    assert.ok(app.calls.every(([name]) => !name.startsWith("pbogut-spaces.") && !name.startsWith("tab.")));
  }
});

test("empty project definitions and stale saved orders cannot override fixed sorting", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  app.persisted.set("pbogut-tabs.order.one", ["oc-10", "shell", "nvim"]);
  space.tabs = ["oc-10", "shell", "nvim"].map(name => ({ id: name, name, named: true }));
  space.selected = "oc-10";
  app.files.set("/project one/herdr-project.json", '{"tabs":[]}');
  await app.command("reload-project");
  app.flush();
  assert.deepEqual(space.tabs.map(tab => tab.name), ["nvim", "shell", "oc-10"]);
  assert.equal(space.selected, "oc-10");
  assert.equal(creations(app).length, 0);
  await app.command("oc-2");
  app.flush();
  assert.deepEqual(space.tabs.map(tab => tab.name), ["nvim", "shell", "oc-2", "oc-10"]);
});

test("manual reload reads the active machine and a folderless space reports an error", async () => {
  const app = await fixture();
  app.spaces[0].machine = "remote";
  app.files.set("/project one/herdr-project.json", '{"tabs":["nvim"]}');
  app.files.set("remote:/project one/herdr-project.json", '{"tabs":["dev"],"dev":["remote-dev"]}');
  await app.command("reload-project");
  app.flush();
  assert.deepEqual(creations(app).map(tab => tab.name), ["dev"]);
  assert.deepEqual(creations(app)[0].argv, devArgv(app.spaces[0], "remote-dev"));
  const update = app.calls.find(([name]) => name.startsWith("pbogut-spaces.reload@"))[0];
  assert.equal(JSON.parse(decodeURIComponent(update.split("@")[1])).machine, "remote");
  app.calls.length = 0;
  delete app.spaces[0].folder;
  await app.command("reload-project");
  assert.deepEqual(app.calls.map(([name]) => name), ["notify"]);
});

test("project layouts use one validated dev configuration for the whole batch", async () => {
  const app = await fixture();
  const path = "/new/herdr-project.json";
  app.files.set(path, '{"tabs":["shell","dev"],"dev":["npm","run","dev","--","two words"]}');
  await app.command(projectCommand({ folder: "/new", label: "New" }));
  app.files.set(path, '{"dev":["changed"]}');
  app.flush();
  const space = app.spaces.find((space) => space.folder === "/new");
  assert.deepEqual(space.tabs.map((tab) => tab.name), ["shell", "dev"]);
  assert.deepEqual(creations(app).find((tab) => tab.name === "dev").argv, devArgv(space, "npm", "run", "dev", "--", "two words"));
  assert.deepEqual(app.reads, [path]);
});

test("dev shortcuts reuse a running tab and reload the command only when recreating it", async () => {
  const app = await fixture();
  const path = "/project one/herdr-project.json";
  app.files.set(path, '{"dev":["npm","run","dev"]}');
  for (let i = 0; i < 10; i++) await app.command("dev");
  app.flush();
  assert.equal(creations(app).length, 1);
  assert.deepEqual(creations(app)[0].argv, devArgv(app.spaces[0], "npm", "run", "dev"));
  assert.equal(creations(app)[0].folder, "/project one");
  app.files.set(path, "{");
  await app.command("dev");
  app.flush();
  assert.deepEqual(app.reads, [path], "Focusing a running dev does not read even a broken config");
  assert.ok(app.calls.every(([name]) => name !== "notify"));
  app.spaces[0].tabs = app.spaces[0].tabs.filter((tab) => tab.name !== "dev");
  app.files.set(path, '{"dev":["./dev script","new argument"]}');
  await app.command("dev");
  app.flush();
  assert.deepEqual(creations(app)[1].argv, devArgv(app.spaces[0], "./dev script", "new argument"));
});

test("dev shortcuts use fallback commands, while a project file fully overrides them", async () => {
  for (const override of [false, true]) {
    const app = await fixture();
    app.files.set("/config/herdr-app/herdr-project.json", '{"dev":["npm","run","dev"]}');
    if (override) app.files.set("/project one/herdr-project.json", "{}");
    await app.command("dev");
    app.flush();
    assert.deepEqual(creations(app)[0].argv, override
      ? devArgv(app.spaces[0], "zsh", "-ic", "if [[ -f Makefile ]]; then exec make dev; fi")
      : devArgv(app.spaces[0], "npm", "run", "dev"));
  }
});

test("remote dev shortcuts read their own definitions and ignore local definitions", async () => {
  const app = await fixture();
  app.spaces[0].machine = "remote";
  app.files.set("/project one/herdr-project.json", '{"dev":["local-only"]}');
  app.files.set("remote:/project one/herdr-project.json", '{"dev":["remote-dev"]}');
  await app.command("dev");
  app.flush();
  assert.deepEqual(app.reads, ["/project one/herdr-project.json"]);
  assert.deepEqual(creations(app)[0].argv, devArgv(app.spaces[0], "remote-dev"));
});

test("the same project path on two machines creates separate spaces with remote paths and config", async () => {
  const app = await fixture();
  app.files.set("vps:/project one/herdr-project.json", '{"tabs":["nvim","git","oc-1","dev"],"dev":["remote-dev"]}');
  await app.command(projectCommand({ folder: "/project one", label: "Local" }));
  await app.command(projectCommand({ folder: "/project one", label: "Remote", machine: "vps" }));
  app.flush();
  // The queued remote configuration is asynchronous.
  await new Promise(setImmediate);
  app.flush();
  const remote = app.spaces.find((space) => space.machine === "vps");
  assert.ok(remote);
  assert.deepEqual(remote.tabs.map((tab) => tab.name), ["nvim", "dev", "git", "oc-1"]);
  const tabs = creations(app).filter((tab) => tab.space === remote.id);
  assert.ok(tabs[0].argv.includes("HERDR_APP_HOME=/remote/app"));
  assert.ok(tabs[1].argv.includes("--use-config-file=/remote/home/.config/lazygit/config.yml,/remote/home/.config/lazygit/config-herdr-app.yml"));
  assert.ok(tabs[2].argv.includes("HERDR_APP_HOME=/remote/app"));
  assert.ok(tabs[2].argv.includes(`HERDR_APP_SPACE_ID=${remote.id.slice(4)}`));
  assert.deepEqual(tabs[3].argv, devArgv(remote, "remote-dev"));
  assert.equal(app.spaces.filter((space) => space.folder === "/project one").length, 2);
  const before = creations(app).length;
  await app.command(projectCommand({ folder: "/project one", machine: "vps" }));
  app.flush();
  assert.equal(creations(app).length, before);
});

test("invalid dev configuration prevents partial project layouts and shortcut launches", async () => {
  const app = await fixture();
  app.files.set("/broken/herdr-project.json", '{"tabs":["nvim","dev"],"dev":[]}');
  await app.command(projectCommand({ folder: "/broken", label: "Broken" }));
  app.flush();
  await app.command("dev");
  app.flush();
  assert.deepEqual(creations(app), []);
  assert.equal(app.spaces.find((space) => space.folder === "/broken").tabs.length, 1);
  assert.equal(app.calls.filter(([name]) => name === "notify").length, 2);
  assert.match(app.calls.find(([name]) => name === "notify")[1].body, /\/broken\/herdr-project\.json:.*"dev"/);
});

test("dev configuration reads recheck tabs, closed spaces, and focus before launching", async () => {
  for (const change of ["tab", "space", "focus"]) {
    const app = await fixture();
    let resolve;
    app.files.set("/project one/herdr-project.json", new Promise((done) => { resolve = done; }));
    await app.command("dev");
    await app.command("dev");
    if (change === "tab") app.spaces[0].tabs.push({ id: "external", name: "dev", named: true });
    if (change === "space") app.spaces.shift();
    if (change === "focus") {
      app.spaces[0].active = false;
      app.spaces[1].active = true;
    }
    app.render();
    resolve('{"dev":["npm","run","dev"]}');
    await new Promise(setImmediate);
    app.flush();
    assert.equal(creations(app).length, change === "focus" ? 1 : 0);
    if (change === "tab") assert.equal(app.spaces[0].selected, "external");
    if (change === "focus") {
      assert.equal(creations(app)[0].space, "one");
      assert.ok(app.calls.every(([name]) => name !== "tab.select"));
    }
  }
});

test("a failed dev read or rejected launch releases queued requests and permits retry", async () => {
  for (const failure of ["read", "launch"]) {
    const app = await fixture();
    let resolve, reject;
    const path = "/project one/herdr-project.json";
    app.files.set(path, new Promise((done, fail) => { resolve = done; reject = fail; }));
    await app.command("dev");
    await app.command("shell");
    if (failure === "read") reject(new Error("read failed"));
    else {
      app.failures.add("tab.new");
      resolve('{"dev":["npm","run","dev"]}');
    }
    await new Promise(setImmediate);
    app.failures.clear();
    app.flush();
    assert.ok(app.calls.some(([name]) => name === "notify"));
    assert.ok(creations(app).every((tab) => tab.name !== "dev"));
    if (failure === "read") assert.equal(creations(app)[0].name, "shell");
    app.files.set(path, '{"dev":["npm","run","dev"]}');
    await app.command("dev");
    app.flush();
    assert.equal(creations(app).at(-1).name, "dev");
  }
});

const withSetup = () => JSON.stringify({
  tabs: ["shell", "dev"], dev: ["custom-dev"], setup: { script: "setup's script.sh" },
});
const settle = async (app) => {
  app.flush();
  await new Promise(setImmediate);
  app.flush();
};

function suspendCommand(app, until, key = "schedule") {
  const space = app.spaces[0];
  return `suspend@${encodeURIComponent(JSON.stringify({
    id: space.id, key, until, tabs: app.snooze.tabPlan(space),
  }))}`;
}

const hour = 3600000;

async function idleProject(name = "dev") {
  const app = await fixture();
  Object.assign(app.spaces[1].tabs[0], { name, panes: 1 });
  app.extraPanes.push({ tab: "other", pane: "p2", terminal: "t2", program: { key: name } });
  app.native.push({ address: "t2", state: "live", labels: {} });
  app.render();
  app.screen.now += 24 * hour;
  return app;
}

test("the hourly scan suspends a 24-hour idle dev tab in place until explicit wake", async () => {
  const app = await idleProject();
  const [, two] = app.spaces;
  const key = app.snooze.snoozeKey(two);
  app.snooze.setSnooze(key, null);
  assert.deepEqual(app.intervals.map(t => t.ms), [hour]);
  app.screen.now--;
  app.intervals[0].tick();
  await settle(app);
  assert.deepEqual(app.executions, []);
  app.screen.now++;
  app.render();
  assert.deepEqual(app.executions, [], "renders don't repeat the startup scan");
  app.intervals[0].tick();
  await settle(app);
  assert.deepEqual(two.tabs.map(t => t.name), ["Suspended"]);
  assert.equal(app.snooze.suspended().two.tabs[0].role, "dev");
  assert.equal(app.snooze.snoozes()[key], null);
  assert.equal(app.spaces[0].active, true);
  assert.deepEqual(app.overlays, []);
  await app.command("restore@two");
  await settle(app);
  assert.deepEqual(two.tabs.map(t => t.name), ["dev"]);
  assert.equal(app.activity().two.lastUsed, app.screen.now);
  assert.equal(app.snooze.snoozes()[key], null);
});

test("startup waits for the layout and terminals, then checks once without polling", async () => {
  const app = await idleProject();
  app.machines[0].layout = "loading";
  const terminal = app.native.pop();
  app.restart();
  app.render();
  app.machines[0].layout = "ready";
  app.render();
  assert.deepEqual(app.executions, []);
  app.native.push(terminal);
  app.render();
  app.render();
  await settle(app);
  assert.deepEqual(app.intervals.map(t => t.ms), [hour]);
  assert.deepEqual(app.timers, []);
  assert.equal(app.calls.filter(([name]) => name === "tab.new").length, 1);
  assert.equal(app.snooze.suspended().two.tabs[0].id, "other");
  assert.deepEqual((await fixture(true)).intervals, []);
});

test("cached activity is recorded during retries and another machine cannot block startup", async () => {
  const app = await idleProject();
  const [one, two] = app.spaces;
  app.failures.add("sync:local");
  app.machines.push({ name: "office", layout: "ready" });
  app.failures.add("sync:office");
  app.restart();
  one.active = false;
  two.active = true;
  app.render();
  app.screen.now += 40000;
  one.active = true;
  two.active = false;
  app.render();
  assert.equal(app.activity().two.reason, "focus");
  app.screen.now += 24 * hour;
  app.failures.delete("sync:local");
  app.render();
  await settle(app);
  assert.deepEqual(two.tabs.map(t => t.name), ["Suspended"]);
});

test("selected, ordinary, offline, busy and unread projects stay awake without launching checks", async () => {
  for (const [reason, protect] of Object.entries({
    selected(app, two) { app.spaces[0].active = false; two.active = true; app.screen.active = false; },
    ordinary(app) { app.persisted.set("pbogut.projects.spaces", {}); },
    offline(app) { app.machines[0].layout = "unavailable"; },
    incomplete(app) { app.native.length = 0; },
    working(app) { app.screen.agents.push({ space: "two", status: "working" }); },
    blocked(app) { app.screen.agents.push({ space: "two", status: "blocked" }); },
    done(app) { app.screen.agents.push({ space: "two", status: "done" }); },
    task(app) { app.native[0].labels = { "pbogut.task": "test", "pbogut.task.state": "running" }; },
    setup(app) { app.native[0].labels["pbogut.setup.state"] = "running"; },
    teardown(app) { app.native[0].labels["pbogut.teardown.state"] = "running"; },
  })) {
    const app = await idleProject();
    protect(app, app.spaces[1]);
    app.intervals[0].tick();
    await settle(app);
    assert.deepEqual(app.executions, [], reason);
    assert.deepEqual(app.calls, [], reason);
  }
});

test("Keep awake exempts the project from startup and hourly checks but allows manual suspension", async () => {
  const app = await idleProject("nvim");
  const two = app.spaces[1];
  const key = app.snooze.snoozeKey(two);
  app.persisted.set(app.snooze.KEEP_AWAKE, { [key]: true });
  app.restart();
  app.render();
  app.intervals[0].tick();
  await settle(app);
  assert.deepEqual(app.executions, []);
  const request = { id: two.id, key, tabs: app.snooze.tabPlan(two) };
  await app.command(`suspend@${encodeURIComponent(JSON.stringify(request))}`);
  await settle(app);
  assert.equal(app.snooze.suspended().two.tabs[0].id, "other");
  assert.equal(app.executions.some(([, args]) => args.includes("--check-clean")), false);
  assert.equal(app.persisted.get(app.snooze.KEEP_AWAKE)[key], true);
});

test("the last check covers all remote Neovim terminals, including splits outside the nvim tab", async () => {
  const app = await idleProject("nvim");
  const two = app.spaces[1];
  app.machines.push({ name: "host", layout: "ready" });
  two.id = "host/two";
  two.machine = "host";
  app.persisted.set("pbogut.projects.spaces", { [two.id]: true });
  app.native[0].address = app.extraPanes[0].terminal = "host/t2";
  two.tabs.push({ id: "split", name: "shell", named: true, panes: 2 });
  app.extraPanes.push({ tab: "split", pane: "p3", terminal: "host/t3" },
    { tab: "split", pane: "p4", terminal: "host/t4" });
  app.native.push({ address: "host/t3", state: "live", foreground: { name: "nvim" } },
    { address: "host/t4", state: "live", labels: { "pbogut.task": "test", "pbogut.task.state": "success" } });
  app.render();
  app.screen.now += 24 * hour;
  app.intervals[0].tick();
  await settle(app);
  assert.deepEqual(app.executions.at(-1), ["env", [
    "-u", "HERDR_APP_SPACE_ID", "HERDR_APP_HOME=/remote/app", "herdr-app-vim", "--check-clean", "two", "t2", "t3",
  ], { on: "host", timeout: 5000 }]);
  assert.deepEqual(app.snooze.suspended()[two.id].tabs.map(t => t.name), ["nvim", "shell"]);
});

test("modified, missing or unresponsive editors leave the original tabs and hook alone", async () => {
  for (const timeout of [false, true]) {
    const app = await idleProject("nvim");
    app.files.set("/project two/herdr-project.json", '{"suspend":{"script":"stop.sh"}}');
    if (timeout) app.failures.add("editor");
    else app.creation.editorCheck = { code: 1 };
    app.intervals[0].tick();
    await settle(app);
    assert.ok(app.executions.some(([, args]) => args.includes("--check-clean")));
    assert.equal(app.snooze.suspended().two, undefined);
    assert.deepEqual(app.spaces[1].tabs.map(t => t.id), ["other"]);
    assert.ok(!app.calls.some(([name, args]) => name === "notify" || args.confirmed));
    assert.ok(!app.executions.some(([name]) => name === "bash"));
    app.failures.delete("editor");
    app.creation.editorCheck = { code: 0 };
    app.setupChecks.set(":/project two", { code: 0 });
    app.screen.now += hour;
    app.intervals[0].tick();
    await settle(app);
    assert.equal(app.snooze.suspended().two.tabs[0].id, "other");
    app.native.length = 0;
    app.render();
    await settle(app);
    assert.equal(app.executions.filter(([name]) => name === "bash").length, 1);
  }
});

test("a failed Core document write cancels suspension before closing any programs", async () => {
  const app = await idleProject();
  app.failures.add("document");
  app.intervals[0].tick();
  await settle(app);
  assert.equal(app.snooze.suspended().two, undefined);
  assert.deepEqual(app.spaces[1].tabs.map(t => t.id), ["other"]);
  assert.ok(!app.calls.some(([name, args]) => name === "tab.close" && args.confirmed));
  assert.ok(app.calls.some(([name, args]) => name === "notify" && /tab list/.test(args.body)));
});

test("a change during the editor check cancels suspension and removes only the placeholder", async () => {
  for (const change of ["visit", "keep", "agent", "task", "new editor", "activity"]) {
    const app = await idleProject("nvim");
    const [one, two] = app.spaces;
    let finish;
    app.creation.editorCheck = new Promise(resolve => { finish = resolve; });
    app.intervals[0].tick();
    await settle(app);
    assert.ok(app.executions.at(-1)[1].includes("--check-clean"));
    if (change === "visit") {
      one.active = false;
      two.active = true;
      app.render();
      one.active = true;
      two.active = false;
    }
    if (change === "keep") app.persisted.set(app.snooze.KEEP_AWAKE, { [app.snooze.snoozeKey(two)]: true });
    if (change === "agent") app.screen.agents.push({ space: "two", status: "done" });
    if (change === "task") app.native[0].labels["pbogut.task.state"] = "running";
    if (change === "new editor") app.native[0].address = app.extraPanes[0].terminal = "t3";
    if (change === "activity") {
      app.screen.agents.push({ space: "two", address: "t2", status: "working", since: app.screen.now });
      app.render();
      app.screen.agents.length = 0;
    }
    finish({ code: 0 });
    await settle(app);
    assert.deepEqual(two.tabs.map(t => t.id), ["other"], change);
    assert.equal(app.snooze.suspended().two, undefined, change);
    assert.ok(!app.calls.some(([name, args]) => name === "notify" || args.confirmed), change);
  }
});

test("palette Wake up preserves the active space's snooze until Unsnooze ends it", async () => {
  const app = await fixture();
  const [first, second] = app.spaces;
  first.active = false;
  second.active = true;
  const key = app.snooze.snoozeKey(second);
  app.snooze.setSnooze(key, null);
  await app.command("wake");
  assert.equal(app.snooze.snoozes()[key], null);
  assert.equal(app.calls.at(-1)[1].title, "This space is already awake");
  assert.deepEqual(app.overlays, []);
  await app.command("suspend");
  const request = app.overlays.pop().props.confirmSnooze;
  assert.equal(request.id, second.id);
  assert.equal(request.until, undefined);
  assert.deepEqual(request.tabs.map(t => t.id), ["other"]);
  await app.command(`suspend@${encodeURIComponent(JSON.stringify(request))}`);
  await settle(app);
  assert.deepEqual(second.tabs.map(t => t.name), ["Suspended"]);
  await app.command("wake");
  assert.equal(app.calls.at(-1)[0], "pbogut-tabs.restore@two");
  assert.equal(app.snooze.snoozes()[key], null);
  await app.command("restore@two");
  await settle(app);
  assert.equal(app.snooze.suspended().two, undefined);
  assert.equal(app.snooze.snoozes()[key], null);
  const calls = app.calls.length;
  await app.command("unsnooze");
  assert.equal(app.snooze.snoozes()[key], "returned");
  assert.equal(app.calls.length, calls, "Unsnoozing running tabs does not restart them");
  assert.deepEqual(app.overlays, []);
  assert.equal(first.tabs[0].id, "original");
});

test("palette Unsnooze ends the snooze without requesting a wake", async () => {
  const app = await fixture();
  const [space] = app.spaces;
  const key = app.snooze.snoozeKey(space);
  await app.command(suspendCommand(app, null, key));
  await settle(app);
  const snapshot = app.snooze.suspended().one;
  await app.command("unsnooze");
  assert.equal(app.snooze.snoozes()[key], "returned");
  assert.ok(!app.calls.some(([name]) => name.startsWith("pbogut-tabs.restore@")));
  app.render();
  await settle(app);
  assert.deepEqual(app.snooze.suspended().one, snapshot);
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
});

test("a space missing from one layout update keeps its shared recovery plan and snooze", async () => {
  const app = await fixture();
  await app.command(suspendCommand(app, null));
  await settle(app);
  const space = app.spaces.shift();
  app.render();
  assert.ok(app.snooze.suspended().one);
  app.spaces.unshift(space);
  app.timers.pop()();
  assert.ok(app.snooze.suspended().one);
  assert.equal(app.snooze.snoozes().schedule, null);
  app.spaces.shift();
  app.render();
  app.timers.pop()({ notify: app.render });
  assert.equal(app.snooze.suspended().one, undefined);
  assert.equal(app.snooze.snoozes().schedule, undefined);
});

test("a worktree suspended in place stays asleep across restarts and visits until Wake up", async () => {
  const app = await fixture();
  const [space, other] = app.spaces;
  await app.command(suspendCommand(app));
  await settle(app);
  assert.equal(app.persisted.has("pbogut.spaces.snoozes"), false);
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
  app.restart();
  app.render();
  await settle(app);
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
  space.active = false;
  other.active = true;
  app.render();
  space.active = true;
  other.active = false;
  app.render();
  await settle(app);
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
  assert.equal(app.snooze.suspended().one.tabs[0].id, "original");
  assert.equal(app.activity().one, undefined);
  app.screen.now += 2 * 86400000;
  await app.command("restore@one");
  await settle(app);
  assert.equal(app.snooze.suspended().one, undefined);
  assert.equal(app.activity().one.lastUsed, app.screen.now);
  assert.equal(space.tabs.length, 1);
  assert.equal(space.tabs[0].named, false);
  assert.equal(app.persisted.has("pbogut.spaces.snoozes"), false);
});

test("suspension preserves a running snooze and viewing an expired one without a sidebar only clears the bell", async () => {
  for (const until of [null, Date.now() + 60000, Date.now() - 60000]) {
    const app = await fixture();
    app.screen.active = false;
    app.snooze.setSnooze("schedule", until);
    await app.command(suspendCommand(app));
    await settle(app);
    assert.equal(app.snooze.snoozes().schedule, until);
    app.screen.active = true;
    app.render();
    await settle(app);
    assert.equal(app.snooze.snoozes().schedule, until === null || until > Date.now() ? until : undefined);
    assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["Suspended"]);
    await app.command("restore@one");
    await settle(app);
    assert.equal(app.snooze.suspended().one, undefined);
  }
});

test("suspend waits for every original tab and split terminal before running the hook once", async () => {
  const app = await fixture(false, [{ id: "a" }, { id: "b" }]);
  app.files.set("/project one/herdr-project.json", '{"suspend":{"script":"stop.sh"}}');
  app.setupChecks.set(":/project one", { code: 0 });
  app.extraPanes.push({ tab: "a", pane: "p1", terminal: "t1" }, { tab: "a", pane: "p2", terminal: "t2" });
  app.native.push({ address: "t1", state: "live" }, { address: "t2", state: "live" },
    { address: "unrelated", state: "live" });
  const hooks = () => app.executions.filter(([cmd]) => cmd === "bash").length;
  await app.command(suspendCommand(app));
  assert.deepEqual(app.snooze.suspended().one.tabs.map(t => t.id), ["a", "b"]);
  assert.equal(hooks(), 0, "Tab closes are still queued");
  await settle(app);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["Suspended"]);
  assert.equal(hooks(), 0, "The core still has live terminals");
  app.native.shift();
  app.render();
  await settle(app);
  assert.equal(hooks(), 0, "The second split is still live");
  app.native[0].state = "killed";
  app.render();
  app.render();
  await settle(app);
  assert.equal(hooks(), 1);
});

test("suspend waits for a terminal whose tab closed while the placeholder was opening", async () => {
  const app = await fixture(false, [{ id: "a" }, { id: "b" }]);
  app.files.set("/project one/herdr-project.json", '{"suspend":{"script":"stop.sh"}}');
  app.setupChecks.set(":/project one", { code: 0 });
  app.extraPanes.push({ tab: "a", pane: "p1", terminal: "t1" });
  app.native.push({ address: "t1", state: "live" });
  app.creation.beforeReturn = () => {
    app.spaces[0].tabs.shift();
    app.extraPanes.shift();
  };
  await app.command(suspendCommand(app));
  await settle(app);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["Suspended"]);
  assert.equal(app.executions.some(([cmd]) => cmd === "bash"), false);
  app.native.length = 0;
  app.render();
  await settle(app);
  assert.equal(app.executions.filter(([cmd]) => cmd === "bash").length, 1);
});

test("manual wake during a slow suspend hook waits for cleanup and restores once", async () => {
  const app = await fixture();
  app.files.set("/project one/herdr-project.json", '{"suspend":{"script":"stop.sh"}}');
  let finish;
  app.setupChecks.set(":/project one", new Promise(resolve => { finish = resolve; }));
  await app.command(suspendCommand(app));
  await settle(app);
  assert.ok(app.executions.some(([cmd]) => cmd === "bash"));
  await app.command("restore@one");
  await app.command("restore@one");
  await settle(app);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["Suspended"]);
  finish({ code: 0 });
  await new Promise(setImmediate); // Let the queued wake request the placeholder close.
  await settle(app);
  assert.equal(app.snooze.suspended().one, undefined);
  assert.equal(app.spaces[0].tabs.length, 1);
  assert.equal(app.spaces[0].tabs[0].named, false);
});

test("a terminal that stays live past the timeout skips the suspend hook and allows wake", async () => {
  const app = await fixture();
  app.files.set("/project one/herdr-project.json", '{"suspend":{"script":"stop.sh"}}');
  app.extraPanes.push({ tab: "original", pane: "p1", terminal: "t1" });
  app.native.push({ address: "t1", state: "live" });
  await app.command(suspendCommand(app));
  await settle(app);
  app.timers.at(-1)();
  await settle(app);
  assert.match(app.calls.at(-1)[1].body, /Timed out/);
  app.native.length = 0;
  app.render();
  await settle(app);
  assert.equal(app.executions.some(([cmd]) => cmd === "bash"), false);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["Suspended"]);
  await app.command("restore@one");
  await settle(app);
  assert.equal(app.snooze.suspended().one, undefined);
});

test("a failed suspend hook keeps the snapshot and snooze available for manual wake", async () => {
  const app = await fixture();
  app.files.set("/project one/herdr-project.json", '{"suspend":{"script":"stop.sh"}}');
  app.setupChecks.set(":/project one", { code: 17, stderr: "stop failed" });
  await app.command(suspendCommand(app, null));
  await settle(app);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["Suspended"]);
  assert.equal(app.snooze.snoozes().schedule, null);
  assert.equal(app.snooze.suspended().one.tabs[0].id, "original");
  const notice = app.calls.find(([name]) => name === "notify")[1];
  assert.equal(notice.title, "Suspend hook failed");
  assert.equal(notice.body, "stop failed");
  await app.command("restore@one");
  await settle(app);
  assert.equal(app.snooze.suspended().one, undefined);
  assert.equal(app.spaces[0].tabs.length, 1);
  assert.equal(app.spaces[0].tabs[0].named, false);
  assert.equal(app.snooze.snoozes().schedule, null);
});

test("suspension closes tabs before the remote hook and waits for Wake up after a timed return", async () => {
  const app = await fixture(false, ["dev", "oc-2", "my shell"].map(name =>
    ({ name, named: true, id: name, active: name === "oc-2" })));
  const [space, other] = app.spaces;
  space.machine = "vps";
  app.machines.push({ name: "vps", layout: "ready" });
  app.extraPanes.push({ tab: "my shell", pane: "p1", cwd: "/tmp/sub" });
  app.files.set("vps:/project one/herdr-project.json", JSON.stringify({
    tabs: ["nvim"], dev: ["start-dev"], setup: { script: "unused" },
    suspend: { script: "stop.sh" }, teardown: { script: "never" },
  }));
  const deadline = Date.now() + 100000;
  app.snooze.setSnooze("schedule", deadline);
  app.setupChecks.set("vps:/project one", { code: 0 });
  await app.command(suspendCommand(app, deadline));
  assert.ok(!app.executions.some(([cmd]) => cmd === "bash"), "Wait for tab.close to take effect");
  await settle(app);
  assert.equal(app.snooze.snoozes().schedule, deadline);
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
  assert.deepEqual(app.executions.filter(([cmd]) => cmd === "bash"), [[
    "bash", ["/remote/app/mods/pbogut-tabs/suspend.sh", "/project one", "stop.sh"],
    { cwd: space.folder, on: "vps", timeout: 600000 },
  ]]);
  await app.command("reload-project");
  app.flush();
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
  space.active = false;
  other.active = true;
  app.restart();
  app.snooze.setSnooze("schedule", "returned");
  app.render();
  await settle(app);
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
  app.screen.active = false;
  space.active = true;
  other.active = false;
  app.render();
  await settle(app);
  assert.equal(space.tabs.length, 1);
  app.screen.active = true;
  app.render();
  await settle(app);
  assert.equal(app.snooze.snoozes().schedule, undefined);
  assert.deepEqual(space.tabs.map(t => t.name), ["Suspended"]);
  await app.command("restore@one");
  await settle(app);
  assert.deepEqual(space.tabs.map(t => t.name), ["dev", "oc-2", "my shell"]);
  assert.equal(space.selected, space.tabs[1].id);
  assert.equal(app.snooze.suspended().one, undefined);
  const [dev, oc, shell] = creations(app).slice(-3);
  assert.deepEqual(dev.argv, devArgv(space, "start-dev"));
  assert.deepEqual(oc.argv.slice(-3), ["herdr-app-opencode", "--start", "oc-2"]);
  assert.equal(shell.folder, "/tmp/sub");
  assert.equal(shell.argv, undefined);
  assert.equal(app.executions.filter(([cmd]) => cmd === "bash").length, 1);
});

test("wake keeps the recovery plan until the placeholder has actually closed", async () => {
  const app = await fixture();
  await app.command(suspendCommand(app));
  await settle(app);
  const placeholder = app.spaces[0].tabs[0];
  await app.command("restore@one");
  assert.equal(app.snooze.suspended().one.tab, placeholder.id);
  assert.equal(app.spaces[0].tabs.length, 2);
  await settle(app);
  assert.equal(app.snooze.suspended().one, undefined);
  assert.equal(app.spaces[0].tabs.length, 1);
});

test("manual background wake retries missing tabs without stealing focus or reading ordinary project configs", async () => {
  const app = await fixture(false, [{ id: "original", active: true }, { id: "tool", name: "git", named: true }], false);
  const [space, other] = app.spaces;
  space.active = false;
  other.active = true;
  await app.command(suspendCommand(app));
  app.flush();
  app.failures.add("git");
  app.snooze.setSnooze("schedule", "returned");
  await app.command("restore@one");
  app.flush();
  assert.ok(app.snooze.suspended().one);
  assert.equal(space.tabs.length, 2);
  app.failures.clear();
  await app.command("restore@one");
  await settle(app);
  assert.equal(space.tabs.length, 2);
  assert.equal(creations(app).filter(tab => !tab.name).length, 1);
  assert.deepEqual(app.reads, []);
  assert.ok(other.active);
  assert.ok(app.calls.every(([name]) => name !== "tab.select" && name !== "space.select"));
  app.restart();
  app.render();
  app.flush();
  assert.ok(other.active);
  space.active = true;
  other.active = false;
  app.render();
  app.flush();
  assert.equal(space.selected, space.tabs.find(tab => !tab.named).id);
});

test("a new snooze deadline never retries a failed wake", async () => {
  const app = await fixture(false, [{ id: "git", named: true, name: "git" }]);
  await app.command(suspendCommand(app));
  await settle(app);
  app.failures.add("git");
  await app.command("restore@one");
  await settle(app);
  assert.ok(app.snooze.suspended().one);
  app.failures.clear();
  app.snooze.setSnooze("schedule", Date.now() + 60000);
  app.render();
  app.snooze.setSnooze("schedule", "returned");
  app.render();
  await settle(app);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["Suspended"]);
  await app.command("restore@one");
  await settle(app);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["git"]);
});

test("new splits after confirmation and unavailable machines prevent tab closure", async () => {
  const app = await fixture();
  const command = suspendCommand(app);
  app.extraPanes.push({ tab: "original", pane: "added" });
  await app.command(command);
  app.machines[0].layout = "unavailable";
  await app.command(suspendCommand(app));
  assert.deepEqual(app.calls.map(([name]) => name), ["notify", "notify"]);
  assert.equal(app.snooze.suspended().one, undefined);
});

function setupResult(app, space, state) {
  const tab = space.tabs.find(tab => tab.name === "setup");
  app.native.find(terminal => terminal.address === tab.terminal).labels["pbogut.setup.state"] = state;
  if (state === "success") space.tabs = space.tabs.filter(candidate => candidate !== tab);
  app.render();
  app.flush();
}

test("setup gates a new project's tabs while other spaces remain usable", async () => {
  const app = await fixture();
  app.files.set("/new/herdr-project.json", withSetup());
  const command = projectCommand({ folder: "/new" });
  await app.command(command);
  await settle(app);
  const space = app.spaces.find(space => space.folder === "/new");
  assert.deepEqual(space.tabs.map(tab => tab.name), ["1", "setup"]);
  await app.command(command);
  await settle(app);
  assert.equal(creations(app).filter(tab => tab.name === "setup").length, 1);
  await app.command("shell-3@two");
  app.flush();
  assert.equal(app.spaces[1].active, true);
  setupResult(app, space, "success");
  assert.deepEqual(space.tabs.map(tab => tab.name), ["shell", "dev"]);
  assert.equal(app.spaces[1].active, true, "Finishing setup never steals another space's focus");
});

test("failed setup keeps its output and retry replaces only the managed failed tab", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  space.tabs.push({ id: "user-setup", name: "setup", named: true, panes: 1 });
  app.files.set("/project one/herdr-project.json", withSetup());
  await app.command("reload-project");
  await settle(app);
  const managed = space.tabs.find(tab => tab.name === "setup" && tab.terminal);
  app.native[0].labels["pbogut.setup.state"] = "failed";
  app.render();
  app.flush();
  assert.ok(space.tabs.includes(managed));
  assert.ok(!space.tabs.some(tab => tab.name === "dev"));
  await app.command("reload-project");
  await settle(app);
  assert.ok(space.tabs.some(tab => tab.id === "user-setup"));
  assert.ok(!space.tabs.some(tab => tab.id === managed.id));
  assert.equal(creations(app).filter(tab => tab.name === "setup").length, 2);
});

test("saved setup completion skips the setup tab and remote checks use remote paths", async () => {
  const app = await fixture();
  app.spaces[0].machine = "vps";
  app.files.set("vps:/project one/herdr-project.json", withSetup());
  app.setupChecks.set("vps:/project one", { code: 0 });
  await app.command("reload-project");
  await settle(app);
  assert.deepEqual(creations(app).map(tab => tab.name), ["shell", "dev"]);
  const check = app.executions.find(([name]) => name === "bash");
  assert.deepEqual(check[1].slice(0, 5), ["/remote/app/mods/pbogut-tabs/setup.sh", "check",
    "/remote/app", "/project one", "setup's script.sh"]);
  assert.deepEqual(check[2], { cwd: "/project one", on: "vps" });
});

test("closing a project during the setup check prevents a stale launch", async () => {
  const app = await fixture();
  let resolve;
  app.files.set("/project one/herdr-project.json", withSetup());
  app.setupChecks.set(":/project one", new Promise(done => { resolve = done; }));
  await app.command("reload-project");
  app.spaces.shift();
  app.render();
  resolve({ code: 75, stderr: "" });
  await settle(app);
  assert.deepEqual(creations(app), []);
});

test("closing setup before success prevents the layout and leaves retry available", async () => {
  const app = await fixture();
  app.files.set("/project one/herdr-project.json", withSetup());
  await app.command("reload-project");
  await settle(app);
  app.spaces[0].tabs = app.spaces[0].tabs.filter(tab => tab.name !== "setup");
  app.render();
  await settle(app);
  assert.ok(!creations(app).some(tab => tab.name === "dev"));
  assert.match(app.calls.find(([name]) => name === "notify")[1].body, /interrupted/);
  await app.command("reload-project");
  await settle(app);
  assert.equal(creations(app).filter(tab => tab.name === "setup").length, 2);
});

test("successful setup returns to the previous tab unless the user changed selection", async () => {
  for (const changed of [false, true]) {
    const app = await fixture();
    const space = app.spaces[0];
    space.tabs[0].active = true;
    space.selected = "original";
    app.files.set("/project one/herdr-project.json", withSetup());
    await app.command("reload-project");
    await settle(app);
    assert.equal(space.tabs.find(tab => tab.name === "setup").id, space.selected);
    if (changed) {
      await app.command("shell-3");
      app.flush();
    }
    const expected = changed ? space.selected : "original";
    setupResult(app, space, "success");
    assert.equal(space.selected, expected);
  }
});

test("reopening adopts a live setup and rechecks changed or legacy hashes after it finishes", async () => {
  for (const hash of [setupHash, "b".repeat(64), null]) {
    const app = await fixture(false, [
      { id: "original", name: "1", named: false },
      { id: "surviving", name: "setup", named: true, panes: 1, terminal: "surviving-terminal" },
    ]);
    app.native.push({ address: "surviving-terminal", labels: {
      "pbogut.setup": "old-attempt", "pbogut.setup.state": "running",
      ...(hash ? { "pbogut.setup.hash": hash } : { "pbogut.setup.version": "1" }),
    } });
    app.files.set("/project one/herdr-project.json", withSetup());
    await app.command("reload-project");
    await settle(app);
    assert.deepEqual(creations(app), [], "Do not start another hook while the previous one runs");
    setupResult(app, app.spaces[0], "success");
    await settle(app);
    assert.deepEqual(creations(app).map(tab => tab.name), hash === setupHash ? ["shell", "dev"] : ["setup"]);
  }
});

test("an unreadable setup script reports the check failure and permits retry", async () => {
  const app = await fixture();
  app.files.set("/project one/herdr-project.json", withSetup());
  app.setupChecks.set(":/project one", { code: 1, stderr: "setup's script.sh: No such file or directory" });
  await app.command("reload-project");
  await settle(app);
  assert.deepEqual(creations(app), []);
  assert.match(app.calls.find(([name]) => name === "notify")[1].body, /No such file or directory/);
  app.setupChecks.clear();
  await app.command("reload-project");
  await settle(app);
  assert.deepEqual(creations(app).map(tab => tab.name), ["setup"]);
});

const withTeardown = (script = "cleanup's script.sh") => JSON.stringify({ tabs: ["dev"], teardown: { script } });
function teardownResult(app, space, state) {
  const tab = space.tabs.find(tab => tab.name === "teardown" && tab.terminal);
  app.native.find(terminal => terminal.address === tab.terminal).labels["pbogut.teardown.state"] = state;
  if (state === "success") space.tabs = space.tabs.filter(candidate => candidate !== tab);
  app.render();
  app.flush();
}

test("worktree removal checks a remote project twice and keeps the selected target through teardown", async () => {
  const app = await fixture();
  const space = app.spaces[1];
  space.id = "desk/two";
  space.machine = "desk";
  app.persisted.set("pbogut.projects.spaces", { one: true, "desk/two": true });
  app.files.set("desk:/project two/herdr-project.json", withTeardown("cleanup.sh"));
  const checks = [];
  app.creation.fork = (action, input, folder) => {
    checks.push([action, JSON.parse(input), folder]);
    return { space: "two", folder, branch: "cart--tax", target: "cart", identity: "id", head: "tip" };
  };
  await app.command("remove-worktree@desk/two");
  assert.equal(app.calls.length, 0);
  const { title, detail } = app.overlays.at(-1).props;
  assert.equal(title, "Remove worktree and branch?");
  assert.match(detail, /\/project two.*cart--tax.*into cart.*teardown.*Remote branches stay intact/s);
  await app.confirm();
  await settle(app);
  assert.deepEqual(checks, Array(2).fill(["check-remove", { space: "two", offerForce: true }, space.folder]));
  assert.equal(app.sends.length, 1);
  assert.doesNotMatch(app.sends[0].command, /"force":true/);
  assert.match(app.sends[0].command, /HERDR_APP_HOME=\/remote\/app.*'cleanup.sh'.*"branch":"cart--tax"/);
  assert.deepEqual(space.tabs.map(t => t.name), ["teardown"]);
  teardownResult(app, space, "success");
  assert.deepEqual(app.spaces.map(s => s.id), ["one"]);
});

test("only the confirmation of the same warnings can force removal through teardown", async () => {
  const app = await fixture();
  const before = structuredClone(app.spaces);
  const preview = { folder: "/project two", branch: "cart--tax", warnings: ["Uncommitted work", "Not merged"] };
  app.creation.fork = () => preview;
  app.files.set("/project two/herdr-project.json", withTeardown("cleanup.sh"));
  await app.command("remove-worktree@two");
  const dialog = app.overlays.pop();
  assert.equal(dialog.mod, "pbogut-spaces");
  const { command, warnings, detail, folder, branch } = dialog.props.forceRemoval;
  assert.deepEqual(warnings, preview.warnings);
  assert.equal(folder, preview.folder);
  assert.equal(branch, preview.branch);
  assert.match(detail, /teardown.*Remote branches stay intact/s);
  assert.deepEqual(app.spaces, before);
  preview.warnings.push("Now locked");
  await app.command(command.slice("pbogut-tabs.".length));
  assert.match(app.calls.at(-1)[1].body, /project changed/);
  assert.deepEqual(app.spaces, before);
  assert.equal(app.sends.length, 0);
  await app.command("remove-worktree@two");
  await app.command(app.overlays.pop().props.forceRemoval.command.slice("pbogut-tabs.".length));
  await settle(app);
  assert.equal(app.sends.length, 1);
  assert.match(app.sends[0].command, /'cleanup.sh'.*"branch":"cart--tax".*"force":true/);
  assert.deepEqual(app.spaces[0], before[0]);
});

test("removal discloses a previous checkout's registration and rechecks it before teardown", async () => {
  const app = await fixture();
  const before = structuredClone(app.spaces);
  const preview = { branch: "cart--tax", target: "origin/main", staleChild: { id: "original" } };
  app.creation.fork = () => preview;
  await app.command("remove-worktree");
  assert.match(app.overlays.at(-1).props.detail, /origin\/main.*clear the previous checkout's child registration/s);
  preview.staleChild.id = "different";
  await app.confirm();
  await settle(app);
  assert.deepEqual(app.spaces, before);
  assert.equal(app.sends.length, 0);
  assert.match(app.calls.at(-1)[1].body, /project changed/);
});

test("removal refuses ordinary spaces, changed previews and failed safety checks before closing tabs", async () => {
  const ordinary = await fixture(false, undefined, false);
  await ordinary.command("remove-worktree");
  assert.equal(ordinary.reads.length, 0);
  assert.equal(ordinary.overlays.length, 0);
  assert.ok(ordinary.calls.every(([name]) => name === "notify"));
  for (const change of ["head", "hook", "dirty"]) {
    const app = await fixture();
    const before = structuredClone(app.spaces);
    const preview = { branch: "feature", target: "origin/main", head: "original" };
    app.creation.fork = () => preview;
    await app.command("remove-worktree");
    if (change === "head") preview.head = "new";
    if (change === "hook") app.files.set("/project one/herdr-project.json", withTeardown());
    if (change === "dirty") app.creation.fork = () => { throw new Error("Uncommitted work"); };
    await app.confirm();
    await settle(app);
    assert.deepEqual(app.spaces, before);
    assert.equal(app.sends.length, 0);
    assert.match(app.calls.at(-1)[1].body, /changed|Uncommitted/);
  }
});

test("Close project without a teardown closes only the requested space", async () => {
  const app = await fixture();
  await app.command("close-project@two");
  assert.deepEqual(app.calls, []);
  assert.equal(app.overlays.at(-1).props.title, "Close project?");
  assert.equal(app.overlays.at(-1).props.detail, "");
  await app.confirm();
  app.flush();
  assert.deepEqual(app.spaces.map(space => space.id), ["one"]);
  assert.deepEqual(creations(app), []);
  assert.deepEqual(app.calls, [["space.close", { id: "two", confirmed: true }]]);
});

test("project confirmation leaves tabs untouched until accepted and can be cancelled and reopened", async () => {
  for (const teardown of [false, true]) {
    const app = await fixture();
    app.files.set("/project one/herdr-project.json", teardown ? withTeardown() : "{}");
    const before = structuredClone(app.spaces);
    await app.command("close-project");
    await settle(app);
    assert.deepEqual(app.spaces, before);
    assert.deepEqual(app.calls, []);
    assert.deepEqual(app.sends, []);
    const prompt = app.overlays.pop();
    assert.equal(prompt.props.title, "Close project?");
    assert.equal(prompt.props.detail, teardown ? "The configured teardown will run before the project closes." : "");
    // Cancel/Esc dismisses the native overlay without running its command.
    await app.command("close-project");
    await app.confirm();
    await settle(app);
    if (teardown) assert.equal(app.sends.length, 1);
    else assert.deepEqual(app.spaces.map(space => space.id), ["two"]);
  }
});

test("confirmation keeps its project target after a space switch and ignores a closed target", async () => {
  for (const removed of [false, true]) {
    const app = await fixture();
    await app.command("close-project");
    app.spaces[0].active = false;
    app.spaces[1].active = true;
    if (removed) app.spaces.shift();
    app.render();
    await app.confirm();
    await settle(app);
    assert.deepEqual(app.spaces.map(space => space.id), ["two"]);
    assert.equal(app.spaces[0].active, true);
    assert.equal(app.calls.filter(([name]) => name === "space.close").length, removed ? 0 : 1);
  }
});

test("confirming a project close rechecks setup before touching tabs", async () => {
  const app = await fixture();
  await app.command("close-project");
  app.spaces[0].tabs.push({ id: "setup", name: "setup", named: true, terminal: "setup-terminal" });
  app.native.push({ address: "setup-terminal", labels: {
    "pbogut.setup": "new-setup", "pbogut.setup.state": "running",
  } });
  await app.confirm();
  await settle(app);
  assert.equal(app.spaces.length, 2);
  assert.ok(app.calls.some(([name, args]) => name === "notify" && args.title === "Project setup is running"));
  assert.ok(app.calls.every(([name]) => name !== "space.close" && name !== "tab.close"));
});

test("confirmed teardown replaces suspended tabs and allows shortcuts even if teardown fails", async () => {
  const app = await fixture(false, [{ id: "dev", name: "dev", named: true }]);
  app.files.set("/project one/herdr-project.json", withTeardown());
  await app.command(suspendCommand(app, null));
  await settle(app);
  await app.command("close-project");
  await settle(app);
  assert.ok(app.snooze.suspended().one);
  await app.confirm();
  await settle(app);
  assert.equal(app.snooze.suspended().one, undefined);
  assert.equal(app.snooze.snoozes().schedule, undefined);
  await app.command("git");
  app.flush();
  teardownResult(app, app.spaces[0], "failed");
  await settle(app);
  assert.deepEqual(app.spaces[0].tabs.map(t => t.name), ["git", "teardown"]);
});

test("teardown runs only on explicit close and success closes its original space", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  app.files.set("/project one/herdr-project.json", withTeardown());
  await app.command("reload-project");
  app.flush();
  assert.ok(creations(app).every(tab => tab.name !== "teardown"));
  for (let i = 0; i < 5; i++) await app.command("close-project");
  await app.confirm();
  await settle(app);
  assert.deepEqual(app.sends[0].spaces[0].tabs.map(tab => tab.name), ["teardown"]);
  assert.deepEqual(app.sends[0].spaces[1].tabs.map(tab => tab.id), ["other"]);
  assert.equal(creations(app).filter(tab => tab.name === "teardown").length, 1);
  await app.command("reload-project");
  await app.command("nvim");
  app.flush();
  const editor = space.tabs.find(tab => tab.name === "nvim");
  assert.ok(editor, "Named-tab shortcuts can launch programs during teardown");
  assert.equal(space.selected, editor.id);
  await app.command("shell");
  app.flush();
  await app.command("nvim");
  app.flush();
  assert.equal(space.selected, editor.id, "Existing named tabs can be focused during teardown");
  assert.equal(creations(app).filter(tab => tab.name === "nvim").length, 1);
  await app.command("shell@two");
  app.flush();
  teardownResult(app, space, "success");
  assert.deepEqual(app.spaces.map(space => space.id), ["two"]);
  assert.equal(app.spaces[0].active, true);
});

test("teardown closes all previous tabs before its script and retries after failure", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  space.tabs.push({ id: "user-teardown", name: "teardown", named: true, panes: 1 });
  app.files.set("/project one/herdr-project.json", withTeardown());
  await app.command("close-project");
  await app.confirm();
  await settle(app);
  const first = space.tabs.find(tab => tab.name === "teardown" && tab.terminal);
  teardownResult(app, space, "failed");
  assert.ok(app.spaces.includes(space));
  assert.ok(space.tabs.includes(first));
  assert.deepEqual(space.tabs.map(tab => tab.id), [first.id]);
  assert.deepEqual(app.sends[0].spaces[0].tabs.map(tab => tab.id), [first.id]);
  app.files.set("/project one/herdr-project.json", withTeardown("fixed.sh"));
  await app.command("close-project");
  await app.confirm();
  await settle(app);
  assert.ok(!space.tabs.some(tab => tab.id === "user-teardown"));
  assert.ok(!space.tabs.some(tab => tab.id === first.id));
  assert.match(app.sends.at(-1).command, /'fixed.sh'/);
  teardownResult(app, space, "success");
  assert.ok(!app.spaces.includes(space));
});

test("invalid close configuration leaves the space intact and can be corrected", async () => {
  const app = await fixture();
  app.files.set("/project one/herdr-project.json", '{"teardown":{}}');
  await app.command("close-project");
  app.flush();
  assert.equal(app.spaces.length, 2);
  assert.deepEqual(creations(app), []);
  assert.match(app.calls.find(([name]) => name === "notify")[1].body, /\/project one\/herdr-project\.json:.*teardown/);
  app.files.set("/project one/herdr-project.json", "{}");
  await app.command("close-project");
  await app.confirm();
  app.flush();
  assert.deepEqual(app.spaces.map(space => space.id), ["two"]);
});

test("a rejected sibling-tab close prevents teardown from starting and permits retry", async () => {
  const app = await fixture();
  app.files.set("/project one/herdr-project.json", withTeardown());
  app.failures.add("tab.close");
  await app.command("close-project");
  await app.confirm();
  await settle(app);
  assert.deepEqual(app.sends, []);
  assert.ok(app.spaces[0].tabs.some(tab => tab.id === "original"));
  assert.match(app.calls.find(([name]) => name === "notify")[1].body, /tab.close unavailable/);
  app.failures.clear();
  await app.command("close-project");
  await app.confirm();
  await settle(app);
  assert.equal(app.sends.length, 1);
  assert.deepEqual(app.sends[0].spaces[0].tabs.map(tab => tab.name), ["teardown"]);
});

test("remote teardown uses its own fallback paths and project overrides remain authoritative", async () => {
  for (const override of [true, false]) {
    const app = await fixture();
    app.spaces[0].machine = "vps";
    app.files.set("vps:/remote/app/herdr-project.json", withTeardown());
    app.files.set("/project one/herdr-project.json", withTeardown("local-only"));
    if (override) app.files.set("vps:/project one/herdr-project.json", "{}");
    await app.command("close-project");
    await app.confirm();
    await settle(app);
    if (override) assert.deepEqual(creations(app), []);
    else assert.ok(app.sends[0].command.startsWith(
      "'exec' 'bash' '/remote/app/mods/pbogut-tabs/teardown.sh' '/remote/app' 'cleanup'\\''s script.sh' "));
  }
});

test("delayed close reads keep their original target and ignore an already closed space", async () => {
  for (const removed of [true, false]) {
    const app = await fixture();
    let resolve;
    app.files.set("/project one/herdr-project.json", new Promise(done => { resolve = done; }));
    await app.command("close-project");
    app.spaces[0].active = false;
    app.spaces[1].active = true;
    if (removed) app.spaces.shift();
    app.render();
    resolve(withTeardown());
    await settle(app);
    if (!removed) {
      await app.confirm();
      await settle(app);
    }
    assert.equal(creations(app).length, removed ? 0 : 1);
    assert.ok(app.calls.every(([name]) => name !== "tab.select"));
    if (!removed) assert.equal(creations(app)[0].space, "one");
  }
});

test("closing the teardown tab keeps the space, while a late success still closes it", async () => {
  for (const success of [true, false]) {
    const app = await fixture();
    const space = app.spaces[0];
    app.files.set("/project one/herdr-project.json", withTeardown());
    await app.command("close-project");
    await app.confirm();
    await settle(app);
    const tab = space.tabs.find(tab => tab.name === "teardown");
    space.tabs = space.tabs.filter(candidate => candidate !== tab);
    if (success) app.coreResults.set(tab.terminal, { labels: { "pbogut.teardown.state": "success" } });
    app.render();
    await settle(app);
    assert.equal(app.spaces.includes(space), !success);
    if (!success) {
      assert.match(app.calls.find(([name]) => name === "notify")[1].body, /interrupted/);
      await app.command("close-project");
      await app.confirm();
      await settle(app);
      assert.equal(creations(app).length, 2);
    }
  }
});

test("Close project adopts surviving teardown and waits for a running setup", async () => {
  for (const kind of ["setup", "teardown"]) {
    const app = await fixture(false, [
      { id: "original", name: "1", named: false },
      { id: "survivor", name: kind, named: true, panes: 1, terminal: "survivor-terminal" },
    ]);
    app.native.push({ address: "survivor-terminal", labels: {
      [`pbogut.${kind}`]: "old-attempt", [`pbogut.${kind}.state`]: "running",
    } });
    await app.command("close-project");
    await settle(app);
    assert.deepEqual(app.reads, []);
    assert.deepEqual(creations(app), []);
    if (kind === "teardown") {
      teardownResult(app, app.spaces[0], "success");
      assert.deepEqual(app.spaces.map(space => space.id), ["two"]);
    } else assert.ok(app.calls.some(([name, args]) => name === "notify" && /setup is running/.test(args.title)));
  }
});

test("fast teardown is identified by its pane before any labels reach the App", async () => {
  const app = await fixture();
  const space = app.spaces[0];
  space.machine = "vps";
  app.files.set("vps:/project one/herdr-project.json", withTeardown());
  app.failures.add("teardown");
  await app.command("close-project");
  await app.confirm();
  app.flush();
  const tab = { id: "fast", name: "teardown", named: true, panes: 1, terminal: "vps/fast-terminal" };
  space.tabs.push(tab);
  app.render();
  app.flush();
  space.tabs = space.tabs.filter(candidate => candidate !== tab);
  app.coreResults.set(tab.terminal, { labels: { "pbogut.teardown.state": "success" } });
  app.render();
  await settle(app);
  assert.deepEqual(app.spaces.map(space => space.id), ["two"]);
  assert.ok(app.calls.every(([name]) => name !== "notify"));
});
