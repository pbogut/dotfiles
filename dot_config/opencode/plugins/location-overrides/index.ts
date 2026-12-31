import type { Plugin } from "@opencode/plugin"
import { readFile, realpath } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute } from "node:path"

const file = new URL("../../location-overrides.jsonc", import.meta.url)
type Rule = { path: string; disable: "all" | string[]; enable: string[] }

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseJSONC(text: string): unknown {
  // Keep quoted strings intact so comment markers and commas in paths are literal.
  const tokens = /"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*.*?\*\/|[\w.+-]+|[^ \t\r\n]/gs
  const json: string[] = []
  for (const [token] of text.matchAll(tokens)) {
    if (token.startsWith("//") || token.startsWith("/*")) continue
    if (token === '"') throw new SyntaxError("Unterminated string")
    if ((token === "}" || token === "]") && json.at(-1) === ",") {
      // Only a value can have a trailing comma. Keep invalid forms like [,] invalid.
      if (!["[", "{", ","].includes(json.at(-2) ?? "")) json.pop()
    }
    json.push(token)
  }
  return JSON.parse(json.join(" "))
}

function serverNames(value: unknown = []): string[] {
  if (!Array.isArray(value) || !value.every(name => typeof name === "string" && name.trim())) {
    throw new Error("Expected an array of MCP names")
  }
  return value
}

async function loadRules(directory: string) {
  const bytes = await readFile(file).catch(error => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (!bytes) return []
  const parsed = parseJSONC(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  if (!isObject(parsed)) throw new Error("Expected one object keyed by location")
  const entries = Object.entries(parsed)
  if (!entries.length) return []
  const location = await realpath(directory)
  const rules = new Map<string, Rule>()
  for (const [key, entry] of entries) {
    const path = key === "~" || key.startsWith("~/") ? homedir() + key.slice(1) : key
    if (!isAbsolute(path) || !isObject(entry) || Object.keys(entry).length !== 1 || !isObject(entry.mcps)) {
      throw new Error(`Expected an absolute or home path with an "mcps" object: ${key}`)
    }
    const { disable, enable, ...extra } = entry.mcps
    if (Object.keys(extra).length) throw new Error(`Unknown mcps setting at ${key}`)
    const excluded = disable === "all" ? "all" : serverNames(disable)
    const allowed = serverNames(enable)
    const root = await realpath(path).catch(error => {
      // Other machines and removed worktrees may not have this directory.
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (!root || (root !== "/" && root !== location && !location.startsWith(root + "/"))) continue

    // Symlink aliases share one level, including its explicit exceptions.
    const rule: Rule = rules.get(root) ?? { path: root, disable: [], enable: [] }
    if (excluded === "all") rule.disable = "all"
    else if (rule.disable !== "all") rule.disable.push(...excluded)
    rule.enable.push(...allowed)
    rules.set(root, rule)
  }
  return [...rules.values()].sort((a, b) => a.path.length - b.path.length)
}

export default {
  id: "location-overrides",
  async setup(ctx) {
    const rules = await loadRules(ctx.location.directory).catch((error): Rule[] => {
      console.warn(`[location-overrides] Blocking all MCPs: ${file.pathname}: ${error.message}`)
      return [{ path: "/", disable: "all", enable: [] }]
    })
    if (!rules.length) return

    await ctx.mcp.transform(editor => {
      for (const [name] of editor.list()) {
        let excluded = false
        for (const { disable, enable } of rules) {
          if (disable === "all" || disable.includes(name)) excluded = true
          if (enable.includes(name)) excluded = false
        }
        if (excluded) editor.remove(name)
      }
    })
  },
} satisfies Plugin.Plugin
