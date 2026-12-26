# Child worktrees in Herdr App and OpenCode

Status: increments 1 through 5 deployed and committed locally as `a50f2873`,
`4fbe02c6`, `50d4e506`, `f6ddfee6` and `807ce95b`.
Paused before increment 6.
Each owning machine needs the updated `herdr-app-child-worktree` helper and
`herdr-app-opencode`, `mods/pbogut-tabs/child-worktree.mjs`, `child-session.mjs`
and the updated OpenCode extension and skill.
Keep this document local and uncommitted.

Increment 5 verification: the remote assignment fixture used two disposable
Cores, the real OpenCode V2 service and TUI extension, a simulated TUI and a
local provider that requests shell permission. It covered a focus change,
concurrent identical requests, setup failure and reload, a lost reply, an
occupied conversation, session permission inheritance, comparison, integration
and suspend/wake. No live model or user session was involved. Both mods passed
their checks. The native local and remote child worktrees, shared documents,
remote projects, Spaces and OpenCode session fixtures passed. All 42 Git tests
passed. The wider Node run passed 232 of 234, with the two existing tab-focus
failures reproduced separately on `f6ddfee6`. The scoped `chezmoi diff` is clean.
The handoff fixture also covered a switch to Plan with unrelated work in the
new session and a successful retry through ordinary project reopening.

Increment 4 verification: an isolated OpenCode V2 server discovered the
global commands and skill. The 41 child worktree tests, the local and remote
App fixture and the tabs mod check passed. The fixtures script the decisions
for an API rename across a Core restart, incompatible discount rules and a
failing behaviour check after a clean rebase. No live model was prompted.
`reviewedTip` makes the helper pause when a race changes the combined commit.
Follow-up tests and review verified the helper capability check, the staged
change review and the limit of three reviewed attempts.

Increment 3 verification: all 37 child worktree Node tests, 25 related tests,
the tabs mod check and the native local and remote child worktree and shared
document fixtures passed. Simultaneous siblings verified independently and
the second child repeated its checks against the new parent. A lost reply
after a successful fast-forward reconciled without replaying the commits.
The helper takes explicit command arrays and waits for checks by default.
Only program names and outcomes go into Core. Automatic roll-ups pause after
three attempts. The helper previews picks when other local files are present
and stops for inferred directory moves to protect ignored files.
The final independent review confirmed all six follow-up reproductions
passed. The scoped `chezmoi diff` is clean.

Increment 2 verification: the local and remote child worktree tests passed,
including two clients, restart recovery, branch switching, suspension and wake.
Reattachment reads fresh project IDs and retries when the layout arrives late.
The Spaces, Agents, remote projects, shared document and named tab fixtures
passed. The focused Node run passed 252 of 254 tests. The two tab selection
assertions and the corresponding `projects.py` check also fail before this
feature. The scoped `chezmoi diff` is clean. The final independent review
confirmed both delayed-update fixes with no remaining findings.

## What we want

Work on several parts of one feature independently. Each part gets a **child worktree**:
a sibling Git worktree with its own local branch and a full `herdr-app` project
space. Herdr shows each child beneath the space it came from. When a child is
ready, choose **Roll up to parent** to integrate its commits into the original
feature branch. See the [glossary](GLOSSARY.md) for the action names.

```text
▼ PMS · checkout-redesign
  ├─ tax-calculation       Working
  ├─ receipt-layout        Waiting for parent
  └─ discount-validation  Needs you
  PMS · stock-management
```

The **parent worktree** is the checkout that created the child. For example,
the roll-up target here is `2026-12-21-checkout-redesign`, even if the repository
defaults to `main`. Support one level of children and multiple siblings.

Two everyday workflows should work equally well:

- Start a feature, keep its parent clean, and work in parallel child worktrees.
- Start working in the parent, notice an independent change, and create a child
  without first committing, stashing or disturbing the current edits.

## Creating and using a child worktree

