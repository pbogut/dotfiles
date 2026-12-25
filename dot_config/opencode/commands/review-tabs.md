---
description: Open one visible herdr-app tab per review finding and ask for a proposed fix
agent: plan
subagent: false
---

Dispatch the findings from the most recent code review in this conversation.
Options: $ARGUMENTS

Use **herdr-app**. Its operating instructions are `herdr-app --skill`.
The `herdr` skill and CLI are for a different program. Do not use them,
check `HERDR_ENV`, or launch internal OpenCode subagents.

1. Read `herdr-app --skill`. Run `herdr-app ls` and find the space containing
   this terminal by matching `$HC_TERMINAL_ID` against the listed terminals.
   Use that explicit space ID even if another space has focus.

2. Default to all findings in review order, report standards findings starting 
   at `std-01` and specification findings starting at `spec-01`. Honor requests
   such as “first only”, “P1 only””. If a tab already
   contains the same assignment, reuse it without resending. Skip names
   occupied by unrelated tabs. If there is no review in context, ask for it.

3. For each selected finding, write a self-contained prompt. Include its
   priority, triggering example, consequence, and file references. The new
   agent cannot see this conversation. Include in the prompt:
   Check finding first and try to disprove it. Confirm a finding if you can 
   demonstrate a real business consequence or an explicit specification 
   violation, not merely a change in technical behaviour.
   If you can't disprove it then check the current branch, cite an existing fix
   if present, or propose the smallest fix and one regression test. You should
   also present realistic scenario that will cause the finding to cause real
   issues. “Reply in this tab. Do not edit files, commit, or start other
   agents.”

4. Open a visible tab without moving my focus. Pass the finding directly to
   OpenCode with `--prompt`. Use JSON encoding so quotes and shell characters
   in the finding survive intact. With `space`, `name`, and `prompt` set:

   ```sh
   argv=$(jq -cn --arg prompt "$prompt" '["opencode","--prompt",$prompt]')
   herdr-app do tab.new --space "$space" --name "$name" \
     --folder "$PWD" --argv "$argv" --focus false
   ```

5. Verify the returned terminal with `hc get` and `hc read`, and confirm
   the tab is in the intended space with `herdr-app ls`. A tab ID alone
   does not prove OpenCode received the prompt. If startup failed, recover
   in that same tab rather than creating a duplicate.

Report which tab received each finding. Leave the tabs open for me.
