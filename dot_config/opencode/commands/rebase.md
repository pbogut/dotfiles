---
description: Help rebase and resolve conflicts
agent: plan
subagent: false
---
Options: $ARGUMENTS

If this worktree is not currently doing rebase, then 
start rebase on top of branch provided in options.
If it already has rebase going, then keep working on it.

Please, can you check any conflicts and let me know:
- What was the original change
- What is the new change
- How they conflict and why
Give me recommendation for how it should be resolved.

Do not resolve anything without confirmation, once confirmed
resolve the issues and run `git rebase --continue` and report 
another conflict if it happens.
