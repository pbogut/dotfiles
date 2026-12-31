import assert from "node:assert/strict"
import { after, beforeEach, test } from "node:test"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = mkdtempSync(join(tmpdir(), "location-overrides-"))
after(() => rmSync(root, { recursive: true, force: true }))
const source = new URL("../../../dot_config/opencode/", import.meta.url)
const entry = "plugins/location-overrides/index.ts"
mkdirSync(join(root, "plugins/location-overrides"), { recursive: true })
copyFileSync(new URL(entry, source), join(root, entry))
const { default: plugin } = await import(join(root, entry))
const config = join(root, "location-overrides.jsonc")
beforeEach(() => rmSync(config, { recursive: true, force: true }))

const company = join(root, "company")
const repo = join(company, "repo")
const checkout = join(repo, "feature")
const home = join(root, "home")
const alias = join(home, "Projects")
mkdirSync(home)
mkdirSync(checkout, { recursive: true })
mkdirSync(join(repo, "main"))
mkdirSync(company + "-other")
symlinkSync(company, alias)
const servers = { a: {}, b: {}, c: {}, off: { disabled: true } }

async function setup(directory) {
  let filter
  await plugin.setup({
    location: { directory, project: { canonical: repo } },
    mcp: { transform(fn) { filter = fn } },
  })
  return (input = servers) => {
    const remaining = structuredClone(input)
    filter?.({ list: () => Object.entries(remaining), remove: name => delete remaining[name] })
    return remaining
  }
}

async function visible(directory = checkout) {
  const apply = await setup(directory)
  return apply()
}

test("absent and shipped files leave all servers unchanged", async () => {
  assert.deepEqual(await visible(), servers)
  copyFileSync(new URL("private_location-overrides.jsonc", source), config)
  assert.deepEqual(await visible(), servers)
})

test("parent rules apply to worktrees, regardless of file order or symlink spelling", async () => {
  writeFileSync(config, `{
    "${checkout}": { "mcps": { "disable": ["c"], "enable": ["b"] } },
    // Both checkouts inherit this restriction.
    "${alias}": { "mcps": { "disable": ["a", "b", "unknown",], }, },
    "${repo}/missing": { "mcps": { "disable": "all" } },
  }`)
  assert.deepEqual(await visible(), { b: {}, off: { disabled: true } })
  assert.deepEqual(await visible(join(alias, "repo/feature")), { b: {}, off: { disabled: true } })
  assert.deepEqual(await visible(join(repo, "main")), { c: {}, off: { disabled: true } })
  assert.deepEqual(await visible(company + "-other"), servers)
})

test("~ follows physical ancestry and aliases share exceptions in either order", async t => {
  const original = process.env.HOME
  process.env.HOME = home
  t.after(() => {
    if (original === undefined) delete process.env.HOME
    else process.env.HOME = original
  })
  const entries = [
    ["~", { mcps: { disable: ["b"] } }],
    ["~/Projects", { mcps: { enable: ["a"] } }],
    [company, { mcps: { disable: ["a", "c"] } }],
  ]
  for (const order of [entries, entries.toReversed()]) {
    writeFileSync(config, JSON.stringify(Object.fromEntries(order)))
    assert.deepEqual(await visible(home), { a: {}, c: {}, off: { disabled: true } })
    assert.deepEqual(await visible(alias), { a: {}, b: {}, off: { disabled: true } })
  }
})

test("comments and trailing commas leave quoted text intact", async () => {
  const name = 'x"//text/*ok*/,]'
  writeFileSync(config, `{"/": {/* comment */ "mcps": {"disable": [${JSON.stringify(name)},],},},}`)
  const apply = await setup(checkout)
  assert.deepEqual(apply({ [name]: {}, b: {} }), { b: {} })
})

test("allowlists handle new servers on replay and never enable a disabled server", async () => {
  writeFileSync(config, JSON.stringify({
    "/": { mcps: { disable: ["b"] } },
    [company]: { mcps: { disable: "all", enable: ["a", "off", "missing"] } },
    [repo]: { mcps: { disable: ["a", "b"], enable: ["b"] } },
  }))
  const apply = await setup(checkout)
  assert.deepEqual(apply(), { b: {}, off: { disabled: true } })
  writeFileSync(config, "{}")
  assert.deepEqual(apply({ new: {}, b: {} }), { b: {} })
  assert.deepEqual(await visible(), servers)
})

test("malformed or unreadable files warn and exclude every server", async t => {
  const warn = t.mock.method(console, "warn", () => {})
  for (const text of [
    Buffer.from('{"/work/café":{"mcps":{"disable":"all"}}}', "latin1"),
    "", "{", "[]", "{} junk", "{} {}", "{},null]", "{,}", "{} /*", "{'/':{'mcps':{}}}",
    '{"relative":{"mcps":{}}}',
    '{"/":{"mcps":{"disabled":["a"]}}}',
    '{"/":{"mcps":{"disable":"a"}}}',
    '{"/":{"mcps":{"enable":[,]}}}',
    '{"/":{"mcps":{"enable":[null]}}}',
    '{"/":{"mcps":{"enable":"all"}}}',
    '{"/":{"mcps":{}},"/elsewhere":{"mcp":{}}}',
  ]) {
    writeFileSync(config, text)
    assert.deepEqual(await visible(), {}, String(text))
    assert.equal(warn.mock.callCount(), 1)
    warn.mock.resetCalls()
  }
  rmSync(config)
  mkdirSync(config)
  assert.deepEqual(await visible(), {})
  assert.match(warn.mock.calls[0].arguments[0], /Blocking all MCPs/)
})
