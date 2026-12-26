// Runs on the owning Core. Only the requesting TUI can identify the source
// space: the OpenCode service can be shared by many unrelated terminals.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { core } from "./recovery.mjs";
import { forkRecords, requireLeaf, requireParent, reserveChild } from "./project-state.js";

const name = "pbogut-projects";
const state = () => join(process.env.XDG_STATE_HOME || join(process.env.HOME, ".local/state"), "herdr-app/assignments");
const hash = text => createHash("sha256").update(text).digest("hex");

async function change(update, onConflict) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { value, version } = await core("doc.get", { name });
    const result = await update(value ?? {});
    if (!result) return;
    try {
      await core("doc.set", { name, version, value });
      return result;
    } catch (error) {
      if (error.kind !== "conflict") throw error;
      onConflict?.(result);
    }
  }
  throw new Error("Project settings kept changing. Try again.");
}

export function sourceProject(session, folder, layout, terminals) {
  const matches = terminals.filter(t => t.state === "live" && t.foreground?.pid &&
    t.labels["pbogut.oc.session"] === session && t.labels["pbogut.oc.session-pid"] === String(t.foreground.pid));
  if (!session?.startsWith("ses") || matches.length !== 1)
    throw new Error("Open this OpenCode session in exactly one live Herdr App terminal.");
  const { labels, address } = matches[0];
  const space = layout?.spaces?.find(s => s.id === labels["herdr.space"]);
  if (!space?.folder || realpathSync(space.folder) !== folder ||
      !space.tabs?.some(tab => tab.id === labels["herdr.tab"]))
    throw new Error("The requesting terminal does not belong to this parent worktree.");
  return { parentSpace: space.id, parentProject: space.folder.replace(/\/+$/, ""), terminal: address };
}

function assignmentPolicy(session, input) {
  const { agent = session.agent, variant = session.model?.variant ?? "default" } = input;
  const location = `?location[directory]=${encodeURIComponent(session.location.directory)}`;
  if (!agent || (agent !== session.agent &&
      !api(`/api/agent${location}`).some(a => a.id === agent && a.mode !== "subagent")))
    throw new Error("Choose an available primary OpenCode agent for the assignment.");

  let model = session.model;
  if (input.model !== undefined || input.variant !== undefined) {
    const name = input.model ?? `${model?.providerID}/${model?.id}`;
    model = api(`/api/model${location}`).find(m => `${m.providerID}/${m.id}` === name);
    if (!model || (variant !== "default" && !model.variants?.some(v => v.id === variant)))
      throw new Error("Choose an available OpenCode model and reasoning variant for the assignment.");
  }
  if (!model) throw new Error("Select an OpenCode model in the parent session before delegating.");
  return { agent, model: { providerID: model.providerID, id: model.id, variant }, permissions: session.permissions };
}

