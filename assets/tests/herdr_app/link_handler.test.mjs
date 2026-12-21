import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../../../dot_config/herdr-app/mods/pbogut-links/", import.meta.url);
const source = { terminal: "clicked", pane: "split-right", tab: "chat", space: "s1", cwd: "/clicked/repo", machine: null };
const file = { kind: "file", raw: "./src/main.js:12:8", path: "/clicked/repo/src/main.js", line: 12, column: 8 };

async function fixture(exec = async () => ({ code: 0 })) {
  const calls = [], notices = [];
  const context = vm.createContext({});
  const host = {
    appHome: () => "/test/app",
    exec: async (...args) => { calls.push(structuredClone(args)); return exec(...args); },
    notify: notice => notices.push(structuredClone(notice)),
    focused: () => { throw new Error("Must not use the focused terminal"); },
  };
  const herdr = new vm.SyntheticModule(Object.keys(host), function () {
    for (const [name, value] of Object.entries(host)) this.setExport(name, value);
  }, { context });
  const helper = new vm.SourceTextModule(await readFile(new URL("open-file.js", root), "utf8"), { context });
  const handler = new vm.SourceTextModule(await readFile(new URL("link.js", root), "utf8"), { context });
  await handler.link(name => ({ herdr, "./open-file.js": helper })[name]);
  await handler.evaluate();
  return { handleLink: handler.namespace.handleLink, openFileHint: helper.namespace.openFileHint, calls, notices };
}

for (const mime of ["image/png", "application/pdf", "audio/mpeg", "video/mp4"]) {
  test(`${mime} hints use xdg-open on the pane's machine even without an extension`, async () => {
    const { openFileHint, calls, notices } = await fixture(async cmd => cmd === "file"
      ? { code: 0, stdout: `${mime}\n` } : { code: 0 });
    await openFileHint({ path: "-preview" }, { ...source, machine: "server" });
    assert.equal(calls[0][1].at(-1), "/clicked/repo/-preview");
    assert.equal(calls[0][2].on, "server");
    assert.deepEqual(calls.slice(1), [["xdg-open", ["/clicked/repo/-preview"], { on: "server" }]]);
    assert.deepEqual(notices, []);
  });
}

test("JSON hints still open in Neovim even with a .pdf extension", async () => {
  const { openFileHint, calls, notices } = await fixture(async cmd => cmd === "file"
    ? { code: 0, stdout: "application/json\n" } : { code: 0 });
  await openFileHint({ path: "data.pdf" }, source);
  assert.deepEqual(calls.at(-1)[1].slice(-3), ["herdr-app-vim", "--", "data.pdf"]);
  assert.deepEqual(notices, []);
});

test("absolute source hints keep line jumps and failed image launches never fall back to Neovim", async () => {
  const { openFileHint, calls, notices } = await fixture(async (cmd, args) => {
    if (cmd === "file") return { code: 0, stdout: args.at(-1) === file.path ? "text/plain\n" : "image/png\n" };
    if (cmd === "xdg-open") return { code: 1, stderr: "Viewer failed\n" };
    return { code: 0 };
  });
  await openFileHint(file, source);
  assert.deepEqual(calls.at(-1)[1].slice(-5), ["herdr-app-vim", "--line", "12", "--", file.path]);
  await openFileHint({ path: "/tmp/preview.png" }, source);
  assert.equal(calls.at(-1)[0], "xdg-open");
  assert.equal(notices[0].body, "Viewer failed");
});

test("native clicks open the clicked split's space and cwd through the named Neovim helper", async () => {
  const { handleLink, calls, notices } = await fixture();
  assert.equal(await handleLink({ link: file, source }), "handled");
  assert.deepEqual(calls, [["env", [
    "HERDR_APP_HOME=/test/app", "HERDR_APP_SPACE_ID=s1", "herdr-app-vim",
    "--line", "12", "--", "/clicked/repo/src/main.js",
  ], { cwd: "/clicked/repo", on: null }]]);
  assert.deepEqual(notices, []);
});

test("remote unresolved paths retain source machine and cwd, with line suffixes removed", async () => {
  for (const raw of ["./src/main.js:12:8", "./src/main.js:12-15", "./src/main.js#L12-L15"]) {
    const { handleLink, calls } = await fixture();
    assert.equal(await handleLink({
      link: { ...file, path: null, raw },
      source: { ...source, space: "server/s2", machine: "server", cwd: "/srv/clicked" },
    }), "handled");
    assert.deepEqual(calls, [["env", [
      "HERDR_APP_SPACE_ID=s2", "herdr-app-vim", "--line", "12", "--", "./src/main.js",
    ], { cwd: "/srv/clicked", on: "server" }]]);
  }
});

test("remote file URIs decode paths without interpreting shell syntax", async () => {
  const { handleLink, calls } = await fixture();
  assert.equal(await handleLink({
    link: { kind: "file", raw: "file:///srv/a%20file%3Btouch%20oops.js", path: null },
    source: { ...source, machine: "server" },
  }), "handled");
  assert.equal(calls[0][1].at(-1), "/srv/a file;touch oops.js");
});

