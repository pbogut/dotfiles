import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";
import { fields } from "../../../dot_config/herdr-app/mods/pbogut-tabs/project-state.js";

const root = new URL("../../../dot_config/herdr-app/mods/pbogut-tabs/", import.meta.url);
const plain = x => JSON.parse(JSON.stringify(x));

async function client(core, on = null) {
  const prefix = on ? `${on}/` : "";
  const storage = new Map(), shared = new Map();
  const activity = { records: {}, replace(records) { this.records = records; } };
  const context = vm.createContext({ localStorage: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value),
  } });
  const machine = { name: on, layout: "ready", renames: [], reads: 0 };
  const space = { id: prefix + "s1", machine: on, folder: "/project", tabs: [{ id: prefix + "placeholder" }] };
  const api = {
    home: () => "/home", openOverlay: assert.fail, terminals: () => [],
    appHome: () => "/test", shared: key => shared.get(key), setShared: (key, value) => shared.set(key, plain(value)),
    spaces: () => [space], machines: () => [machine], notify: assert.fail,
    run(command, args) {
      assert.equal(command, "space.rename");
      assert.equal(core.value.names.s1.to, args.name);
      machine.renames.push(args.id);
    },
    exec: async (cmd, [script, ...args]) => {
      if (cmd === "/home/.scripts/herdr-app-child-worktree") {
        if (script === "prepare") return machine.prepare(JSON.parse(args[0]));
        assert.equal(script, "inspect");
        return { code: 0, stdout: JSON.stringify(machine.checkout) };
      }
      assert.equal(cmd, "node");
      assert.equal(script, "/test/mods/pbogut-tabs/documents.mjs");
      const request = JSON.parse(args.join(""));
      assert.equal(request.on, on);
      if (request.layout) return { code: 0, stdout: JSON.stringify(core.layout) };
      if (request.version === undefined) {
        machine.reads++;
        return { code: 0, stdout: JSON.stringify(core) };
      }
      if (request.version !== core.version) return { code: 0, stdout: '{"conflict":true}' };
      core.value = request.value;
      const version = ++core.version;
      if (machine.loseReply) throw new Error("Lost reply");
      return { code: 0, stdout: JSON.stringify({ version }) };
    },
  };
  const modules = { herdr: new vm.SyntheticModule(Object.keys(api), function () {
    for (const [k,v] of Object.entries(api)) this.setExport(k,v);
  }, { context }) };
  for (const name of ["project-state.js", "documents.js", "forks.js", "project.js", "roles.js", "hints.js", "definition.js"])
    modules["./"+name] = new vm.SourceTextModule(await readFile(new URL(name, root), "utf8"), { context });
  const main = modules["./documents.js"];
  await main.link(name => modules[name]);
  await main.evaluate();
  const links = modules["./forks.js"];
  await links.link(name => modules[name]);
  await links.evaluate();
  const connect = () => new main.namespace.MachineDocument(on, activity);
  const doc = connect();
  const documents = new main.namespace.default(activity);
  documents.documents.set(on, doc);
  const attach = () => links.namespace.attachWorktree(space, { home: "/home" }, documents);
  const create = request => links.namespace.handleFork(
    `create-child-worktree@${encodeURIComponent(JSON.stringify(request))}`, documents);
  return { connect, doc, attach, create, shared, activity, space, machine, Main: main.namespace.default };
}

test("worktree links survive both orders of project and layout updates", async () => {
  for (const field of ["space", "parentSpace"]) {
    const child = field === "space";
    const record = { id: "uuid", space: child ? "s1" : "other", folder: "/child", identity: "child", branch: "cart--tax",
      parentSpace: child ? "other" : "s1", parentProject: "/parent", parentFolder: "/parent", parentIdentity: "parent",
      parentBranch: "cart", commonDir: "/.bare" };
    const folder = child ? record.folder : record.parentProject;
    const core = { version: 1, value: { projects: { s1: true }, forks: { uuid: record } } };
    const host = await client(core);
    const viewer = await client(core, "box");
    const delayed = await client(core, "desk");
    for (const c of [host, viewer, delayed]) {
      c.space.folder = folder;
      c.machine.checkout = { folder, commonDir: record.commonDir, identity: child ? "child" : "parent",
        branch: child ? record.branch : record.parentBranch };
      await c.doc.sync();
    }
    host.space.id = "s2";
    core.layout = [{ id: "s2", folder }];
    host.shared.set(fields.projects, { s1: true, s2: true });
    await host.attach();
    assert.equal(core.value.forks.uuid[field], "s2");
    await viewer.doc.sync(true);
    assert.equal(viewer.shared.get(fields.forks)["box/uuid"][field], "box/s2");
    assert.equal(viewer.space.id, "box/s1");
    await viewer.attach();
    assert.equal(core.value.forks.uuid[field], "s2");

    // The other viewer missed s2 opening and closing. Its new space is
    // already published, but its local projects document still points to s1.
    assert.equal(delayed.shared.get(fields.forks)["desk/uuid"][field], "desk/s1");
    delayed.space.id = "desk/s3";
    delayed.machine.checkout.branch = "experiment";
    core.layout = [{ id: "s3", folder }];
    delayed.shared.set(fields.projects, { "desk/s1": true, "desk/s3": true });
    await delayed.attach();
    assert.deepEqual(core.value.forks.uuid, { ...record, [field]: "s3" });
  }
});