1. Choose **New child worktree** from the parent space menu or command palette. Enter a
   short name such as `receipt-layout`. A possible shortcut is Ctrl+G then B.
2. Resolve the project's configured folder on its own machine. Confirm it is a
   registered checkout on a named branch. Capture the full branch name, Git
   common directory, worktree root and exact local `HEAD` commit.
3. Use `git worktree add` with an explicit new branch and the captured commit.
   Keep unpushed commits. Leave staged, unstaged and untracked files in the
   parent. Keep the existing dated-worktree action unchanged. Its helper
   normally selects a remote starting branch.
4. Record the relationship and open the new worktree through the existing
   project controller. Use the same `herdr-project.json`, setup hook, named
   tabs, project tasks, suspension and OpenCode recovery as other projects.
5. Once setup succeeds, open the requested OpenCode session in the child. An
   interactive creation selects the new space. A request to delegate work in
   the background leaves the user's focus alone.

Example branch names and sibling directories:

```text
pms/
  .bare/
  herdr-project.json
  2026-12-21-checkout-redesign/
  2026-12-21-checkout-redesign--receipt-layout/
  2026-12-21-checkout-redesign--tax-calculation/
```

Use `--` between the parent name and a validated short suffix. Show the exact
branch and path before creating them. Handle branch names containing `/` safely
when deriving a single directory name. Reject collisions without checking out
an existing branch or overwriting a directory. Retrying a failed space launch
or setup should reuse the verified worktree.

Docker URLs, ports, databases, dependency installation and other per-project
environment changes belong to existing setup scripts and are out of scope.

## Working in Herdr

Each child has its own editor, shell, Git, dev and OpenCode tabs. The user can
review and run it independently. Show the short child name in the sidebar and
the full branch, path and parent on hover. Support folding, keyboard navigation,
the Spaces and Agents pickers and search by parent or child. A closed or hidden
parent must leave its children reachable.

| Child worktree action | Result |
| --- | --- |
| Go to parent | Focus or reopen the recorded parent project. |
| Compare with parent | Show the child's commits and diff since the merge base. List local edits and untracked files separately. |
| Update from parent | Rebase the child onto the parent's current local commit, resolve conflicts and verify. Leave the parent untouched. |
| Roll up to parent | Update and verify one child, then fast-forward the recorded parent branch. Keep the child open. |
| Resume or abort | Continue an interrupted update or roll-up, or abort its active rebase in the child. |
| Archive child worktree | Retain the branch, checkout and history. |
| Remove child worktree | Preview and explicitly confirm cleanup of a verified, merged child worktree. |

Show the recorded parent branch alongside **Roll up to parent**. Committing in
the child never triggers a roll-up. Archiving and deletion are separate actions.
If you roll up the same child again, include only its new commits.

## Rolling up to the parent

Rebase in the child worktree, then fast-forward the parent. This keeps individual
commits in a linear history. Rebasing can change the child's commit IDs. Never
rewrite the parent's history, squash by default, push, or force-update a branch.
Limit automatic rebases to private local child branches. Pause if the branch was shared,
has unexpected merge commits, or its history no longer matches the recorded base.

| Operation | Parent must be clean? |
| --- | --- |
| Create, compare or work in a child worktree | No |
| Rebase, resolve conflicts and test inside a child worktree | No |
| Fast-forward the parent's checkout | Yes |

The parent can have unfinished edits throughout preparation. Those edits are
absent from the combined result until committed. A local checkpoint commit is
enough. Nothing needs to be pushed.

### Prepare independently in each child worktree

1. Claim the child worktree so a second client cannot start another operation on it.
   Check its identity, branch and working tree. For a fresh integration require
   committed work and a clean child worktree. Report outstanding files and let the user
   decide what to commit. Recognize an existing rebase before starting another.
2. Capture the parent tip `P` and child tip `C`. Verify their shared repository,
   expected branches and ancestry. If `P` already contains `C`, report that
   the work is in the parent. If `C` contains `P`, skip the rebase.
