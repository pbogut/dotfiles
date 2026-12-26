// The owning machine walks Core's registrations, including closed projects.
// The viewer only needs the confirmation and a terminal for the report.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { gitEnvironment, locked, rollUpOne } from "./child-worktree.mjs";
import { forkRecords, parentOf, requireParent } from "./project-state.js";
import { core } from "./recovery.mjs";

function descendants(value, root) {
  const records = forkRecords(value).filter(f => !f.archived).sort((a, b) => a.branch.localeCompare(b.branch));
  const steps = [];
  function visit(parent, nested) {
    const { identity, commonDir, folder, branch } = parent;
    for (const child of records) {
      if (!isDeepStrictEqual(parentOf(child), { identity, commonDir, folder, branch })) continue;
      const pending = !child.identity;
      if (!pending && child.branch === `${branch}--${child.name}`) visit(child, true);
      steps.push({ child, nested, pending });
    }
  }
  visit(root, false);
  return steps;
}

async function preview(space, { checkout, verifyReceipt }) {
  const root = checkout(process.cwd());
  const [{ value }, { value: layout }] = await Promise.all([
    core("doc.get", { name: "pbogut-projects" }), core("doc.get", { name: "herdr-app" }),
  ]);
  const live = layout?.spaces?.find(s => s.id === space);
  if (!live?.folder || realpathSync(live.folder) !== root.folder)
    throw new Error("The selected space no longer matches the parent worktree.");
  if (!value?.projects?.[space] || value.suspended?.[space] || value.busy?.[space]?.until > Date.now())
    throw new Error("Open the parent project and wait for setup to finish.");
  const registered = requireParent(value, root, space);
  if (registered) verifyReceipt(registered);
  const steps = descendants(value, root);
  if (!steps.length) throw new Error(`No active child worktrees under ${root.branch}.`);
  const ids = steps.map(({ child, nested }) => [child.id, child.identity, child.branch, nested]);
  const digest = createHash("sha256").update(JSON.stringify(ids)).digest("hex");
  return { request: { ...root, space, digest, count: steps.length }, steps, live };
}

function review({ folder, branch, parentBranch }, { id, childTip }) {
  const prompt = "Load the child-worktree skill. Stop if unavailable. Follow only its Batch verification " +
    "instructions for this prepared roll-up. Review the combined commit and run meaningful project checks " +
    "using herdr-app-child-worktree verify-roll-up. Do not advance the parent, edit files or resolve conflicts. " +
    `Stop on any blocker. Expected data: ${JSON.stringify({ branch, parentBranch, operation: id, reviewedTip: childTip })}`;
  try {
    execFileSync("opencode", ["run", "--agent", "build", "--title", `Review ${branch}`, prompt], {
      cwd: folder, stdio: ["ignore", 2, 2], timeout: 900_000, killSignal: "SIGKILL",
    });
  } catch (error) {
    throw new Error(error.code === "ETIMEDOUT" ? "OpenCode review timed out." : "OpenCode review failed.");
  }
}

export async function rollUpAll(action, input, helpers) {
  gitEnvironment();
  if (action === "check-roll-up-all") return (await preview(input.space, helpers)).request;
  return locked(process.cwd(), "batch", async () => {
    const { request, steps, live } = await preview(input.space, helpers);
    if (!isDeepStrictEqual(request, input)) throw new Error("The parent or child list changed. Confirm again.");
    let terminal;
    if (process.env.HC_TERMINAL_ID) {
      const owner = await core("terminal.get", { terminal: process.env.HC_TERMINAL_ID });
      if (owner.state !== "live" || owner.labels["herdr.space"] !== live.id ||
          !live.tabs?.some(tab => tab.id === owner.labels["herdr.tab"] && tab.name === "Roll up all children"))
        throw new Error("The roll-up tab no longer belongs to this project.");
      terminal = owner.address;
    }
    const results = [];
    for (const { child, nested, pending } of steps) {
      const { branch, parentBranch } = child;
      console.error(`\n${branch} → ${parentBranch}`);
      let outcome;
      try {
        if (pending) throw new Error("Pending creation.");
        outcome = await rollUpOne(child, helpers.checkout, { nested, terminal: nested ? undefined : terminal }, review);
      } catch (error) {
        outcome = { state: "skipped", reason: error.message };
      }
      results.push({ branch, parentBranch, ...outcome });
      console.error(outcome.reason ?? outcome.state);
    }
    return results;
  });
}