test("migrate on the original device, wake elsewhere, keep a disconnected cache from resurrecting tabs", async () => {
  const core = { version: 0, value: null };
  const host = await client(core);
  const viewer = await client(core, "box");
  await viewer.doc.sync();
  host.shared.set(fields.projects, { s1: true, closed: true });
  host.shared.set(fields.suspended, { s1: { machine: null, key: '[null,"/project"]', tab: "placeholder",
    tabs: [{ id: "original", panes: ["p1"] }] } });
  host.shared.set(fields.snoozes, { '[null,"/project"]': null });
  await host.doc.sync();
  assert.deepEqual(core.value.projects, { s1: true });
  await viewer.doc.sync(true);
  assert.equal(viewer.shared.get(fields.suspended)["box/s1"].tabs[0].id, "box/original");
  viewer.shared.set(fields.suspended, {});
  viewer.shared.set(fields.snoozes, {});
  await viewer.doc.sync();
  await host.connect().sync();
  assert.deepEqual(host.shared.get(fields.suspended), {});
  assert.deepEqual(host.shared.get(fields.snoozes), {});
  assert.equal(core.version, 2);
});

test("adopting a project transfers an existing space snooze to the worktree", async () => {
  const core = { version: 1, value: { projects: { s1: true } } };
  const viewer = await client(core, "box");
  viewer.shared.set(fields.snoozes, { '["box","space","box/s1"]': null });
  await viewer.doc.sync();
  assert.deepEqual(core.value.snoozes, { '[null,"/project"]': null });
  assert.deepEqual(viewer.shared.get(fields.snoozes), { '["box","/project"]': null });
});

test("only the writer of a confirmed rename intent changes the layout", async () => {
  const core = { version: 1, value: { names: { s1: "initial" } } };
  const viewer = await client(core, "box"), host = await client(core);
  await Promise.all([viewer.doc.sync(), host.doc.sync()]);
  viewer.space.name = host.space.name = "initial";
  viewer.shared.set(fields.names, { "box/s1": { from: "initial", to: "new", at: 1 } });
  await viewer.doc.sync();
  host.shared.set(fields.names, { s1: null });
  await host.doc.sync();
  assert.equal(core.value.names.s1.to, "new");
  assert.deepEqual(viewer.machine.renames, ["box/s1"]);
  assert.deepEqual(host.machine.renames, []);
});

test("a stale write merges changes and preserves the machine's other settings", async () => {
  const core = { version: 0, value: null };
  const host = await client(core);
  const viewer = await client(core, "box");
  await Promise.all([host.doc.sync(), viewer.doc.sync()]);
  viewer.shared.set(fields.assignments, { '["box","/git"]': "work", '[null,"/git"]': "personal" });
  host.shared.set(fields.keepAwake, { '[null,"/work"]': true });
  await Promise.all([host.doc.sync(), viewer.doc.sync()]);
  assert.deepEqual(core.value.assignments, { '[null,"/git"]': "work" });
  assert.deepEqual(core.value.keepAwake, { '[null,"/work"]': true });
  await viewer.doc.sync(true);
  assert.equal(viewer.shared.get(fields.assignments)['[null,"/git"]'], "personal");
  assert.equal(viewer.shared.get(fields.keepAwake)['["box","/work"]'], true);
  assert.equal(core.version, 2);
});

test("a completed parent rebase between reservation attempts invalidates the original preview", async () => {
  const parent = { identity: "child", folder: "/project", prefix: "/cart--tax--", commonDir: "/.bare",
    branch: "cart--tax", head: "before" };
  const fork = { ...parent, id: "uuid", space: "s1", parentSpace: "root" };
  const core = { version: 1, value: { projects: { s1: true }, forks: { uuid: fork } } };
  const host = await client(core), viewer = await client(core, "box");
  await Promise.all([host.doc.sync(), viewer.doc.sync()]);
  let attempts = 0;
  host.machine.prepare = async request => {
    assert.deepEqual(request.parent, parent);
    if (++attempts === 2) return { code: 1, stderr: "The parent changed." };
    await viewer.doc.sync(true, value => {
      value.forks.uuid = { ...value.forks.uuid, lastUpdate: { childTip: "after" } };
    });
    const proposal = { id: "new", folder: parent.prefix + "rate", branch: "cart--tax--rate",
      commonDir: parent.commonDir, parentIdentity: parent.identity, baseCommit: parent.head };
    return { code: 0, stdout: JSON.stringify(proposal) };
  };
  await assert.rejects(host.create({ space: "s1", machine: null, parent, name: "rate" }), /parent changed/);
  assert.equal(attempts, 2);
  assert.equal(core.value.forks.uuid.lastUpdate.childTip, "after");
  assert.equal(core.value.pendingForks, undefined);
});

