---
name: incremental-implementation
description: Save the agreed plan in Project MCP and deliver changes incrementally. Use when starting or resuming a multi-file change, writing a large amount of code or tackling work too big to land in one step.
---

# Incremental Implementation

## Overview

Build in thin vertical slices. Implement one piece, test it, verify it, then expand. Each increment should leave the system in a working, testable state. [Choose both modes](#choose-review-and-commit-modes) before starting.

## When to Use

- Implementing any multi-file change
- Building a new feature from a task breakdown
- Refactoring existing code
- Any time you're tempted to write more than ~50 lines before testing

**When NOT to use:** Single-file, single-function changes where the scope is already minimal.

## Choose review and commit modes

Resolve the two modes independently. Use the user's explicit instructions
for this task first. For each remaining setting, call `config_get` on the
`project` MCP server with `{"key":"review.mode"}` or `{"key":"commit.mode"}`.

If the response omits `value`, default to `autonomous` for review and
`incremental` for commits. Accept only the values in the corresponding table
below. If a lookup fails or returns an invalid value, including `null`, report
the problem and use the fallback for that key:

- `review.mode`: use `autonomous`.
- `commit.mode`: use `confirm` and ask before committing.

These are personal settings shared across worktrees with the same origin.
Only change a saved setting when the user asks. Always honor explicit review
requests and required approvals. Neither setting grants permission to start
implementation, expand scope or push.

## Start or resume implementation

In every review mode, the main agent saves the agreed plan in Project MCP
before the first edit. Repeat these steps on resume, including after compaction.

1. Call `plan_read` with `details: true`. On a default branch, if no task
   is selected or the assignment changed, use `plan_list` and `plan_select`
   to resume the matching task or choose a descriptive name. Read that
   task's full plan. Other branches use one unnamed task.
2. Call `plan_update` to create the plan or mark the agreed work in progress.
   Copy `remote`, `branch`, `name` when present and `revision` from the read.
   Give a brief `overview` of the goal, progress and next step. In `details`,
   capture the agreed scope, starting commit, relevant pre-existing changes,
   steps and checks. Preserve the original agreement and completed work on
   resume. Skip unchanged writes. On a conflict, reread and reconcile.
3. If the initial save is uncertain, reread the task. If you cannot confirm
   the agreed plan is saved, stop before editing and report the blocker.
4. Load `decision-review` and follow "Record decisions as you work". Give
   implementing subagents the same task identity and those instructions.

Continue approved work without another approval prompt. Saving a plan
grants no approval. After scope changes and verified increments, update
only the plan fields that changed. Read the full plan before replacing
`details`. Generate `implementation-report` at handoff or on request.

## Review policy

| Mode | After each verified increment |
|---|---|
| `autonomous` | Continue with agreed work unless blocked or approval is required. Demonstrate the outcome at final handoff. |
| `decisions` | Get an independent decision review of each increment. Pause for unresolved choices before later work depends on them. |
| `manual` | Follow [Human review](#human-review) and wait for explicit acceptance before the next increment. |

Run automated agent checks as routine Build verification in every mode.
Give reviewers the agreed scope, base and actual changes, including new and
uncommitted files. Correct confirmed defects within the approved scope,
verify them and append the resolution to the decision log. Notify the user
of routine fixes without pausing. A clean check needs no human handoff in
`autonomous` or `decisions` mode.

## Commit policy

Approved implementation work includes local Git commits under this policy.
Commit in Build only after checks pass, agent findings are resolved and any
required human review is complete. Respect repository restrictions.

| Mode | After each verified increment |
|---|---|
| `incremental` | Automatically commit the smallest complete, working change before starting the next increment. |
| `confirm` | Show the proposed commit message and files. Ask for confirmation and wait. Commit only if the user approves that commit. |
| `manual` | Leave changes uncommitted without prompting. Commit only on explicit request. |

With `confirm`, ask alongside any human review request. One reply can approve
both. Review acceptance alone does not confirm a commit. If the user already
authorized that commit, do not ask again.

Check the exact diff to be committed. Include only the verified increment
and its tests. Preserve unrelated edits and staging. Never fold a declined
commit into a later one. If the change cannot stand alone or be separated
safely, pause and explain why. Use a descriptive semantic commit message.
Never push without an explicit request.

Follow the session's switching rules for reviews, commit confirmations,
unresolved decisions and final handoff. If switching is disabled, keep
required pauses in chat without calling `switch_agent`.

## The increment cycle

For each slice:

1. **Implement** the smallest complete piece of functionality
2. **Test** — run the test suite (or write a test if none exists)
3. **Verify** — confirm the slice works as expected (tests pass, build succeeds, manual check)
4. **Agent review** as described in [Agent review](#agent-review).
5. **Apply the [review policy](#review-policy)** for this increment.
6. **Apply the [commit policy](#commit-policy)** for this increment.
7. **Update the plan** with `plan_update`. Record the outcome, checks, commit ID or uncommitted changes and next step.
8. Continue with the next slice or [finish the report](#final-report) after verification.

## Slicing Strategies

### Vertical Slices (Preferred)

Build one complete path through the stack:

```
Slice 1: Create a task (DB + API + basic UI)
    → Tests pass, user can create a task via the UI

Slice 2: List tasks (query + API + UI)
    → Tests pass, user can see their tasks

Slice 3: Edit a task (update + API + UI)
    → Tests pass, user can modify tasks

Slice 4: Delete a task (delete + API + UI + confirmation)
    → Tests pass, full CRUD complete
```

Each slice delivers working end-to-end functionality.

### Contract-First Slicing

When backend and frontend need to develop in parallel:

```
Slice 0: Define the API contract (types, interfaces, OpenAPI spec)
Slice 1a: Implement backend against the contract + API tests
Slice 1b: Implement frontend against mock data matching the contract
Slice 2: Integrate and test end-to-end
```

### Risk-First Slicing

Tackle the riskiest or most uncertain piece first:

```
Slice 1: Prove the WebSocket connection works (highest risk)
Slice 2: Build real-time task updates on the proven connection
Slice 3: Add offline support and reconnection
```

If Slice 1 fails, you discover it before investing in Slices 2 and 3.

## Implementation Rules

### Rule 0: Simplicity First

Before writing any code, ask: "What is the simplest thing that could work?"
When the proposed solution changes scope, behaviour, or structure, ask human
for confirmation, give reason why it need changes, and give recommended 
solutions to choose from.

After writing code, review it against these checks:
- Can this be done in fewer lines?
- Are these abstractions earning their complexity?
- Would a staff engineer look at this and say "why didn't you just..."?
- Am I building for hypothetical future requirements, or the current task?

```
SIMPLICITY CHECK:
✗ Generic EventBus with middleware pipeline for one notification
✓ Simple function call

✗ Abstract factory pattern for two similar components
✓ Two straightforward components with shared utilities

✗ Config-driven form builder for three forms
✓ Three form components
```

Three similar lines of code is better than a premature abstraction. Implement the naive, obviously-correct version first. Optimize only after correctness is proven with tests.

### Rule 0.5: Scope Discipline

Touch only what the task requires.

Do NOT:
- "Clean up" code adjacent to your change
- Refactor imports in files you're not modifying
- Remove comments you don't fully understand
- Add features not in the spec because they "seem useful"
- Modernize syntax in files you're only reading

If you notice something worth improving outside your task scope, note it — don't fix it:

```
NOTICED BUT NOT TOUCHING:
- src/utils/format.ts has an unused import (unrelated to this task)
- The auth middleware could use better error messages (separate task)
→ Want me to create tasks for these?
```

### Rule 1: One Thing at a Time

Each increment changes one logical thing. Don't mix concerns:

**Bad:** One commit that adds a new component, refactors an existing one, and updates the build config.

**Good:** Three separate commits — one for each change.

### Rule 2: Keep It Compilable

After each increment, the project must build and existing tests must pass. Don't leave the codebase in a broken state between slices.

### Rule 3: Feature Flags for Incomplete Features

If a feature isn't ready for users but you need to merge increments:

```typescript
// Feature flag for work-in-progress
const ENABLE_TASK_SHARING = process.env.FEATURE_TASK_SHARING === 'true';

if (ENABLE_TASK_SHARING) {
  // New sharing UI
}
```

This lets you merge small increments to the main branch without exposing incomplete work.

### Rule 4: Safe Defaults

New code should default to safe, conservative behavior:

```typescript
// Safe: disabled by default, opt-in
export function createTask(data: TaskInput, options?: { notify?: boolean }) {
  const shouldNotify = options?.notify ?? false;
  // ...
}
```

### Rule 5: Rollback-Friendly

Each increment should be independently revertable:

- Additive changes (new files, new functions) are easy to revert
- Modifications to existing code should be minimal and focused
- Database migrations should have corresponding rollback migrations
- Avoid deleting something in one commit and replacing it in the same commit — separate them

## Working with Agents

When directing an agent to implement incrementally:

```
"Let's implement Task 3 from the plan.

Start with just the database schema change and the API endpoint.
Don't touch the UI yet — we'll do that in the next increment.

After implementing, run the repository's test and build commands to
verify nothing is broken."
```

Be explicit about what's in scope and what's NOT in scope for each increment.

## Increment Checklist

After each increment, verify with the repository's own commands (see the test-driven-development skill's Discover the Stack First section):

- [ ] The change does one thing and does it completely
- [ ] All existing tests still pass (the repository's test command: `npm test`, `./gradlew test`, `pytest`, ...)
- [ ] The build succeeds (the repository's build command)
- [ ] Type checking passes, where the stack has one (`npx tsc --noEmit`, `mypy`, ...)
- [ ] Linting passes (the repository's lint command)
- [ ] The new functionality works as expected
- [ ] Agent review is complete and the selected review policy is satisfied
- [ ] The selected commit policy was followed and any commit contains only this increment
- [ ] The decision log records choices and corrections, and the plan reflects the verified outcome

**Note:** Run each verification command after a change that could affect it. After a successful run, don't repeat the same command unless the code has changed since — re-running on unchanged code adds no information.

## Common Rationalizations

| Rationalization | Reality |
|---|---|
| "I'll test it all at the end" | Bugs compound. A bug in Slice 1 makes Slices 2-5 wrong. Test each slice. |
| "It's faster to do it all at once" | It *feels* faster until something breaks and you can't find which of 500 changed lines caused it. |
| "These changes are too small to commit separately" | Small commits are free. Large commits hide bugs and make rollbacks painful. |
| "I'll add the feature flag later" | If the feature isn't complete, it shouldn't be user-visible. Add the flag now. |
| "This refactor is small enough to include" | Refactors mixed with features make both harder to review and debug. Separate them. |
| "Let me run the build command again just to be sure" | After a successful run, repeating the same command adds nothing unless the code has changed since. Run it again after subsequent edits, not as reassurance. |

## Red Flags

- More than 100 lines of code written without running tests
- Multiple unrelated changes in a single increment
- "Let me just quickly add this too" scope expansion
- Skipping the test/verify step to move faster
- Build or tests broken between increments
- Several working increments accumulating without a commit in `incremental` mode
- Building abstractions before the third use case demands it
- Touching files outside the task scope "while I'm here"
- Creating new utility files for one-time operations
- Running the same build/test command twice in a row without any intervening code change

## Verification

After completing all increments for a task:

- [ ] Each increment was individually tested and verified
- [ ] The full test suite passes
- [ ] The build is clean
- [ ] The feature works end-to-end as specified
- [ ] The selected review policy is complete, including any required acceptance
- [ ] Unrelated changes and the reviewer's staged hunks are preserved
- [ ] The [final report](#final-report) was presented in full

## Final report

After the last increment, use `decision-review` in **all modes** for a fresh
independent check of the complete change against the agreement and saved
decisions. Include all task commits and relevant uncommitted changes. Handle
corrections under the same review and commit policies. If the implementation
changes after this check, verify the corrections and repeat the independent
review of the whole task before finalizing the report.

Finish the plan update before generating the report. Follow "Assemble the
final report" in `decision-review` using the saved plan and decision log.
Save only `implementation-report` during report generation.
At final handoff, switch to Plan if enabled and still in Build. Read back the
exact saved revision and print the entire report in chat, summary first.
Follow `decision-review` if storage or verification fails.

## Agent review

Spawn new sub agent with the task to code-review current changes.
Ask it to use code-review skill, provide agreed scope for review.
Fix findings and repeat until nothing substantial was found.

## Human review

For manual review or an explicit review request, verify the slice in Build.
The switches below apply only when switching is enabled. Otherwise stay in
the current mode and observe the same approval gates.

Switch to Plan. In chat, say what changed, which
files to review, which checks passed, and whether anything differs from the
agreement. End your turn and wait. The reviewer can send feedback or approval
from Neovim or directly in chat.

**Feedback.** Stay in Plan. Check each submitted finding against the code,
answer questions, and discuss any proposed corrections. Feedback alone does
not authorize edits or a commit. Once the reviewer explicitly authorizes a
correction, switch to Build, make it, run the relevant checks, and hand the
slice back for review.

**Approval.** Explicit acceptance closes the review. Apply the
[commit policy](#commit-policy) to the accepted changes. In `incremental`
mode, commit after acceptance without another prompt. Switch to Build for
any pending commit or the next agreed increment. After the last increment,
complete the [final report](#final-report).

When switching is enabled, call `switch_agent` alone for each switch and
continue on the next turn after it succeeds. If a switch is rejected, stay
in the current mode and wait for the user's direction.

## See Also

Per-increment verification is the local check. Before declaring a task done, apply the project-wide Definition of Done as the final gate, the standing bar every increment clears regardless of the task.
