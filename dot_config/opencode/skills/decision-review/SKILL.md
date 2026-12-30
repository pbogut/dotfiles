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
symbols. Append corrections as new entries. Identify the earlier decision
and explain what superseded it.

Before correcting a confirmed issue, save the observed behaviour, expected
behaviour, location and consequence. Append the resolution and verification
with a reference to the issue. Keep the evidence even if the final diff hides it.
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

When rereading, match the saved `remote`, `branch`, `name` and `key`. If
the latest revision changed, check that `document_read` can still read
the previous saved revision of that key and task with `details: false`.
This catches an archive followed by reuse of the task name. If the check
fails, the identity differs or a previously missing report changed, stop
and re-establish the task before writing. Never transfer an old draft to
a new task.

1. Start with `document_read` for `{"key":"implementation-report"}`. Pass
   `name` for named tasks when needed. A null overview means no report.
   On resume, request `details: true` and read the full report.
2. Save quietly with `document_append`. Copy `remote`, `branch`, `name` if
   present, `key` and `revision` from the last document response, even for
   a missing report. Include a nonempty `overview` of at most 2,000 characters
   on creation. Send only the new Markdown in `details` for each decision,
   issue, resolution or progress entry. Reuse the returned metadata for the
   next append without rereading the report. If the outcome is uncertain,
   check the saved text before retrying to avoid duplicate entries.
3. To assemble the final report, call `document_read` with `details: true`
   and check continuity as above. Use `document_update` with the verified
   latest identity and revision, an updated `overview` and the complete
   Markdown in `details`. If an older server lacks `document_append`, use
   this full read and update for each save as well. On conflict, repeat
   the checks and reconcile changes.
4. When presenting, call `document_read` with the saved key, task name if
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
