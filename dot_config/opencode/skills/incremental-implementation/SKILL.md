---
name: incremental-implementation
description: Delivers changes incrementally. Use when implementing any feature or change that touches more than one file. Use when you're about to write a large amount of code at once, or when a task feels too big to land in one step.
---

# Incremental Implementation

## Overview

Build in thin vertical slices. Implement one piece, test it, verify it, then expand. Each increment should leave the system in a working, testable state. Choose the [review policy](#review-policy) before starting.

## When to Use

- Implementing any multi-file change
- Building a new feature from a task breakdown
- Refactoring existing code
- Any time you're tempted to write more than ~50 lines before testing

**When NOT to use:** Single-file, single-function changes where the scope is already minimal.

## Review policy

Use the user's explicit review mode for this task first. Otherwise, call
`config_get` on the `project` MCP server with `{"key":"review.mode"}`.
Accept only `autonomous`, `decisions` or `manual` in the returned `value`.
Default to `autonomous` if the key is absent, invalid or unavailable. Mention
a failed lookup or invalid value so the user can correct it.

This is a personal preference shared across worktrees. Never save a task
override unless the user asks to make it the default for this repository.
Honor explicit review requests and required approval gates in every mode.

| Mode | After each verified increment |
|---|---|
| `autonomous` | Continue with agreed work. At the end, demonstrate the outcome and report checks and limitations. |
| `decisions` | Use `decision-review` to check the implementation independently and update one cumulative report. Pause for unresolved choices before later work depends on them. Present the saved report at the end. |
| `manual` | Follow [Human review](#human-review) and wait for explicit acceptance before the next increment. |

Review mode governs routine human review. It never grants permission to
implement, expand scope or commit.

Run automated agent checks as routine Build verification in every mode.
Give reviewers the agreed scope, base and actual changes, including new and
uncommitted files. In `decisions` mode, load `decision-review` during these
checks and save findings before fixes. Correct confirmed defects within the
approved scope, verify them and update the report. Notify the user of routine
fixes without pausing. A clean check needs no human handoff in `autonomous`
or `decisions` mode.

Follow the session's switching rules for human review, unresolved decisions
and final handoff. If switching is disabled, keep required pauses in chat
without calling `switch_agent`.

## The increment cycle

For each slice:

1. **Implement** the smallest complete piece of functionality
2. **Test** — run the test suite (or write a test if none exists)
3. **Verify** — confirm the slice works as expected (tests pass, build succeeds, manual check)
4. **Agent review** as described in [Agent review](#agent-review).
5. **Apply the [review policy](#review-policy)** for this increment.
6. **Commit only when authorized.** Use a descriptive semantic commit message.
7. **Move to the next slice** and carry forward, don't restart.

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
- [ ] Any commit was explicitly authorized and includes only the agreed changes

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
- Large uncommitted changes accumulating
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
- [ ] The selected review policy is complete, including any report or required acceptance
- [ ] Unrelated changes and the reviewer's staged hunks are preserved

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

**Approval.** Explicit acceptance closes the review. If the reviewer also
authorizes a commit, switch to Build and commit only the reviewed changes.
One message can authorize both. Preserve unrelated changes and staging.
Continue with the next already-agreed slice, or return to Plan after the final
commit.

When switching is enabled, call `switch_agent` alone for each switch and
continue on the next turn after it succeeds. If a switch is rejected, stay
in the current mode and wait for the user's direction.

## See Also

Per-increment verification is the local check. Before declaring a task done, apply the project-wide Definition of Done as the final gate, the standing bar every increment clears regardless of the task.
