---
name: decision-review
description: Append decisions to the Project MCP log during implementation in every review mode. Use for decision reviews and for generating implementation reports from the saved plan and decision history.
---

# Decision review

Help the user understand what the implementation does, where the agent made
choices and what those choices cost. Record decisions as they happen.
Generate the report at handoff, for a standalone review or on request.

## Establish the scope

Use the agreed request, plan, acceptance criteria and applicable repository
instructions. Identify the branch, base and reviewed commit or working tree.
For a branch, compare the merge base with the reviewed tip. Include staged,
unstaged and relevant untracked files for work in progress. Separate unrelated
edits. Ask if the intended changes or requirements are ambiguous. A standalone
review can only describe earlier mistakes when evidence survives in the
log, commits or other available records.

Use the `project` MCP server in Plan or Build. Confirm the task with
`plan_read` and `details: true`. On a default branch, use `plan_list` and
`plan_select` when a task needs selecting. Other branches use one unnamed
task. A standalone review can proceed without a plan. Never create a
placeholder plan for a review.

## Record decisions as you work

At the start and after a restart or compaction, use `decisions_read` to
read the current log for the task. Each implementing agent, including
subagents, calls `decisions_append` independently on that task. Concurrent
appends are fine. Send only the new Markdown entry. The first append
creates the log.

- Record each decision when made. Include who chose what, the reason,
  alternatives considered, trade-offs and impact. Record user choices,
  assumptions and implicit defaults. Cite relevant files or symbols.
- Before fixing a confirmed issue, record the observed and expected
  behaviour, location and consequence. Append the resolution and checks
  with a reference to the issue, even if the final diff hides it.
- Correct or reverse a decision by appending an entry that identifies
  what changed and why. Leave earlier entries intact. Keep secrets out.

If an append's outcome is uncertain, read the log before retrying to avoid
duplicates. Disclose missing tools or unsaved entries. Never write decisions
through the document tools or use the report as a running log.

## Get an independent account

For a standalone review, each `decisions` mode increment and the final check
in every mode, ask a fresh read-only reviewer to examine the actual change.
For the final check, reread the plan and decision log and compare the entire
task from its original base through the final working tree. Include earlier increments.
Give the reviewer the agreement, recorded decisions, comparison and project
conventions. Ask it to flag missing decisions and differences between the
log, the request and the code. It should return findings to the main agent
without editing files, writing to Project MCP or delegating again.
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

Report generation and standalone reviews leave the plan and decision log
unchanged. Read the full plan and use `decisions_read` for the latest log
after all implementing agents finish, or for a specific revision if requested.
Cite the plan and log revisions used. Compare the entries with the agreement,
independent findings, actual changes and verification results. If records are
missing, say what is unavailable and distinguish evidence from inference.

Write the summary last and put it first. Save these sections together in
the report's Markdown `details`:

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
4. **Decisions.** Explain consequential choices and their effects. Include
   important reversals and why they happened. Cite the evidence and label
   inferred reasons and unknowns. Keep the raw log available separately.
5. **Issues and verification.** Include resolved and open issues, checks that
   passed or failed, unverified behaviour, task commits with short descriptions
   and any uncommitted work. Only claim results supported by evidence.

## Save and present

Only the main agent saves the generated `implementation-report`.
When rereading, match the saved `remote`, `branch`, `name` and `key`. If
the latest revision changed, check that `document_read` can still read
the previous saved revision of that key and task with `details: false`.
This catches an archive followed by reuse of the task name. If the check
fails, the identity differs or a previously missing report changed, stop
and re-establish the task before writing. Never transfer an old draft to
a new task.

1. Call `document_read` for `{"key":"implementation-report","details":true}`. Pass
   `name` for named tasks when needed. A null overview means no report.
2. Save the complete report with `document_update`. Copy `remote`, `branch`,
   `name` if present, `key` and `revision` from the report read, even for
   a missing report. Include a nonempty `overview` of at most 2,000 characters
   and the full Markdown in `details`. On conflict, reread the report, check
   continuity as above and reconcile changes.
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