3. Before rewriting anything, preserve `C` under a unique recovery ref. Rebase
   only the child's outstanding commits onto the captured `P`. Disable automatic
   stashing and `rebase.updateRefs`. Stop on unexpected empty or dropped commits
   until their changes have been accounted for.
4. Resolve conflicts in the child. Compare the original and rebased commit series,
   inspect interactions with changes introduced by the parent and run relevant
   tests against the combined result. Record the checks and the verified child
   tip `V`. Failed checks leave the child open and the parent unchanged.
5. For **Update from parent**, stop here. For **Roll up to parent**, attempt
   the final fast-forward using the verified pair `P` and `V`.

### Serialize only the final fast-forward

Children can rebase, resolve conflicts and run tests concurrently, even when they
share a parent. Hold a lock on the owning machine for that parent only during
the final checks and Git update. No AI work, test runs, setup or user input
while holding this lock.

1. Recheck both checkout identities, branches and commit IDs. Require a clean
   parent and child, no conflicting Git operation and no known unsaved parent
   editor buffers or active writers. Reuse Herdr's Neovim checks where possible.
2. If the parent still points to `P`, the child still points to `V`, and `P` is
   an ancestor of `V`, run the equivalent of:

   ```sh
   git -C "$parent" merge --ff-only --no-autostash --no-overwrite-ignore "$verified_tip"
   ```

3. Verify the resulting parent tip. Release the lock on every exit path.
   Record the outcome and update Herdr. The lock coordinates our helpers.
   External Git commands and editors can still change a checkout, so surface
   Git errors and recheck actual state before any retry.

| Change detected at the final check | After releasing the lock |
| --- | --- |
| Another child advanced the parent | Prepare again against the new parent tip and rerun checks. Bound automatic retries, then pause. |
| Parent has local work | Show **Waiting for parent**. On resume, recheck both tips and repeat preparation if necessary. |
| Parent already contains the verified result | Record success without applying it twice. |
| Child changed after verification | Invalidate the previous result and verify the new work before rolling it up. |
| Branch switched, history rewound or checkout replaced | Stop and explain what changed. Never redirect the operation automatically. |

Example: tax and receipt both test against commit `C`. Tax fast-forwards the
parent to `E` first. Receipt sees `E`, releases the lock, rebases onto `E` and
tests again. Only then can it fast-forward the parent. A third child can keep
working throughout.

## OpenCode's role

Use the shared Git helper, a global OpenCode skill and two commands,
`/child-worktree-update` and `/child-worktree-roll-up`. Keep the existing `/rebase` command's
confirmation policy intact. No new MCP server is needed for the initial design.

From the parent, "Create a child worktree and implement the receipt layout" invokes the same
creation workflow as Herdr. Send the assignment, purpose and relevant context
once, after setup succeeds. Identify the source space using the requesting
session and terminal. Never rely on whichever space happens to have focus.

From the child, "Roll this up to the parent" uses the current session. A Herdr action can
reuse a verified idle session associated with the work or open a visible
integration tab in that child. Never redirect a busy or unrelated conversation.
Respect OpenCode's existing Plan, Build and permission rules.

The helper owns branch selection, safety checks, recovery refs, Git operations
and locks. OpenCode owns interpretation and verification:

- Read the task, child changes and parent changes since their common base.
  Treat both sets of changes as intentional parts of the same feature.
- Resolve clear conflicts independently. For example, adapt the child's receipt
  rendering to a new tax API introduced by the parent. Preserve both behaviours
  and test them. Never take one whole side just to clear conflict markers.
- Check for behavioural conflicts even when Git merges cleanly. If checkout
  applies discounts before tax and the receipt applies them after tax, explain
  the difference with an example, recommend a resolution and wait for a decision.
- Continue the rebase and run appropriate project checks. Report failures or
  missing verification honestly. Show the final parent commit, tests run and
  any conflicts resolved. Leave the child recoverable on failure.

