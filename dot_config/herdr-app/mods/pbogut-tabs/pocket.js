import { connect } from "net";
import { home, machines, panes, props, readTextFile, shared, spaces } from "herdr";
import { SNOOZED } from "./folders.js";
import { suspended } from "./snooze-state.js";

// Herdr keeps the previous layout around while reconnecting to a machine.
function availableSpaces() {
  const ready = new Set(machines().filter(m => m.layout === "ready").map(m => m.name));
  return new Map(spaces().filter(s => ready.has(s.machine ?? null)).map(s => [s.id, s]));
}

function snapshot() {
  const live = availableSpaces();
  const saved = suspended();
  const terminals = new Map();
  for (const { tab, terminal } of panes()) {
    if (!terminal) continue;
    if (!terminals.has(tab)) terminals.set(tab, []);
    terminals.get(tab).push(terminal);
  }
  // Only copy display fields. Rows also contain tooltips, paths and search text.
  const rows = [];
  const sidebar = shared("pbogut.spaces.rows") ?? [];
  const groups = new Map();
  for (const { id, projectId, parentSpaceId } of sidebar) {
    if (!projectId || parentSpaceId || !live.has(id)) continue;
    if (!groups.has(projectId) || id < groups.get(projectId)) groups.set(projectId, id);
  }
  for (const row of sidebar) {
    const space = live.get(row.id);
    if (!space) continue;
    const asleep = !!saved[row.id];
    const git = row.projectGit ?? row;
    rows.push({
      id: space.id, machine: space.machine ?? null, name: row.name, folder: row.folder,
      branch: git.branch, color: row.color ?? row.icon?.color ?? null,
      projectId: groups.get(row.projectId) ?? null, parentSpaceId: row.parentSpaceId ?? null,
      childName: row.childName ?? null, ahead: git.ahead, behind: git.behind,
      suspended: asleep, snoozed: row.folder === SNOOZED, progress: row.worktreeProgress,
      canCreateChild: !!row.canCreateChild && !asleep,
      tabs: space.tabs.map(({ id, name }) => ({ id, name, terminals: terminals.get(id) ?? [] })),
    });
  }
  return JSON.stringify({ type: "spaces", spaces: rows });
}

export default class Pocket {
  constructor(cx) {
    this.clients = new Set();
    const options = props();
    this.path = options?.pocketTokenPath ?? `${home()}/.local/state/opencode-pocket/plugin-token`;
    for (const port of options?.pocketPorts ?? [47654, 47655]) this.open(port, cx);
  }

  open(port, cx) {
    cx.spawn(async cx => {
      const client = { ready: false };
      this.clients.add(client);
      try {
        const token = (await readTextFile(this.path))?.trim();
        if (!token || this.closed) return;
        const socket = client.socket = await connect("127.0.0.1", port);
        if (this.closed) return;
        await socket.write(JSON.stringify({ type: "hello", version: 1, token }) + "\n");
        let buffer = "";
        while (!this.closed) {
          let bytes;
          try {
            bytes = await socket.read(4096);
          } catch (error) {
            if (client.ready && /timed out|temporarily unavailable/i.test(String(error))) continue;
            throw error;
          }
          if (!bytes || this.closed) return;
          // Pocket escapes non-ASCII text, so a chunk may end at any byte.
          buffer += String.fromCharCode(...bytes);
          const lines = buffer.split("\n");
          buffer = lines.pop();
          if (buffer.length > 65536) return;
          for (const line of lines) {
            const message = JSON.parse(line);
            if (!client.ready) {
              if (message.type !== "ready") return;
              client.ready = true;
              this.update(cx);
            }
          }
        }
      } catch {
        // Pocket may be stopped or reloading. Never log the handshake.
      } finally {
        this.clients.delete(client);
        client.socket?.close();
        if (!this.closed) cx.timer.after(2000, cx => {
          if (!this.closed) this.open(port, cx);
        });
      }
    });
  }

  update(cx) {
    let latest;
    for (const client of this.clients) {
      if (!client.ready) continue;
      client.latest = latest ??= snapshot();
      this.flush(client, cx);
    }
  }

  flush(client, cx) {
    if (client.writing || client.latest === client.sent) return;
    client.writing = true;
    cx.spawn(async () => {
      try {
        while (this.clients.has(client) && client.latest !== client.sent) {
          const line = client.latest;
          await client.socket.write(line + "\n");
          client.sent = line;
        }
      } catch {
        client.socket.close();
      } finally {
        client.writing = false;
      }
    });
  }

  close() {
    this.closed = true;
    for (const client of this.clients) client.socket?.close();
    this.clients.clear();
  }
}
