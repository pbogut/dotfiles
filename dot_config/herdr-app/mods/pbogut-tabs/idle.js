import { agents, exec, machines, panes, terminals } from "herdr";

// null means the project isn't safe to suspend. An empty list needs no RPC.
export function idleEditors(space, starting, placeholder) {
  if (space.active || (space.status && space.status !== "idle")) return null;
  if (!machines().some(m => m.name === (space.machine ?? null) && m.layout === "ready")) return null;
  if (agents().some(a => a.space === space.id && a.status !== "idle")) return null;

  const all = panes();
  const records = new Map(terminals().map(t => [t.address, t]));
  const editors = [];
  for (const tab of space.tabs) {
    if (tab.id === placeholder) continue;
    const parts = all.filter(p => p.tab === tab.id);
    // At startup the layout can arrive before the core's terminal records.
    if (!parts.length || parts.length !== tab.panes) return null;
    const namedEditor = tab.named && tab.name === "nvim";
    const before = editors.length;
    for (const pane of parts) {
      const terminal = records.get(pane.terminal);
      if (terminal?.state !== "live") return null;
      const labels = terminal.labels ?? {};
      if (labels["pbogut.setup.state"] === "running" || labels["pbogut.teardown.state"] === "running")
        return null;
      if ((labels["pbogut.task"] || labels["pbogut.task.state"] || starting.has(pane.terminal)) &&
          !["success", "failed"].includes(labels["pbogut.task.state"])) return null;
      if (pane.program?.key === "nvim" || terminal.program?.key === "nvim" ||
          terminal.foreground?.name === "nvim" || (namedEditor && parts.length === 1))
        editors.push(pane.terminal);
    }
    if (namedEditor && editors.length === before) return null;
  }
  return editors;
}

export async function editorsClean(space, appHome, editors) {
  if (!editors.length) return true;
  const prefix = space.machine ? `${space.machine}/` : "";
  const local = id => id.startsWith(prefix) ? id.slice(prefix.length) : id;
  try {
    // Older helpers treat unknown flags as filenames. Without an inherited
    // space ID they exit before trying to open or focus anything.
    const result = await exec("env", [
      "-u", "HERDR_APP_SPACE_ID", `HERDR_APP_HOME=${appHome}`,
      "herdr-app-vim", "--check-clean", local(space.id), ...editors.map(local),
    ], { on: space.machine ?? null, timeout: 5000 });
    return result.code === 0;
  } catch {
    return false;
  }
}
