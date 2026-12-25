---
name: decision-review
description: Review how a change was implemented. Use when asked for a decision review, an implementation report, or when incremental-implementation selects decisions mode. Identify assumptions, departures from existing patterns, scope changes and issues, including those already fixed.
---

# Decision review

Help the user understand what the implementation does, where the agent made
choices and what those choices cost. Maintain one cumulative implementation
report for the task. A standalone review is read-only apart from the report.

## Establish the scope

Use the agreed request, plan, acceptance criteria and applicable repository
instructions. Identify the branch, base and reviewed commit or working tree.
For a branch, compare the merge base with the reviewed tip. Include staged,
unstaged and relevant untracked files for work in progress. Separate unrelated
edits. Ask if the intended changes or requirements are ambiguous. A standalone
review can only describe earlier mistakes when evidence survives in the
report, commits or other available records.

## Get an independent account

Ask a fresh read-only reviewer to examine the actual change. Give it the scope,
requirements, comparison and project conventions. It should return findings
to the main agent without editing files, writing documents or delegating again.
If independent review is unavailable, disclose that limitation.

Have the reviewer trace callers and dependencies, compare similar existing
features and answer these questions:

- How does a real request travel through the changed code? Which existing
  mechanisms does it reuse, bypass, duplicate or replace?
- Who now owns the data and behaviour? Which interfaces, dependencies or
  failure paths changed?
- Which defaults did the author choose where the request was silent? Check
  retries, timeouts, fallback values, permissions and other observable effects.
- What was added outside the request? What trade-offs or workarounds remain?

For each consequential choice, cite a file and line or symbol, explain the
effect and give a plausible alternative if useful. Distinguish requirements,
existing conventions and agent choices. Label inferred reasons and unknowns.
Include choices the reviewer agrees with. Check findings against the code.

## Maintain the report

The main agent owns the report. Before fixing a deviation, save the observed
call sites, the expected path through a comparable implementation and the
consequence. After each correction, record the resolution and verification.
Mention routine fixes without stopping for approval. Keep the original
evidence visible even when the final diff no longer shows the problem.

- **Current implementation:** Explain the flow in a few lines. Use a short
  call tree when it helps.
- **Decisions:** Record the choice, its origin, rationale and impact. Include
  implicit behaviour, departures from conventions and additions to scope.
- **Issues found:** Retain each confirmed issue, where it occurred, its
  consequence, status and resolution. Update existing entries in place. Keep
  resolved issues visible even if the agent fixed them before presentation.
- **Verification:** State what passed, what failed and what remains unverified.

For example: "TrackingController bypassed CourierDriver and skipped shared
logging. Fixed by routing tracking through the driver. The tracking integration
test now checks that path." Only claim a fix or check supported by evidence.

## Save and present

Use the `document` MCP server in Plan or Build. On a default branch, confirm the
session's task with `plan_read`. Use `plan_list` and `plan_select` to resume
or name the task when needed. Other branches normally use one unnamed task.
A report can exist without a plan. Never create a placeholder plan.

1. Read `document_read` with `{"key":"implementation-report","details":true}`.
   Pass `name` for named tasks when needed. A null overview means no report.
2. Use `document_update` with the returned `remote`, `branch`, `name` if
   present, `key` and `revision`. Copy the revision even for a missing
   document. Supply a nonempty `overview` of at most 2,000 characters and
   full Markdown in `details`. Save quietly. On conflict, confirm the task,
   reread and reconcile. Never overwrite another task or carry an old draft
   into a reused task name.
3. When presenting, call `document_read` with the saved key, task name if
   present, exact saved `revision` and `details: true`. Verify the identity
   and revision, then show that Markdown in chat. Never silently substitute
   another version. If the tools are missing, the identity differs or a
   read or save fails, disclose the problem. Show the available report inline,
   clearly marked unsaved or unverified. Keep it outside the checkout.

Present at the end of a standalone review or task, and on explicit request.
During implementation, raise unresolved decisions before more work depends
on them. Explain the options and recommendation, then wait for the user.
Follow the active review and switching rules. Saving or showing a report
does not authorize implementation, acceptance or a commit.