test("remote plain paths use native trailing-period normalization before coordinates", async () => {
  for (const [raw, line, expected] of [
    ["./src/main.js:12.", 12, "./src/main.js"],
    ["./src/main.js.", undefined, "./src/main.js"],
    ["./src/main.js..", undefined, "./src/main.js."],
    ["./src/main.js,", undefined, "./src/main.js,"],
    ["./src/main.js!:12.", 12, "./src/main.js!"],
    ["./src/main.js#L12-L15.", 12, "./src/main.js"],
    ["./src/main.js:12-L15.", 12, "./src/main.js"],
    ["./src/main.js:0.", undefined, "./src/main.js"],
    ["./src/main.js#L0.", undefined, "./src/main.js#L0"],
    ["./src/main.js:5#L12.", 12, "./src/main.js:5"],
  ]) {
    const { handleLink, calls } = await fixture();
    assert.equal(await handleLink({
      link: { kind: "file", raw, path: null, line }, source: { ...source, machine: "server" },
    }), "handled");
    assert.equal(calls[0][1].at(-1), expected, raw);
  }
});

test("remote file URI forms strip metadata before decoding, retaining escaped filename punctuation", async () => {
  for (const [raw, expected] of [
    ["file:/srv/main.js", "/srv/main.js"],
    ["file:///srv/main.js#fragment", "/srv/main.js"],
    ["FILE://LOCALHOST/srv/main.js?query#fragment", "/srv/main.js"],
    ["file:/srv/main%23part%3F.js?ignored%GG", "/srv/main#part?.js"],
    ["file:///srv/main.js:12.", "/srv/main.js:12."],
  ]) {
    const { handleLink, calls } = await fixture();
    assert.equal(await handleLink({
      link: { kind: "file", raw, path: null }, source: { ...source, machine: "server" },
    }), "handled");
    assert.equal(calls[0][1].at(-1), expected, raw);
  }
  for (const raw of ["file:///srv/a%", "file:/srv/%GG", "file:///srv/%FF", "file://elsewhere/srv/main.js"]) {
    const { handleLink, calls } = await fixture();
    assert.equal(await handleLink({
      link: { kind: "file", raw, path: null }, source: { ...source, machine: "server" },
    }), "pass");
    assert.deepEqual(calls, []);
  }
});

test("remote home paths expand using the clicked machine, not the desktop", async () => {
  const { handleLink, calls } = await fixture(async cmd => cmd === "sh"
    ? { code: 0, stdout: "/home/remote" } : { code: 0 });
  assert.equal(await handleLink({
    link: { ...file, raw: "~/repo/main.js:12", path: null },
    source: { ...source, machine: "server" },
  }), "handled");
  assert.deepEqual(calls[0], ["sh", ["-c", 'printf "%s" "$HOME"'], { on: "server" }]);
  assert.equal(calls[1][1].at(-1), "/home/remote/repo/main.js");
});

test("verified filenames with literal numeric suffixes are not rewritten", async () => {
  const { handleLink, calls } = await fixture();
  assert.equal(await handleLink({
    link: { kind: "file", raw: "./src/a.js:12", path: "/clicked/repo/src/a.js:12" }, source,
  }), "handled");
  assert.equal(calls[0][1].at(-1), "/clicked/repo/src/a.js:12");
  assert.ok(!calls[0][1].includes("--line"));
});

test("URLs, unknown kinds, missing source context and unsupported paths pass to native fallback", async () => {
  const { handleLink, calls } = await fixture();
  for (const click of [
    { link: { kind: "url", raw: "https://x.test", url: "https://x.test" }, source },
    { link: { kind: "other" }, source },
    { link: file, source: { ...source, space: null } },
    { link: { ...file, path: "./src/main.js" }, source: { ...source, cwd: null } },
    { link: { ...file, path: null }, source },
    { link: { ...file, path: null, raw: "file://elsewhere/a.js" }, source: { ...source, machine: "server" } },
    { link: { ...file, path: null, raw: "$UNKNOWN/a.js" }, source: { ...source, machine: "server" } },
  ]) assert.equal(await handleLink(click), "pass");
  assert.deepEqual(calls, []);
});

test("launcher failures show an error and consume the click without launching another opener", async () => {
  for (const exec of [
    async () => ({ code: 1, stderr: "Neovim failed\n" }),
    async () => { throw new Error("Connection failed"); },
  ]) {
    const { handleLink, notices } = await fixture(exec);
    assert.equal(await handleLink({ link: file, source }), "handled");
    assert.equal(notices.length, 1);
    assert.equal(notices[0].level, "error");
    assert.match(notices[0].body, /failed/);
  }
});

test("layout and manifest register the named handler for files", async () => {
  const layout = JSON.parse(await readFile(new URL("../../layouts/pbogut.json", root), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("mod.json", root), "utf8"));
  assert.ok(layout.link_handlers.includes("pbogut-links"));
  assert.deepEqual(manifest.link_handlers, [{ kind: "file", pattern: "." }]);
});