## Persistence and recovery

The owning Herdr Core's `pbogut-projects` document stores child worktree records
under `forks` and reservations under `pendingForks`. Keep those internal keys.
Use a stable child ID, repository and worktree identities, parent and child
paths and branches, current space IDs, original base, purpose, last roll-up
and any active operation. Retain the original base separately from the latest
verified tips. The `--` suffix is a naming convention. Only explicit records
establish ownership and the roll-up target.

Use the existing versioned `doc.get` and `doc.set` flow, merge concurrent edits
and refresh through `hc events`. Use the owning Core's IDs without the viewer's
machine prefix. Keep focus and fold preferences local. Run Git on the machine
that owns the checkout.

After a crash or disconnect, compare recorded progress with Git before resuming.
An active rebase supports continue or abort. After a completed rebase, retain
the recovery ref for explicit recovery. If a fast-forward succeeds but its reply
is lost, recognize the completed roll-up on retry. Leave unknown or unrelated
Git operations alone.

Closing a window, suspending or archiving must never delete a checkout. Keep
destructive teardown separate from archive. Guard parent removal while children
are active. Before cleanup, check for new commits, local files, ignored data,
open programs and changed ownership. Never force removal.

## Implementation order

Build and verify each increment separately. Pause for review after each one.

1. [x] **Create a child worktree.** Implement the Git helper and New child worktree action. Persist
   the relationship, open a marked project, run setup and support retry.
   Test local and remote creation from a dirty parent with unpushed commits,
   duplicate names, setup failure and unchanged parent files and index.
2. [x] **Show the hierarchy.** Add nesting, folding, short names, Go to parent
   and picker support. Test restart, two clients, closed parents, snooze,
   suspension and ordinary worktrees whose names contain `--`.
3. [x] **Integrate with Git.** Implement **Compare with parent**, **Update from
   parent**, **Roll up to parent**, continue and abort. Use disposable repositories
   to test parallel rebases, simultaneous fast-forwards, a dirty or moved parent,
   conflict recovery, failed checks, repeated roll-ups and interruption
   immediately after a successful fast-forward.
4. [x] **Add OpenCode integration guidance.** Implement the child worktree skill and
   commands. Exercise an API rename, an incompatible business rule, a clean Git
   merge with a failing behaviour test and an interrupted rebase.
5. [x] **Connect both interfaces.** Support natural-language creation, visible
   task handoff, Herdr integration actions and progress. Test correct routing,
   focus changes, duplicate requests, session recovery and permission prompts.
6. [ ] **Archive and clean up.** Add archive, reopen and explicit safe removal.
   Test retention of unmerged work, protected parents and teardown failures.
   Document the final workflow and shortcuts.

## Source and verification guide

Paths below are relative to the chezmoi source root.

- `dot_config/herdr-app/mods/pbogut-projects/` and `pbogut-tabs/main.js`:
  reuse project opening, setup and named tabs. Keep the dated-worktree path.
- `dot_config/herdr-app/mods/pbogut-tabs/`: see `project-state.js`,
  `documents.js`, `idle.js`, `suspend.js` and `close.js` for shared state,
  safety checks and lifecycle handling.
- `dot_config/herdr-app/mods/pbogut-spaces/`, `pbogut-agents/` and
  `pbogut-keys/`: sidebar, menus, navigation and shortcuts.
- `dot_scripts/executable_herdr-app-child-worktree`: shared Git helper.
- `dot_config/opencode/commands/`, `skills/` and `extensions/herdr-subject/`:
  commands, integration instructions and session identity.
- `assets/tests/herdr_app/`: extend the existing Node tests and disposable
  Herdr App and Core fixtures. Follow `dot_config/herdr-app/README.md` for mod
  checks. Run `python3 -B assets/tests/herdr_app/documents_remote.py` for shared
  state changes. Use isolated windows for UI checks and disposable repositories
  for Git tests. Preview and apply only the changed managed targets.