export async function delegate(input, parent, prepare, verifyReceipt) {
  const { name: suffix, purpose, task = "", context = "", head, parentBranch, agent, model, variant } = input;
  const source = process.env.OPENCODE_SESSION_ID;
  if (![task, purpose, context].every(s => typeof s === "string") || (!task.trim() && (task || context)) ||
      !purpose.trim() || purpose.length > 160 || /[\r\n]/.test(purpose))
    throw new Error("Supply a short purpose and, for delegation, the task and optional context.");
  if ([agent, model, variant].some(v => v !== undefined && (!task || typeof v !== "string" || !v.trim())))
    throw new Error("Agent, model and variant overrides require a task and nonempty names.");
  // Only explicit choices identify the request. A retry can come after the
  // parent has switched models and must still find its original assignment.
  const content = JSON.stringify({ task, purpose, context, agent, model, variant });
  if (Buffer.byteLength(content) > 16000) throw new Error("Shorten the assignment to 16 KB.");
  const digest = hash(content);
  const [{ value: layout }, { terminals }] = await Promise.all([
    core("doc.get", { name: "herdr-app" }), core("terminal.list", {}),
  ]);
  const { parentSpace, parentProject, terminal } = sourceProject(source, parent.folder, layout, terminals);
  const path = `/api/session/${encodeURIComponent(source)}`;
  const session = api(path);
  // OpenCode can resolve an implicit selection only when the turn starts.
  // Never borrow a previous turn's settings or use an override to leave Plan.
  if (session.time?.busy > (session.time?.idle ?? 0) && (!session.agent || !session.model)) {
    const [turn] = api(`${path}/message?type=assistant&order=desc&limit=1`);
    if (turn?.time.created >= session.time.busy) {
      session.agent ??= turn.agent;
      session.model ??= turn.model;
    }
  }
  if (session.id !== source || !session.agent || session.agent === "plan" || session.parentID ||
      realpathSync(session.location.directory) !== parent.folder)
    throw new Error("Delegate from the parent project's root session outside Plan mode.");
  let text;
  let result;
  await change(value => {
    if (!value.projects?.[parentSpace] || value.suspended?.[parentSpace])
      throw new Error("Open and wake the parent project before delegating.");
    const registered = requireParent(value, parent, parentSpace);
    if (registered) verifyReceipt(registered);
    const existing = forkRecords(value).find(f => f.folder === parent.prefix + suffix);
    if (existing) {
      if (existing.assignment?.source !== source || existing.assignment.digest !== digest ||
          existing.parentIdentity !== parent.identity || existing.parentBranch !== parent.branch ||
          existing.parentFolder !== parent.folder || existing.commonDir !== parent.commonDir)
        throw new Error("That name is already in use. Inspect the existing child worktree.");
      result = existing;
      return;
    }
    if (head !== parent.head || parentBranch !== parent.branch)
      throw new Error("The parent changed. Preview the destination again.");
    // Keep the selected model and session permission rules with the private task.
    text ??= JSON.stringify({ task, purpose, context, policy: task ? assignmentPolicy(session, input) : undefined });
    const record = prepare({ parent, name: suffix });
    result = { ...record, parentSpace, parentProject, purpose,
      assignment: { source, terminal, digest, fileHash: hash(text), task: !!task, state: "queued" } };
    reserveChild(value, parent, result, parentSpace);
    if (task) {
      mkdirSync(state(), { mode: 0o700, recursive: true });
      writeFileSync(join(state(), record.id), text, { mode: 0o600, flag: "wx" });
    }
    return result;
  }, rejected => {
    // Only a confirmed version conflict proves Core did not take this file.
    if (task) rmSync(join(state(), rejected.id), { force: true });
  });
  const { id, folder, branch, baseCommit, assignment } = result;
  return { id, folder, branch, baseCommit, state: assignment.state, session: assignment.session };
}

function api(path, body) {
  try {
    const args = body ? ["post", path, "--data", JSON.stringify(body)] : ["get", path];
    return JSON.parse(execFileSync("opencode", ["api", ...args], {
      encoding: "utf8", stdio: "pipe", timeout: 30000, maxBuffer: 8 * 1024 * 1024,
    })).data;
  } catch {
    // The command and its stderr can include the complete assignment.
    throw new Error("OpenCode request failed. Check the owning machine's OpenCode service.");
  }
}

function target(value, term, folder) {
  const space = term.labels["herdr.space"];
  const matches = Object.values(value.forks ?? {}).filter(f => f.folder === folder && f.space === space);
  if (term.state !== "live" || !term.labels["herdr.tab"] || !value.projects?.[space] ||
      value.suspended?.[space] || value.busy?.[space]?.until > Date.now() || matches.length !== 1)
    throw new Error("Open the registered child worktree and wait for setup to finish.");
  return matches[0];
}

function validRequest(record, request, comparison) {
  if (record.archived || comparison.archived) throw new Error(`Reopen ${record.branch} first.`);
  if (record.id !== request.child || record.branch !== comparison.branch ||
      record.parentBranch !== comparison.parentBranch || record.parentBranch !== request.parent ||
      record.operation?.id !== request.operation || comparison.operation?.id !== request.operation ||
      (record.operation && record.operation.action !== request.action))
    throw new Error("The child worktree or operation changed. Compare again.");
}

