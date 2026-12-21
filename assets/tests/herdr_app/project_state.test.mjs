import assert from "node:assert/strict";
import { test } from "node:test";
import { equal, merge, translate } from "../../../dot_config/herdr-app/mods/pbogut-tabs/project-state.js";

test("the same core uses bare IDs from either end of a remote connection", () => {
  const key = '[null,"space","s1"]';
  const tab = { id: "tab1", name: "shell", panes: ["p1", "p2"], folder: "/work" };
  const state = {
    projects: { s1: true }, names: { s1: null },
    forks: {
      uuid: { id: "uuid", parentSpace: "s1", space: "s2", folder: "/work--ui" },
      launching: { id: "launching", parentSpace: "s1", folder: "/work--api" },
    },
    activity: { s1: { machine: null, lastUsed: 71, reason: "tab" } },
    suspended: { s1: { key, tab: "placeholder", tabs: [tab], machine: null } },
    assignments: { [key]: "other", '[null,"/work/.git"]': "work" },
    snoozes: { [key]: null }, keepAwake: { '[null,"/work"]': true },
  };
  for (const [field, entries] of Object.entries(state)) {
    const viewer = translate(field, entries, null, "desktop");
    const elsewhere = translate(field, entries, null, "elsewhere");
    const combined = { ...entries, ...viewer, ...elsewhere };
    assert.deepEqual(translate(field, combined, "desktop", null), entries);
    assert.deepEqual(translate(field, combined, null, null), entries);
    if (field === "forks") {
      assert.equal(viewer["desktop/uuid"].parentSpace, "desktop/s1");
      assert.equal(viewer["desktop/uuid"].space, "desktop/s2");
      assert.equal(viewer["desktop/uuid"].id, "uuid");
    }
    if (field === "suspended") {
      const saved = viewer["desktop/s1"];
      assert.equal(saved.key, '["desktop","space","desktop/s1"]');
      assert.equal(saved.tab, "desktop/placeholder");
      assert.deepEqual(saved.tabs[0].panes, ["desktop/p1", "desktop/p2"]);
    }
  }
});

test("first import keeps newer activity, existing choices and unrelated document data", () => {
  const local = { activity: { a: { lastUsed: 3 }, b: { lastUsed: 4 } }, names: { a: "old" }, projects: { b: true } };
  const core = { activity: { a: { lastUsed: 5 } }, names: { a: null }, custom: 1 };
  assert.deepEqual(merge(null, local, core), {
    ...core, activity: { ...local.activity, ...core.activity }, projects: { b: true },
  });
});

test("a stale client cannot undo a wake, re-snooze or overwrite another client's activity", () => {
  const base = { suspended: { one: { tab: "p1" } }, activity: { two: { lastUsed: 1 } }, snoozes: { one: null, two: 4 } };
  const local = { ...base, activity: { two: { lastUsed: 3 } }, snoozes: { two: "returned" } };
  const core = { activity: { two: { lastUsed: 6 } }, snoozes: { one: null, two: 7 }, names: { three: "x" } };
  assert.deepEqual(merge(base, local, core), { ...core, snoozes: { two: 7 } });
  assert.ok(equal({ a: true, b: null }, { b: null, a: true }));
});

test("a manual extension survives concurrent automatic expiry and bell clearing", () => {
  const base = { snoozes: { a: 10, b: 10 } };
  const extended = { snoozes: { a: 20, b: null } };
  const expired = { snoozes: { a: "returned" } };
  assert.deepEqual(merge(base, extended, expired), extended);
  assert.deepEqual(merge(base, expired, extended), extended);
});
