import { randomUUID } from "crypto";
import { connect } from "net";
import { home, machines, panes, props, readTextFile, shared, spaces } from "herdr";
import { SNOOZED } from "./folders.js";
import { handleFork } from "./forks.js";
import { roleOf } from "./roles.js";
import { suspended } from "./snooze-state.js";

export class PocketError extends Error {}

// Helper stderr and invalid project settings can contain command lines.
function publicError(error, action) {
  if (error instanceof PocketError) return error.message;
  const reason = String(error.message ?? error);
  if (/^The (parent|child worktree list|child worktree reservation|project closed)/.test(reason))
    return "The project or worktree changed. Preview the child again.";
  if (/^(Another worktree|The destination already|The branch already)/.test(reason))
    return "The child folder or branch is already in use.";
  if (/^(Open a Git project|Open the worktree root|Check out a named branch)/.test(reason))
    return "Open the worktree root as a project on a named branch.";
  if (/^(Finish |Reopen |Wait for )/.test(reason))
    return "Check the parent worktree and finish any pending operation first.";
  if (action === "open") return "Herdr could not open the OpenCode tab.";
  return "Herdr could not complete the request. Check the project and its machine.";
}

// A reconnected layout can arrive before the owning Core's suspension plans.
function availableSpaces(documents) {
  const ready = new Set(machines().filter(m => m.layout === "ready" && documents.ready(m.name)).map(m => m.name));
  return new Map(spaces().filter(s => ready.has(s.machine ?? null)).map(s => [s.id, s]));
}

function snapshot({ documents, suspension }) {
  const live = availableSpaces(documents);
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
    // The saved plan clears just before the restore releases its Core claim.
    const asleep = !!saved[row.id] || !!suspension.busy.get(row.id)?.restoring;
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
  constructor(tabs, cx) {
    this.tabs = tabs;
    this.clients = new Set();
    const options = props();
    this.path = options?.pocketTokenPath ?? `${home()}/.local/state/opencode-pocket/plugin-token`;
    for (const port of options?.pocketPorts ?? [47654, 47655]) this.open(port, cx);
  }

  open(port, cx) {
    cx.spawn(async cx => {
      const client = { ready: false, previews: new Map(), pending: 0, replies: [] };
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
            if (line.length > 65536) return;
            const message = JSON.parse(line);
            if (!client.ready) {
              if (message.type !== "ready") return;
              client.ready = true;
              this.update(cx);
            } else if (message.type === "request" && typeof message.id === "string") {
              if (client.pending + client.replies.length >= 64) return;
              this.respond(client, message, cx);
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

  respond(client, message, cx) {
    client.pending++;
    cx.spawn(async cx => {
      const reply = { type: "result", id: message.id };
      try {
        reply.result = await this.request(client, message, cx);
      } catch (error) {
        reply.error = publicError(error, message.action);
      } finally {
        client.pending--;
      }
      if (!this.clients.has(client)) return;
      client.replies.push(JSON.stringify(reply));
      this.flush(client, cx);
    });
  }

  target(spaceId, waking = false) {
    const space = availableSpaces(this.tabs.documents).get(spaceId);
    if (!space) throw new PocketError("The space is no longer available.");
    const tabs = this.tabs;
    tabs.checkHooks(space);
    if (!waking && (suspended()[spaceId] || tabs.suspension.busy.has(spaceId) || tabs.documents.busy(space)))
      throw new PocketError("Wake the space and wait for it to be available.");
    return space;
  }

  async request(client, { action, spaceId, slot, name, previewId, openCode }, cx) {
    const tabs = this.tabs;
    const previews = client.previews;
    if (action === "create") {
      if (typeof openCode !== "boolean") throw new PocketError("Specify whether to open OpenCode.");
      const saved = previews.get(previewId);
      if (!saved || saved.request.space !== spaceId || Date.now() >= saved.expires)
        throw new PocketError("Preview this child worktree again before creating it.");
      previews.delete(previewId);
      this.target(spaceId);
      const command = `create-child-worktree@${encodeURIComponent(JSON.stringify(saved.request))}`;
      const child = await handleFork(command, tabs.documents, {
        background: true,
        launch: project => tabs.openPocketChild({ ...project, openCode }, cx),
      });
      return { ...(child ? { spaceId: child } : { branch: saved.branch }), slot: openCode ? "oc-1" : null };
    }
    this.target(spaceId, action === "wake");
    if (action === "wake") {
      if (suspended()[spaceId] || tabs.suspension.busy.has(spaceId))
        tabs.suspension.start(spaceId, null, cx, undefined, true);
      return { spaceId };
    }
    if (action === "open") {
      if (typeof slot !== "string" || !slot.startsWith("oc-") || roleOf(slot) !== slot)
        throw new PocketError("Choose a numbered OpenCode slot such as oc-1.");
      tabs.queueTab({ space: spaceId, role: slot, background: true }, cx);
      return { spaceId, slot };
    }
    if (action === "preview") {
      if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name))
        throw new PocketError("Start with a letter or digit. Use letters, digits, hyphens or underscores.");
      const { preview, request } = await handleFork(`new-child-worktree@${spaceId}`, tabs.documents,
        { previewName: name });
      const id = randomUUID();
      if (previews.size >= 32) previews.delete(previews.keys().next().value);
      previews.set(id, { request, branch: preview.branch, expires: Date.now() + 300_000 });
      return { previewId: id, ...preview };
    }
    throw new PocketError("Unknown Pocket action.");
  }

  update(cx) {
    let latest;
    for (const client of this.clients) {
      if (!client.ready) continue;
      client.latest = latest ??= snapshot(this.tabs);
      this.flush(client, cx);
    }
  }

  flush(client, cx) {
    if (client.writing || (!client.replies.length && client.latest === client.sent)) return;
    client.writing = true;
    cx.spawn(async () => {
      try {
        while (this.clients.has(client) && (client.replies.length || client.latest !== client.sent)) {
          const reply = client.replies.shift();
          const line = reply ?? client.latest;
          await client.socket.write(line + "\n");
          if (!reply) client.sent = line;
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