test("events during a write only trigger another read for a newer Core version", async () => {
  const core = { version: 0, value: null };
  const viewer = await client(core, "box");
  const app = new viewer.Main(viewer.activity);
  app.documents.set("box", viewer.doc);
  const tasks = [];
  const cx = { spawn: fn => tasks.push(fn({ notify() {} })) };
  await viewer.doc.sync();
  viewer.shared.set(fields.projects, { "box/s1": true });
  app.update(cx);
  app.changed('documents@["box",1]');
  await Promise.all(tasks);
  app.update(cx);
  assert.equal(viewer.machine.reads, 1);
  viewer.shared.set(fields.keepAwake, { '["box","/project"]': true });
  app.update(cx);
  core.value.names = { s1: "peer" };
  core.version++;
  app.changed(`documents@["box",${core.version}]`);
  await Promise.all(tasks);
  app.update(cx);
  await Promise.all(tasks);
  assert.equal(viewer.machine.reads, 2);
  assert.equal(viewer.shared.get(fields.names)["box/s1"], "peer");
});

test("an idle check and a manual wake cannot both claim the same space", async () => {
  const core = { version: 0, value: null };
  const clients = await Promise.all([client(core), client(core, "box")]);
  const apps = clients.map(c => new c.Main(c.activity));
  const tasks = [];
  for (const app of apps) app.update({ spawn: f => tasks.push(f({ notify() {} })) });
  await Promise.all(tasks);
  const attempts = await Promise.allSettled(apps.map((app,i) => app.claim(clients[i].space)));
  const failed = attempts.findIndex(r => r.status === "rejected");
  assert.match(attempts[failed].reason.message, /Another client/);
  await attempts[1-failed].value.release();
  const claim = await apps[failed].claim(clients[failed].space);
  await claim.release();
  assert.deepEqual(core.value.busy, {});
});

test("remote wake waits for the suspending client's hook", async () => {
  const core = { version: 0, value: null };
  const host = await client(core);
  const viewer = await client(core, "box");
  const a = new host.Main(host.activity), b = new viewer.Main(viewer.activity);
  a.documents.set(null, host.doc);
  b.documents.set("box", viewer.doc);
  const owner = await a.claim(host.space, false);
  let waited = false;
  const next = await b.claim(viewer.space, true, { async sleep() {
    waited = true;
    await owner.release();
    await viewer.doc.sync(true);
  } });
  assert.ok(waited);
  await next.release();
});

test("a lost reply after saving the snapshot cannot leave running tabs suspended", async () => {
  const core = { version: 0, value: null };
  const viewer = await client(core, "box");
  const app = new viewer.Main(viewer.activity);
  app.documents.set("box", viewer.doc);
  const claim = await app.claim(viewer.space, false);
  viewer.shared.set(fields.suspended, { "box/s1": {
    key: '["box","/project"]', tab: "box/placeholder", tabs: [{ id: "box/t", panes: ["box/p"] }],
  } });
  viewer.machine.loseReply = true;
  await assert.rejects(claim.commit(), /Lost reply/);
  assert.equal(core.value.suspended.s1.tab, "placeholder");
  viewer.shared.set(fields.suspended, {});
  viewer.machine.loseReply = false;
  claim.cancel("box/placeholder");
  await claim.release();
  assert.deepEqual(core.value.suspended, {});
  assert.deepEqual(viewer.shared.get(fields.suspended), {});
});

test("a cancelled suspension survives a disconnect and an app restart until Core confirms cleanup", async () => {
  const core = { version: 0, value: null };
  const viewer = await client(core, "box");
  const app = new viewer.Main(viewer.activity);
  app.documents.set("box", viewer.doc);
  const claim = await app.claim(viewer.space, false);
  viewer.shared.set(fields.suspended, { "box/s1": {
    key: '["box","/project"]', tab: "box/placeholder", tabs: [{ id: "box/t", panes: ["box/p"] }],
  } });
  viewer.machine.loseReply = true;
  await assert.rejects(claim.commit(), /Lost reply/);
  viewer.machine.layout = "offline";
  claim.cancel("box/placeholder");
  viewer.shared.set(fields.suspended, {});
  await assert.rejects(claim.release(), /unavailable/);
  assert.ok(core.value.suspended.s1);
  viewer.machine.layout = "ready";
  viewer.machine.loseReply = false;
  await viewer.connect().sync();
  assert.deepEqual(core.value.suspended, {});
  assert.deepEqual(core.value.busy, {});
  assert.deepEqual(viewer.shared.get(fields.suspended), {});
});