function assignmentData(job) {
  const text = readFileSync(join(state(), job.child), "utf8");
  if (hash(text) !== job.fileHash) throw new Error("The saved assignment changed.");
  return JSON.parse(text);
}

function sessionPolicy(job) {
  return job.action === "assignment" ? assignmentData(job).policy : { agent: "build" };
}

function samePolicy(session, policy) {
  return (!policy.agent || session.agent === policy.agent) &&
    (!policy.model || isDeepStrictEqual(session.model, policy.model)) &&
    isDeepStrictEqual(session.permissions ?? [], policy.permissions ?? []);
}

// Reserve a fresh session before opening its TUI. A concurrent click cannot
// take the same job, even from a second viewer with a delayed layout.
export async function launch(request, comparison) {
  const terminal = process.env.HC_TERMINAL_ID;
  const term = await core("terminal.get", { terminal });
  const assignment = request.action === "assignment";
  const key = assignment ? "assignment" : "integration";
  if (!assignment && !["update", "roll-up"].includes(request.action)) throw new Error("Unknown child worktree action.");
  const { job, retry } = await change(async value => {
    const record = target(value, term, process.cwd());
    if (!assignment) requireLeaf(value, record);
    validRequest(record, request, comparison);
    const previous = record[key];
    if (assignment && (!previous?.task || previous.state === "sent"))
      throw new Error("No pending assignment.");
    if (previous?.owner) {
      const { terminals } = await core("terminal.list", {});
      if (terminals.some(t => t.state === "live" && ((previous.state === "starting" && t.address === previous.owner &&
          t.labels["herdr.tab"] === previous.tab) || (t.foreground?.pid && t.labels["pbogut.oc.session"] === previous.session &&
          t.labels["pbogut.oc.session-pid"] === String(t.foreground?.pid)))))
        throw new Error("Open the existing child worktree session, or close its tab before retrying.");
    }
    const retry = previous && !["sent", "occupied"].includes(previous.state) && previous.action === request.action &&
      previous.operation === request.operation && /^ses_[0-9a-f-]{36}$/.test(previous.session);
    const session = retry ? previous.session : `ses_${randomUUID()}`;
    // Keep the message ID across replacement sessions too. V2 rejects reuse
    // in a different session if an earlier delivery actually succeeded.
    const message = (retry || previous?.state === "occupied") ? previous.message : `msg_${randomUUID()}`;
    const job = { ...(assignment ? previous : {}), ...request, state: "starting",
      owner: terminal, tab: term.labels["herdr.tab"], session, message };
    record[key] = job;
    return { job, retry };
  });
  const title = { assignment: "Child worktree", update: "Update from parent", "roll-up": "Roll up to parent" };
  const policy = sessionPolicy(job);
  const session = api("/api/session", { id: job.session, title: title[job.action],
    location: { directory: process.cwd() }, metadata: { herdrChild: job.child }, ...policy });
  if (session.id !== job.session || session.location?.directory !== process.cwd() ||
      session.metadata?.herdrChild !== job.child || session.parentID)
    throw new Error("The OpenCode session belongs to another project.");
  // A retry can reopen a session the user changed after accepting the task.
  // Let deliver check the original message ID before requiring the saved policy.
  if (!(assignment && retry) && !samePolicy(session, policy))
    throw new Error("The OpenCode session agent, model or permissions changed.");
  await core("terminal.label", { terminal, labels: { "pbogut.oc.handoff": job.session } });
  return job.session;
}

export async function failedHandoff() {
  const terminal = process.env.HC_TERMINAL_ID;
  if (!terminal) return;
  await change(value => {
    for (const record of Object.values(value.forks ?? {})) {
      for (const job of [record.assignment, record.integration]) {
        if (job?.owner !== terminal || job.state !== "starting") continue;
        job.state = "failed";
        return job;
      }
    }
  });
}

