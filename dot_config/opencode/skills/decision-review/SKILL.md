---
name: decision-review
description: Record decisions throughout incremental implementation in every review mode. Use for decision reviews and implementation reports, including the final summary, plan drift and diagrams.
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

## Record decisions as you work

The main agent maintains one [Project MCP document](#save-and-present).
At the start, save the agreed scope, starting revision and any existing local
changes relevant to the task. On resume, read the full report and continue
from it. Keep the original agreement visible when requirements change.

Save every implementation decision when made. Record who made the choice,
what prompted it, its rationale, trade-offs and effect. Include assumptions,
implicit defaults, alternatives considered and references to files or
symbols. Mark later changes to a decision and explain what superseded it.

Before correcting a confirmed issue, save the observed behaviour, expected
behaviour, location and consequence. Update that entry with the resolution
and verification. Keep the evidence even if the final diff hides the issue.
After each increment, save what changed, review outcomes, checks and commit
IDs or outstanding edits. Keep secrets out of the report.

## Get an independent account

For a standalone review, each `decisions` mode increment and the final check
in every mode, ask a fresh read-only reviewer to examine the actual change.
For the final check, reread the report and compare the entire task from its
original base through the final working tree. Include earlier increments.
Give the reviewer the agreement, recorded decisions, comparison and project
conventions. Ask it to flag missing decisions and differences between the
report, the request and the code. It should return findings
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

## Assemble the final report

Reconcile the saved record with the independent findings and actual changes.
Keep the full history. Write the summary last and put it first. Save these
sections together in the document's Markdown `details`:

1. **Executive summary.** In a few lines, highlight the biggest changes and
   their impact, key decisions, significant drift, open risks and test status.
2. **Implementation flow.** Explain how the result works. When a workflow,
   dependency, data path or state transition is easier to follow visually,
   include a fenced `mermaid` flowchart of the verified implementation.
   Keep the prose useful without rendering. Skip the diagram for simple edits.
3. **Plan drift.** Compare the original agreement with delivery. For each
   addition, omission, behaviour change or departure from convention, show
   what was planned, what happened, why and the impact. Distinguish approved
   changes from agent choices and unresolved differences. Say when none were found.
4. **Decisions.** Include the complete decision record with evidence, including
   decisions later revised. Label inferred reasons and unknowns.
5. **Issues and verification.** Include resolved and open issues, checks that
   passed or failed, unverified behaviour, task commits with short descriptions
   and any uncommitted work. Only claim results supported by evidence.

## Save and present

Use the `project` MCP server in Plan or Build. On a default branch, confirm the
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
   and revision, then print the complete Markdown in chat, including the
   summary and any diagram. Never silently substitute
   another version. If the tools are missing, the identity differs or a
   read or save fails, disclose the problem. Show the available report inline,
   clearly marked unsaved or unverified. Keep it outside the checkout.

Present at the end of a standalone review or task, and on explicit request.
During implementation, follow the active review, commit and switching rules.
When a decision needs the user, explain the options and recommendation before
dependent work proceeds. Saving or showing a report does not authorize
implementation, acceptance or a commit.