function prompt(record, job) {
  if (job.action === "assignment") {
    const { task, purpose, context } = assignmentData(job);
    return [`Task: ${task}`, `Purpose: ${purpose}`, context && `Context: ${context}`,
      "Work in this child worktree. Respect the current mode and permissions. Leave integration to a separate request."]
      .filter(Boolean).join("\n\n");
  }
  const action = job.action === "roll-up" ? "Roll up to parent" : "Update from parent. Leave the parent unchanged";
  const expected = job.operation ? `Resume only operation ${job.operation}` : "Stop if an operation is pending";
  return `Load the child-worktree skill. Stop if unavailable. ${action}. Use ${job.action} in this session. ` +
    `${expected}. Respect the current mode and permissions. Compare first. Stop and list blockingChildren if any. ` +
    `Only integrate one level. Leave all worktrees open. Stop if the recorded branches differ from ` +
    `these data: ${JSON.stringify({ child: record.branch, parent: record.parentBranch })}.`;
}

// Called only after the TUI has selected the new session. Session and message
// IDs survive a lost reply. Never post to a session the user has repurposed.
export async function deliver(sessionID, compare) {
  const terminal = process.env.HC_TERMINAL_ID;
  const verify = async () => {
    const term = await core("terminal.get", { terminal });
    const labels = term.labels;
    if (!/^ses_[0-9a-f-]{36}$/.test(sessionID) || labels["pbogut.oc.handoff"] !== sessionID ||
        labels["pbogut.oc.session"] !== sessionID || !term.foreground?.pid ||
        labels["pbogut.oc.session-pid"] !== String(term.foreground.pid))
      throw new Error("OpenCode left the child worktree session.");
    return term;
  };
  const term = await verify();
  const { value } = await core("doc.get", { name });
  const record = target(value, term, process.cwd());
  const key = record.assignment?.session === sessionID ? "assignment" : "integration";
  if (key === "integration") requireLeaf(value, record);
  const job = record[key];
  if (job?.session !== sessionID || job.owner !== terminal || job.tab !== term.labels["herdr.tab"])
    throw new Error("The requested child session changed.");
  if (job.state === "sent") return;
  const path = `/api/session/${sessionID}`;
  const id = job.message;
  const comparison = await compare();
  validRequest(record, job, comparison);
  const text = prompt(record, job);
  const policy = sessionPolicy(job);
  await verify();
  // Do the slow Git work first. The user may have started a different
  // conversation in this tab while we were inspecting the checkout.
  const inbox = api(`${path}/inbox`);
  const first = api(`${path}/message?order=asc&limit=1`);
  const session = api(path);
  if (session.location?.directory !== record.folder || session.metadata?.herdrChild !== record.id ||
      session.id !== sessionID || session.parentID || session.time?.archived)
    throw new Error("The OpenCode session moved.");
  if (![...inbox, ...first].some(m => m.id === id)) {
    const policyChanged = !samePolicy(session, policy);
    if (inbox.length || first.length || session.time?.busy || (key === "assignment" && policyChanged)) {
      await change(value => {
        const live = value.forks?.[record.id]?.[key];
        if (live?.session !== sessionID || live.state === "sent") return;
        live.state = "occupied";
        return live;
      });
      throw new Error("This session changed or is already in use. Close the tab and retry in a fresh session.");
    }
    if (policyChanged) throw new Error("The OpenCode session agent or permissions changed.");
    // Looking up the OpenCode session takes several requests. A different
    // terminal may have reserved a child or archived this worktree meanwhile.
    const [active, latest] = await Promise.all([verify(), core("doc.get", { name })]);
    const live = target(latest.value, active, process.cwd());
    if (!isDeepStrictEqual(live[key], job)) throw new Error("The requested child session changed.");
    if (key === "integration") requireLeaf(latest.value, live);
    validRequest(live, job, comparison);
    const sent = api(`${path}/prompt`, { id, text, delivery: "queue" });
    if (sent.sessionID !== sessionID || sent.id !== id) throw new Error("Could not confirm the assignment.");
  }
  await change(value => {
    const live = value.forks?.[record.id]?.[key];
    if (live?.session !== sessionID) throw new Error("The child session changed during delivery.");
    live.state = "sent";
    return live;
  });
  if (key === "assignment") rmSync(join(state(), record.id), { force: true });
  await core("terminal.label", { terminal, labels: { "pbogut.oc.handoff": "" } });
}
