# Herdr App configuration

Chezmoi manages these files. The `pbogut` layout uses bottom tabs and gapless
panes with square 1 px borders when split. The focused pane uses the accent color.
Terminal text matches Alacritty's 12 pt at 16 px.

The keyboard mods require Herdr App 0.1.20 or newer.

Chezmoi selects `pbogut` for the next app launch. `modify_shared.json` sets
the `layout` key in Herdr's `shared.json`, preserving the other saved state.
Choosing another layout in the app lasts until the next chezmoi apply.

## Keys

`keys.json` keeps the app's standard shortcuts and adds:

| Key | Action |
| --- | --- |
| Ctrl+G | Bottom shortcut bar |
| Alt+Esc | Copy mode |
| Alt+U | Open a visible URL or file path |
| Alt+O | Show space hints; tap again for the spaces picker |
| Alt+I | Show agent hints; tap again for the agents picker |
| Alt+H | Project task picker |
| Ctrl+Shift+K | Go to space/tab/agent picker |
| Ctrl+Alt+P | Project picker |
| Ctrl+Shift+P | Command palette |
| Alt+T | Toggle sidebar |
| Alt+P / Alt+N | Previous / next tab |
| Ctrl+Alt+D | Toggle between the two most recently focused tabs in this space, including tabs selected by mouse or script |
| Ctrl+Alt+O | Focus the most recently visited tab in this space with a pane running OpenCode. If none qualifies, stay here. |

The searchable pickers accept Ctrl+J to move down and Ctrl+K to move up while
their search field is focused. Up/Down also work; Enter selects a result.

Open tabs with a direct [named-tab shortcut](#named-tabs) stay on the left.
Only the tabs after the divider appear in the `‹ 3` and `5 ›` overflow menus.
For example, `oc-4` stays pinned and `oc-5` scrolls with the other tabs.
Click a count to list the tabs hidden in full or in part on that side. Click
a row or use Ctrl+J/K or Up/Down and Enter. Esc cancels.

In narrow windows, Files and Changes switch to icons and pinned labels get
shorter. If the pins still don't fit, scroll them separately or use a tab's
shortcut to bring it into view. Drag to reorder within either group.

In a single-pane tab, press Alt+U and type the letters drawn on a URL or file.
Files must exist on the pane's machine. Absolute paths work directly, and
relative paths use the pane's working directory. Enclose paths with spaces in
quotes or parentheses, such as `(/tmp/My Screenshot.png)`. After you choose a
hint, the overlay closes and the shortcut controller checks the file's MIME
type with `file`. Images, PDFs, audio and video open with `xdg-open`.
Other files open in the space's `nvim` tab.
`src/main.lua:20` and `src/main.lua:20-22` both jump to line 20.
`src/main.lua#L20` and `src/main.lua#L20-L22` open at the same line.
Both range formats also accept an en dash.
Backspace removes a letter; Esc cancels.
URL hints use printed `http://` and `https://` addresses in the current viewport, including
scrollback. A hyperlink whose destination is hidden behind a label is skipped.
The overlay uses a snapshot, so press Alt+U again for fresh output.
It reads the visible terminal cells through `terminalRows()`, including their
actual widths and soft-wrap flags, in batches of at most 128 rows.

Ctrl+click on a file uses the same Neovim launcher, including from split panes.
The clicked pane supplies the space, machine, and working directory.
Line suffixes select the requested line; URLs keep Herdr's normal click behavior.
The layout enables this through `link_handlers: ["pbogut-links"]`.

**OpenCode chat wraps.** When Herdr identifies the focused program as `opencode`,
`mods/pbogut-links/opencode-wraps.js` handles URLs and paths that OpenCode splits across
chat rows. It measures the chat column from the prompt's `╹▀▀▀` border to exclude
the sidebar. For `http` followed by `://host`, the hint on `http` opens the whole
URL. A URL in parentheses that closes on a later row also opens in full from
the first hint, including in an indented list item. If the wrap is ambiguous,
the first hint opens the short URL and the second opens the joined URL.
In Markdown tables, URL and file hints follow wraps inside
the same cell even when the prompt border is offscreen.

**Lazygit panel wraps.** `mods/pbogut-links/lazygit-wraps.js` finds panels by
their box borders, regardless of their titles. It checks for URL and path continuations
only inside the same panel. For a Git push URL that wraps at `/-`, the hint on
`https://` opens the short URL; the hint on `/merge_requests` opens the full
URL with its branch query.

In either program, if `src/` wraps onto `main.lua:20-22`, the hint on `src/`
opens `src/main.lua` at line 20. If the first fragment and the joined path are
different existing files, the first hint opens the shorter file and a hint on
the next row opens the longer one.

Ctrl+G opens a full-width overlay over the tab bar, above the status bar.
The terminal stays fully visible without resizing. Shortcuts use
outlined keycaps in the current theme's colors.
An action or cancellation closes the overlay and returns focus to the terminal.
Prefix bindings live in `mods/pbogut-keys/bindings.js`.
All pickers call `assignHints(ids, options)` in `mods/pbogut-tabs/hints.js`.
The Spaces and Agents sidebars reserve `j` and `k` for navigation. The folder filter uses the full key order, and tasks pass their configured hints in `assigned`.
The `pbogut-keys/hints.js` source links to it so chezmoi installs the same file inside both mods.
The controller shares `open-file.js` with `pbogut-links` the same way.

| After Ctrl+G | Action |
| --- | --- |
| c | New tab |
| C (Shift+C) | [New project](#new-project) |
| q | Close current tab |
| f | Open the shared folder filter |
| v / s | Split right / down |
| S (Shift+S) | Snooze the current space |
| Z (Shift+Z) | Suspend the current space |
| n | [Create a child worktree](#create-a-child-worktree) in a new project space |
| N (Shift+N) | New sibling under the current worktree's immediate parent |
| D (Shift+D) | [Remove the current worktree and its local branch](#remove-a-worktree-and-branch) after confirmation |
| x | Close project with teardown, or normally close an ordinary space |
| Ctrl+G | Send Ctrl+G to the focused terminal |
| Escape | Cancel |

Double Ctrl+G uses Herdr's `terminal.send_key` command. It sends through the
terminal's existing connection using the program's current keyboard mode.
Local and remote terminals keep their size, and repeated presses stay responsive.

Alt+Esc opens copy mode directly. Its hints use a single row in the same bottom
overlay. Copy and cancel stay visible on the right; the other hints clip when
space runs out. Neither overlay resizes the terminal, and opening one replaces
the other. Both follow window resizing while open, preserving copy selection.
Copy mode uses the app's terminal selection.
Move with `hjkl`,
start or stop selection with `v`, and select lines with `V`.
`w` moves to the next word start, `e` to the current or next word end, and
`b` to the previous word start. Letters, numbers, and underscores form words;
punctuation forms separate runs. Word motions extend `v` selections and cross
lines and scrollback. They read cells from the attached terminal view through
`terminalRows()` in batches of at most 128 rows, fetching another batch only when
a motion needs it. Queued motions and copying wait for selection updates.
`W`, `E`, and `B` use whitespace-separated words, keeping paths and URLs together.
Before selection starts, movement highlights only the copy cursor's cell.
Line selection includes indentation and keeps whole lines when moving with
`j` / `k`, including when reversing direction. Horizontal motions leave the
selected lines intact.
Selections use exact `terminal.select` endpoints. Native whole-row selection
keeps blank and soft-wrapped rows as well as indentation.
`0` and `$` move to line edges. `^` moves to the first non-whitespace character
on the current terminal row. `gg` and `G` move to the history edges.
Ctrl+U and Ctrl+D move half a page up or down, preserving the column.
Ctrl+B and Ctrl+F move a full page. Both extend `v` and `V` selections.
`y` copies and exits. Escape cancels. Exiting clears the
selection and returns to the live screen.

## Named tabs

The `pbogut` layout loads `mods/pbogut-tabs`, a native App mod. These shortcuts
focus the named tab in the current space, or create it and launch its program:

| Key | Tab |
| --- | --- |
| Alt+J | `nvim` |
| Alt+K / Alt+L | `shell` / `shell-2` |
| Alt+; | `dev` |
| Alt+M / Alt+, / Alt+. | `sql` / `rest` / `git` |
| Ctrl+Alt+J | `oc-1` |
| Ctrl+Alt+K / Ctrl+Alt+L / Ctrl+Alt+; | `oc-2` / `oc-3` / `oc-4` |

Alt+H/J/K/L override pane navigation in this layout. New tabs start in
the space's configured folder. Tabs use a fixed order:
`nvim`, `shell`, `shell-2`, `dev`, `sql`, `rest`, `git`, `docker`, numbered
`oc-N` slots, then `shell-3`. OpenCode slots sort numerically. Other tabs follow
in their existing relative order. Each new tab restores this order in its space.
Switching to an existing tab preserves manual tab order, including when you use
a named-tab shortcut. Loading the mod and opening or reloading a project also
restore the fixed order. Project definitions only choose which tabs open automatically.
Repeated shortcuts reuse existing tabs. They preserve the running program
and its working directory. Shortcuts retain the initial unnamed tab.
Program-backed tabs replace the launcher's shell with `exec`. Exiting the
program closes its pane, and the tab closes when its last pane exits.
The shortcut creates a fresh tab the next time it is used.

The mod uses the App's `spaces()`, `nextCommand()`, and `run()` APIs. A zero-height
layout block keeps the controller loaded. It waits for a created tab to appear
before processing the next creation request.

Neovim starts through `herdr-app-vim`, with an App-specific socket for its
`HC_TERMINAL_ID`. Multiple Neovim terminals can run in the same space.
The App's lazygit config uses that helper to open files and return to the
named `nvim` tab. The helper resolves that tab's terminal through `herdr-app ls`
and receives `HERDR_APP_HOME` and `HERDR_APP_SPACE_ID` from the mod.
The old TUI uses its existing helpers and separate socket directory.

In a project, the `dev` role runs the command from `herdr-project.json`.
When `dev` is omitted, or in an ordinary space, it runs `make dev` if a
`Makefile` exists, or exits immediately otherwise.
The tab closes when the command exits, including on failure.
Named program tabs also recover after reboot or process loss, as described below.

## Program recovery

New `nvim`, `git`, `dev`, `sql`, `rest`, and `docker` tabs register their command,
launch directory, and terminal identity through `herdr-app-tab`.
Core keeps this record in the terminal's labels.
After a reboot or process loss, `~/.zshrc.d/herdr-app-tabs.zsh` checks at the
replacement Zsh shell's first prompt and executes the saved command in its
original directory. The tab must still have its registered name.
Recovery preserves the terminal, splits, and focus. Commands keep their normal
exit behavior, including closing the pane on a nonzero exit.
Existing tabs register when closed and reopened.
Neovim opens fresh through its editor-socket helper. The `dev` tab replays the
command captured at launch, even if `herdr-project.json` has since changed.
Recovery starts programs directly, without rerunning project setup.

## OpenCode sessions

Each space's `oc-1`, `oc-2`, and other numbered OpenCode tabs remembers its own
selected root conversation. The local OpenCode `herdr-subject` TUI extension
records selections in the core's `pbogut-opencode` document, keyed by space ID
and slot name. Document version checks preserve concurrent updates from other
tabs. Child sessions resolve to their root; visiting Home retains the last
conversation. Unmanaged tabs do not write this cache.

Neovim's review and send pickers match live OpenCode terminals by terminal ID,
regardless of tab name. The same extension labels each terminal with its
selected root session and OpenCode process ID. The picker checks that process
is still in the foreground, so a shell tab can run OpenCode without acquiring a
recovery slot.

Named tabs launch through `herdr-app-opencode`. It resumes the slot with
`opencode --session <id>`, or starts without a session when the slot is new.
Normal exit closes the tab. Its shortcut recreates it with the saved conversation.
Closing and reopening the App window reconnects to surviving processes.

After a reboot, a kept shell tab such as `dupa-34` also resumes the conversation
that was open in it. The extension records the session directory on that
terminal. When you quit OpenCode, the next Zsh prompt clears that record.
If Herdr restarts first, the replacement Zsh opens the saved session in its
directory. Quitting it brings back the shell. Renaming the tab is fine.

For a numbered OpenCode tab, core recovery first creates a replacement shell
in the same terminal. `~/.zshrc.d/herdr-app-opencode.zsh` checks once at that
shell's first prompt. It verifies the root process ID, terminal labels, saved
slot owner, and current tab name, then replaces the shell with OpenCode in the
original project folder. The tab ID, terminal ID, splits, and focus survive.
This automatic recovery requires Zsh to remain the core's recovery shell.
Renamed numbered tabs and nested shells do not trigger slot restoration.

New tabs load the changes automatically. In an existing custom shell tab, source
`~/.zshrc.d/herdr-app-opencode.zsh` at the shell prompt before launching OpenCode.
In an already-open numbered tab, run `/reload` in OpenCode.
The App launcher clears inherited old-Herdr pane variables;
OpenCode running in Herdr TUI continues using the existing official integration,
title reporting, and workspace-local session caches.

## OpenCode Pocket

The `pbogut-tabs` controller connects to Pocket on `127.0.0.1:47654` and
the development server on `127.0.0.1:47655`. Each connection retries after
two seconds, including when `~/.local/state/opencode-pocket/plugin-token`
is missing or empty. The controller reads the trimmed token on each attempt.
Only use these ports on a trusted host. The token authenticates Herdr to
Pocket. Any process that takes either listening port can receive the token
and issue requests. The protocol does not authenticate the listener.

Each message is one JSON object followed by a newline. Pocket sends ASCII
with non-ASCII characters escaped. Herdr writes UTF-8. Herdr sends
`{"type":"hello","version":1,"token":"..."}` and waits for `{"type":"ready"}`.
It then sends `{"type":"spaces","spaces":[...]}` immediately and whenever
the snapshot changes. Reconnecting sends the latest snapshot again.

Spaces follow the sidebar's order before folding and filtering. The controller
waits for each machine's layout and project document, omits disconnected
machines and includes ordinary and suspended spaces.
Each row contains `id`, `machine`, `name`, `folder`, `branch`, `color`,
`projectId`, `parentSpaceId`, `childName`, `ahead`, `behind`, `suspended`,
`snoozed`, optional `progress`, `canCreateChild` and `tabs`. Each live tab
has `id`, `name` and `terminals`, the HC addresses of its panes in order.
All addresses use the App's machine prefix for remote targets. Local
`machine` is `null`. A suspended space shows its live placeholder.

`folder` is a sidebar label. Marked projects use their configured checkout
for branch and counts, even if a shell changes directories. `projectId`
groups the branches under a project header. It uses the first root ID in
lexical order and can change when group membership changes. `parentSpaceId`
is set only for a visually nested row. `canCreateChild` is a hint. The
worktree helper checks the checkout and Core record before creation.

Pocket sends `{"type":"request","id":"...","action":"...","spaceId":"...",...}`.
Herdr echoes the request ID in `{"type":"result","id":"...","result":{...}}`
or `{"type":"result","id":"...","error":"..."}`. Replies can arrive out of
order. These are the only actions:

| Action | Additional fields | Result |
| --- | --- | --- |
| `open` | `slot`, such as `oc-3` | `spaceId`, `slot`. Reuses or queues the named OpenCode tab. |
| `wake` | None | `spaceId`. Queues the usual restore if suspended. Wait for `suspended: false` before opening tabs. |
| `preview` | `name`, the normalized child suffix | `previewId`, `branch`, checkout path `folder`, `head`, `mode`. The commit is the parent tip for `create`, the reserved base for `retry`, or the existing child tip for `open`. |
| `create` | `previewId`, boolean `openCode` | Child `spaceId` or, while queued, `branch`. `slot` is `oc-1` when requested and `null` otherwise. |

Confirm the preview on the same connection and parent within five minutes.
Herdr keeps the latest 32 previews per connection. Each confirmation consumes
its preview, even if the parent is unavailable. A retry needs a fresh preview.
Opening an existing child preserves
its commits. A requested `oc-1` joins the normal configured tabs after setup
succeeds. These actions leave the desktop selection alone. If you select
the child's initial shell during setup, Herdr keeps that shell open.

Success can mean queued. Follow snapshots for the new space or tab. Herdr
reports later launch, setup or restore failures on the desktop. A bad project
configuration can still leave the child open with a shell. Accepted work can
continue after disconnect. Check the new snapshot before retrying. Malformed JSON,
request lines over 64 KiB or more than 64 outstanding requests and queued
replies close that connection.

For isolated tests, set `pocketTokenPath` and `pocketPorts` in the
`pbogut-tabs` block's `content.props`. Set `pocketPorts` to `[]` to disable
both clients. The native test below uses a disposable home, Core, Git checkout
and display, a loopback test server and a stand-in OpenCode launcher.

## DMS agent status

The `pbogut-agent-status` controller stays loaded in the `pbogut` layout.
Herdr refreshes it when its native agent list changes. It sends agent addresses,
displayed statuses and focus flags to the DMS Herdr Agents helper over a persistent
connection to `127.0.0.1:47653`.

It sends a snapshot on connection and whenever those values change. It makes no
CLI calls or periodic status queries. This gives the widget Herdr App's
finished-but-unseen `done` state and its focused-agent badge and sorting.
The helper still gets agent titles and terminal lifecycle events from `hc`.

Closing the app or unloading the controller closes the connection. The widget
then uses core status with no focused app agent. If DMS restarts, the controller
reconnects and sends its current snapshot. Connection failures retry after two
seconds; a connected, unchanged app sends nothing.

Tests can override the port with the mod's `port` prop and the helper's
`HERDR_AGENTS_PORT` environment variable.

## Projects

Ctrl+Alt+P opens the native `pbogut-projects` popup. Open projects come first,
followed by projects from `ls-project -f` in its recent-first order.
The header shows the selected machine, initially the active space's machine.
Tab cycles through this computer and connected machines; Shift+Tab cycles backwards.
Each switch reloads that machine's discovered and open projects, keeps the search text,
and resets the selection. Late responses from previous loads are ignored.
Projects already open on that machine appear once. Type to search names, full
paths, or directory aliases; multiple search words can match different parts of a path.
Use Up/Down or Ctrl+J/K and Enter, or click a row. Escape closes the picker.

Selecting an open project focuses it. Selecting a project creates a space on the
selected machine in that directory with its compact project label. Its shared project definition
supplies the tabs; without one, the App's fallback definition opens `nvim`.
Project matching uses its configured folder, so changing a terminal's working
directory does not cause duplicate spaces. Matching includes the machine, so
identical paths on different hosts stay separate. Existing custom space names are shown.

The project picker, **New project** and the worktree actions open marked
projects. The controller records their exact space IDs in the
`pbogut-projects` document on the machine that runs the terminals.
Existing unmarked spaces stay ordinary; there is no automatic conversion.
The picker ignores ordinary spaces, even in a discovered project's directory.
Such a project has no open badge, and selecting it creates a separate project
space. Ordinary spaces remain available through the sidebar and Go to picker.

All `herdr-project.json` behavior applies only to marked projects: names,
initial tabs, dev overrides, tasks, setup, teardown, and explicit config reloads.
Ordinary spaces retain their native names and Git branches. Named-tab shortcuts
still work there without reading either the project or fallback definition.

### New project

Press Ctrl+G, then Shift+C, choose **New project** in the command palette,
or click **+** beside the folder controls in the Spaces header.
Enter a name and press Enter or click **Create**. Herdr runs `git new --json`
on the machine shown in the dialog and passes the name unchanged as one argument.
That machine needs the `git new` wrapper on its PATH.

Herdr opens the checkout in the JSON `path` field with the usual project setup
and tabs. For example, entering `test` runs `git new --json test` and can open
`/storage/projects/github.com/pbogut/test/master`. If Git fails, edit the name
and retry in the dialog. If Git succeeds but Herdr cannot open the space,
confirm the retry to open the same checkout without running `git new` again.
If Herdr returns a space ID before the layout arrives, the app waits 15 seconds,
then continues watching for that ID in the background for up to ten minutes.
For an ordinary space, use **New space** or Ctrl+Shift+N.

### Sharing projects across devices

Each Herdr Core keeps its own `pbogut-projects` document. With the updated
`pbogut` layout on both devices, you can suspend a project on one and wake it
on the other. The same document holds project markers, child worktrees, automatic naming state,
activity timestamps, Keep awake, snoozes and manual folder assignments.
Window focus, tab selection, folder filters and folded folders stay local.

On first connection the tab controller imports existing settings for that
machine. Existing Core values win, except that activity keeps the newest
timestamp. Open the updated layout on the device that originally suspended a
project to import its saved tabs. An older client can still close terminals
based on its own activity history, so update both devices before using them
together.

The local `documents.mjs` helper uses Node, `hc connect` and `hc events`.
Core routes requests to the selected machine. The controller refreshes its
local cache on connection and when Core reports a document change. A version
conflict triggers a fresh read and a merge of changed entries. Suspension
requires a saved tab list on Core before programs close. Suspend and wake
take a per-space lock that expires after 12 minutes if the client crashes.

The controller keeps recording visits to known projects if the Core document
is temporarily unavailable. Automatic suspension waits for a successful sync
on that machine. Other machines can still run their own startup checks.

**A project selected on another device can still be suspended** before that
device reports activity. Use **Keep awake** for a project that must stay open
across devices.

`mods/pbogut-projects/projects.json.tmpl` gets the project root and directory
aliases from chezmoi. The mod reads that machine's rendered JSON and runs its
`ls-project` script through the App's `exec()` API. Remote machines need those
settings and the helper scripts deployed there. Remote paths use that core's
`HOME` and `HERDR_APP_HOME`, falling back to `$XDG_CONFIG_HOME/herdr-app` or
`~/.config/herdr-app`. Lookup failures stay visible under the selected machine;
they never fall back to local results. Creation calls the local
`herdr-app do space.new` API with the target machine and `HERDR_APP_HOME`.
Its response identifies the exact space to mark, even if another space opens
in the same directory concurrently. Selection uses the native `run()` command.

The results use a native virtual list with 48 px rows. It builds the visible
rows and a small buffer, rather than every discovered project. Mouse selection
uses each space ID or project folder, so scrolling and filtering do not change
which project a click opens.

Ctrl+Enter opens a native "New dated worktree" name prompt for the selected
project. Enter or Create runs `~/.scripts/git-new-dated-worktree` from the
repository's `.bare` root, with spaces in the name changed to hyphens, just
like `herdr-project`. The existing script chooses the date prefix and source
branch. On success, the picker opens a space in the new worktree.
Escape or Cancel closes the prompt; creation errors stay in the prompt so
the name can be corrected and retried.

This action uses `.bare` repositories on the displayed machine, including its
`git-new-dated-worktree` and `git-wt` helpers. Repository paths containing
whitespace are rejected because the existing `git-wt` helper splits its
worktree listing on whitespace. The picker verifies that the script created
a new registered worktree, since its final path output can mask Git failures.

### Create a child worktree

Open the worktree root as a project and press Ctrl+G, then n. You can also choose
**New child worktree** from the project's context menu or the command palette.
Enter a short name and check the proposed branch and folder.
For example, `tax rate` on `feature/cart` creates branch
`feature/cart--tax-rate` in the sibling directory `feature-cart--tax-rate`.
Start the name with a letter or digit. Spaces become hyphens. Hyphens and
underscores are also allowed.

The child worktree starts at the displayed local commit, including unpushed work.
Staged, unstaged and untracked files stay in the parent worktree. The child gets its
own project space and runs the normal setup and configured tabs on the
parent's machine. That machine needs Git, Node, `getconf`, `flock` and
`~/.scripts/herdr-app-child-worktree`. Herdr checks filesystem limits before
reserving the name. Shorten it if the folder or Git ref would be too long.

You can run **New child worktree** in any active child. For example, creating
`round` in `feature/cart--tax-rate` gives you `feature/cart--tax-rate--round`.
All three checkouts are siblings on disk. Each has its own project space.
Herdr records the immediate parent on Core. If a folder or branch is already
reserved by another parent, choose a different name. Project scripts handle
Docker setup for each checkout.

Press Ctrl+G, then Shift+N for **New sibling**. In `feature/cart--tax-rate`,
entering `receipt` creates `feature/cart--receipt` from the latest local commit
on `feature/cart`. The prompt shows the parent branch and commit. Esc keeps
you in the current space. If the parent project is closed, use **Go to parent**
to reopen it, then press Ctrl+G followed by lowercase `n`.

If creation, opening the space or setup fails, choose **New child worktree** on the
parent and enter the same name. **Retry** resumes an interrupted creation
from the original commit. **Open** verifies the saved child worktree and retries setup
without resetting its branch. Herdr refuses unrelated folders and branches.

Before creating a branch, Herdr saves a pending request on the owning Core.
The helper checks the reservation again before it writes to Git.
Git locks the new worktree with that request ID until the helper records the
checkout identity in `herdr-fork-<id>` in Git's common directory. If the
connection drops, Herdr checks this evidence before opening the worktree.

### Delegate from OpenCode

In the parent's OpenCode tab, ask "Create a child worktree and implement the
receipt layout." The `child-worktree` skill previews the local commit, branch
and path. In Plan mode it stops there. In Build mode the helper can reserve the
child on Core. One connected Herdr App window opens it in the background,
leaving your selection alone. You can also ask to create a child worktree
without assigning work.

An `oc-task` session can delegate another child the same way. The new
session gets its own project and `oc-task` tab. Its parent is the checkout
where you made the request. A pending update or roll-up blocks new children
in that checkout until it finishes or you abort it.

The helper matches `OPENCODE_SESSION_ID` to one live foreground OpenCode
process, its terminal, tab and marked project. Keep the parent conversation
open in just one Herdr App terminal. The OpenCode service and the terminal
must use the same owning Core and user account.

After setup succeeds, `oc-task` opens a new session with the agent, model,
reasoning level and permission rules you had when you delegated. A parent
using `medium` gives its child `medium` even if your default is `xhigh`.
Ask for a different setting explicitly, for example "Use high reasoning in
the child." Retries keep the original choices.

The `herdr-subject` extension confirms the selected session before the helper
queues the task. Approve permissions or answer questions in that tab.
`sent` means OpenCode accepted the message. Check the session for results.
The short purpose appears in the sidebar tooltip. The task and context stay
in a private file under `$XDG_STATE_HOME/herdr-app/assignments` until delivery
is confirmed. Keep secrets out of the assignment.

If setup fails, use **Reload project config** in the child or retry the same
name through **New child worktree** in the parent. If delivery fails, check
the child session, close `oc-task` and reload. The helper uses the original
session and message IDs to reconcile a lost reply. If it finds an unrelated
message, retrying opens a fresh session. Repeating an identical `delegate`
request from the parent reports its state. A different assignment needs a
different name. Waking a suspended child reattaches its OpenCode tabs without
resending the work.

### Navigate child worktrees

The Spaces sidebar lists each child worktree under its parent worktree by
its short name, such as `tax-rate`. When the child appears on its own, the
name includes the parent prefix, as in `cart--tax-rate`. Hover over it for both
full branch names and paths. Herdr uses the relationship saved on the owning Core. A `--` in
an ordinary branch name has no special effect.

The arrows on the right compare the child with its immediate parent branch.
For example, `↓6 ↑4` means the parent has six commits the child lacks and
the child has four commits to roll up. Zero counts stay hidden. The status
icon follows the counts. Ordinary spaces still compare with their upstream.

Click the chevron on any parent row, or select it and run **Toggle child
worktrees** from the palette. Each client remembers its own folds at each
level. Ctrl+Shift+PageUp/PageDown still visits folded children. Selecting one
expands all its ancestors. In Spaces and Agents, combine a child's short name
with any ancestor's name or branch to narrow the results.

Right-click a child and choose **Go to parent**, or run it from the palette.
Each invocation goes up one level.
Herdr checks the original checkout and branch on the owning machine. It
selects the parent space if open, or reopens the project if closed. Selecting
a suspended parent leaves it asleep. Closing or snoozing the parent leaves
its unsnoozed children accessible.

If you switch the parent worktree to another branch, its children appear
separately until you switch back. **Go to parent** checks the parent branch
again before launching setup and each configured tab. A branch change stops
the remaining launches. Programs already running stay open.

Reopening either project in the project picker keeps the original branch
names in the link, even when you temporarily check out a different branch.
On startup and reconnect, Herdr can repair an interrupted link when the
window and the owning Core agree on a single marked project for that checkout.

Update `~/.scripts/herdr-app-child-worktree` on each machine that owns
worktrees. The sidebar uses its `identity` command to distinguish a checkout
from a replacement at the same path.

### Update or roll up a child worktree

Right-click a child or use the command palette. **Compare with parent** opens
a read-only view in `less`. Press `q` to close it. **Update from parent** and
**Roll up to parent** open `oc-integrate` in the child in Build mode, even if
OpenCode defaults to Plan. Confirm the parent branch shown for a roll-up.
The sidebar uses the Agents spinner while work is in progress and the **!**
badge when work needs attention. Hover over the row for the status and reason.
**Roll-up retry 2/50** means the helper is still working. **Waiting for parent**
can mean another child needs to finish restoring the parent's edits.
Archived worktrees have dimmed names.

**Roll up to parent** includes handling local edits automatically. Unrelated
edits stay in place. If paths overlap, the helper temporarily stashes staged,
unstaged and untracked work, fast-forwards the parent and applies the stash
with `--index`. Your edits stay uncommitted. The child still needs to be clean.

If Git cannot restore everything, the sidebar reports **Rolled up, local
changes need resolution**. Continue in the integration tab or choose
**Resume restoring parent changes**. OpenCode handles clear conflicts and
asks about ambiguous edits. Git may need help restoring the original staging
or an untracked file whose name the child now uses. The helper keeps the
stash until restoration succeeds. Resume only restores local work and leaves
the parent's commit alone.

A green **✓** means the child is clean and still at the commit Herdr rolled
up. The parent branch must still contain that commit. Later parent commits
keep the checkmark. New child commits, local edits or untracked files clear
it on the next Git refresh. The child stays open and still blocks its parent's
integration until you archive or [remove it](#remove-a-worktree-and-branch).

#### Roll up all children

Right-click a parent project and choose **Roll up all children**, or use the
command palette in that project. Confirm the parent branch and worktree count
once. A tab in the parent shows progress and the final result for each branch.
Press Enter to close the report.

Herdr visits each registered child after its descendants. For example, starting
in `cart`, it rolls `round` into `tax`, archives `round`, then rolls `tax` into
`cart`. Direct children of the selected project stay active. A clean nested
child whose commit is already in its parent can also be archived. Archiving
keeps branches, checkouts and tabs. A later parent rebase can prevent reopening.

Each new combination gets a separate `opencode run` review in the child.
The helper requires passing project checks on the reviewed commit before
advancing its immediate parent. It skips dirty children, overlapping parent
edits, busy projects and pending operations. It leaves local edits in place
and skips conflicts it detects during the preview. If `round` is blocked,
`tax` stays pending while independent children of `tax` and `cart` can proceed.

The batch uses the owning machine's OpenCode permissions. It stops waiting
for an individual review after 15 minutes. If a review stops after a rebase,
Herdr keeps the original commits available for comparison. Inspect any pending
operation in that child and use **Resume child worktree operation** or
**Abort child worktree operation**. Run the batch again to pick up remaining
branches.

#### Single-child operations

Continue in the integration tab if it is still open. After closing that tab,
use **Resume child worktree operation** to open a fresh Build session for the
pending operation. **Abort child worktree operation** asks for confirmation
before calling the helper. Aborting an active rebase discards pending conflict
resolutions. After a completed rebase it leaves the rewritten commits in place.

In an OpenCode session in the child worktree, use:

- `/child-worktree-update` to update from the parent and test the combined changes.
- `/child-worktree-roll-up` to do the same, then fast-forward the parent.

Both use the `child-worktree` skill in the current session. In Plan mode
they inspect and propose only. In Build mode, OpenCode resolves clear conflicts,
asks about incompatible requirements and checks behaviour even when Git
reports no conflicts. It stops if checks fail or aren't available. `/rebase`
keeps its existing confirmation policy.

Install the skill, commands and `herdr-subject` extension on the OpenCode
machine. Each owning machine needs the updated `herdr-app-child-worktree`
and `herdr-app-opencode` scripts and the matching `mods/pbogut-tabs` files,
including `child-worktree.mjs`, `child-session.mjs`, `roll-up-all.mjs`,
`project-state.js` and `recovery.mjs`. Herdr's actions use OpenCode V2,
`jq` and `less`.
To use the helper directly, run it from the child worktree root in the same
Core session as Herdr:

```sh
herdr-app-child-worktree compare
herdr-app-child-worktree update
herdr-app-child-worktree roll-up
```

Choose one operation at a time:

- **Compare with parent** shows the recorded branches, current tips, outstanding
  commits and diff. `tracked` and `untracked` list local changes separately.
  During a rebase, the comparison uses the original child tip. After a rebase,
  `rangeDiff` compares the two commit series while verification is pending.
- **Update from parent** rebases committed child work onto the parent's local
  commit and stops after verification. The parent can have unfinished edits.
- **Roll up to parent** also fast-forwards the recorded parent branch after
  verification. Individual commits stay separate. The child stays open.

Work from the leaves up. `compare` lists `blockingChildren`, including pending
creations. A closed, suspended, snoozed or rolled-up child still blocks its
parent's update or roll-up. You can keep editing and comparing the parent.

To finish a child, first integrate its commits into its immediate parent.
To keep the checkout, choose **Archive child worktree** in its sidebar menu or the palette,
or run `herdr-app-child-worktree archive` in the clean child checkout.
This records both tips on Core and leaves the branch, checkout and tabs in
place. Each roll-up and archive affects one level only. For example, roll
`round` into `tax-rate`, archive `round`, then roll `tax-rate` into `cart`.

Opening the project again keeps its archive status. Choose **Reopen child
worktree** or run `herdr-app-child-worktree reopen` in the archived checkout
to make it active again. Reopen its parent first if needed. If a rebase
changed the recorded history, leave the old checkout archived and start
a fresh child.

To delete the checkout and its local branch, use
**[Remove worktree and branch](#remove-a-worktree-and-branch)**. You can do
this directly after a roll-up. Archiving first is optional.

Commit the intended changes first and keep the child clean. Only use this
workflow on private branches. The helper checks locally known upstream and
remote refs. It cannot detect a push that left no local record. Rebase can
change commit IDs. `recoveryRef` preserves the old tip before each rewrite.
Git records each replayed tip in `herdr-picks-<id>` in the child's Git
directory so recovery can detect skipped commits. The helper uses
`git merge-tree` to check for collisions with ignored files. When Git infers
a directory move, it stops for you to review where new files belong.

Without checks, a prepared operation returns `needs-verification`. Review
`compare`, then use `operation.id` from that output to continue. For example,
in a project with an npm test suite:

```sh
herdr-app-child-worktree continue '{"operation":"<id>","checks":[["npm","test"]]}'
```

Each check is an argument array. The helper runs it directly in the child
worktree and sends output to stderr. Core stores program names and results.
Keep secrets out of command lines. You can also pass `checks`
to `update` or `roll-up` to run them immediately. On `verification-failed`,
fix the problem and supply checks again. If the child commit changed, abort
the previous operation and start a new one.

Read the JSON `state` before treating an operation as complete. `updated`,
`rolled-up` and `already-in-parent` indicate success. `in-progress` reports
an existing operation. Use `compare` after a disconnect to find its ID.

```sh
herdr-app-child-worktree continue '{"operation":"<id>"}'
herdr-app-child-worktree abort '{"operation":"<id>"}'
```

On `stopped`, resolve the conflict in the child, stage the intended changes
and continue. An empty pick requires review. Abort cancels the helper's active
rebase, discarding conflict resolutions. Once rebase finishes, abort clears
the pending operation and leaves the new commits in place.

Roll-ups retry automatically when the parent has active programs, setup or
teardown tasks, working agents or unsaved buffers confirmed by Neovim. Once
that work finishes or you save the buffers, the helper can proceed. It also
proceeds if an editor is unreachable, the check fails or it times out after
five seconds.

For `waiting-for-parent`, inspect `reason`. If an older operation paused
for local edits, resume with `continue` as usual. The helper checks the
current paths before deciding whether a temporary stash is necessary.

For `restoring-parent`, continue with just the operation ID. For
`parent-conflicts`, check `head` to see whether the fast-forward landed.
The helper also pauses here if it cannot verify that Git restored all edits.
Inspect the parent at `restoreTip` and `git stash show -p -u <parentStash.oid>`
before resolving. Check the original index at `<oid>^2` and untracked files at
`<oid>^3`. If the parent moved, continue with just the operation ID to refresh
`restoreTip` and review again. Only after recovering all changes, confirm with:

```sh
herdr-app-child-worktree continue '{"operation":"<id>","restored":"<parentStash.oid>","restoreTip":"<restoreTip>"}'
```

The helper removes its backup only when it is the sole stash and Git confirms
the exact stash ID. If other stashes exist, the helper leaves the stack intact
and returns `retainedStash`. If the fast-forward failed, the helper restores
the local work and waits for another attempt.

The final checks, fast-forward and stash operations lock the parent. Other
Git clients and editors do not observe this lock. The helper releases all
locks before each ten-second wait. Parent advances, busy terminals, temporary
locks and Core connection or document conflicts share a limit of 50 retries.
At `retry-limit`, inspect the last reason. Use `continue` to try again.
You can abort during a wait unless the parent still needs a stash restored.

Core saves the retry count with the operation. Before registration or while
disconnected, the running helper counts retries locally. If the helper stops,
use `compare` and resume the saved operation. For a roll-up, `compare` accepts
`'{"rollUp":true}'` to wait for Core to reconnect.

If a sibling advances the parent, the helper rebases again and repeats checks
supplied in this invocation. Without checks it waits for verification of the
new tip. Waiting on the same verified commit does not rerun tests.

OpenCode requires `supportsReviewedTip: true` from `compare` before changing
anything. During conflict recovery, `rebaseOnly: true` restricts `continue`
to a pending rebase. Review every staged change first because Git includes
the whole index in the replayed commit.

OpenCode includes `reviewedTip` in `continue` alongside the checks. This is
the full `operation.childTip` it reviewed. If a sibling advances the parent
and the helper rebases again, it returns `needs-verification` with a new
operation ID and tip. OpenCode reviews the new combination and runs checks
again without asking you to resume. Direct CLI callers can opt in to the same
behaviour by passing `reviewedTip`.

### Project tab definitions

Put `herdr-project.json` beside `.bare` so sibling worktrees share it:

```text
project/
  .bare/
  herdr-project.json
  main/
  feature/
```

```json
{
  "name": "PMS",
  "tabs": ["nvim", "dev", "oc-1", "oc-2", "shell"]
}
```

The project picker reads the file on the selected machine when opening a project,
including after Ctrl+Enter creates a dated worktree. `tabs` lists named roles to open.
Its list order does not affect display order.
A new space selects the first configured tab. Once creation finishes with a
configured tab present, it removes the temporary initial shell if that tab is
still unnamed and unsplit.

Opening an existing project creates missing configured tabs and reuses those
already running. It preserves existing tabs and the selected tab. Opening the
project again reloads its definition. Tabs always use the fixed role order above.

Ctrl+Shift+P → **Reload project config** applies the definition again to the
current project, using that space's machine and configured folder. It creates
missing configured tabs, restores the fixed order, and refreshes the sidebar name
for every open worktree sharing the project on that machine. Existing extra
tabs and the selected tab are preserved. Reopening a project through the picker
also refreshes its name.

The updated `dev` command takes effect when a missing dev tab is created.
A running dev tab continues until closed; reload or Alt+; then starts it with
the new command. Invalid configuration reports its file path and preserves
the existing space's last applied layout and name.

Supported roles are `nvim`, `shell`, `shell-2`, `shell-3`, `dev`, `sql`, `rest`,
`git`, `docker`, and positive numbered `oc-N` slots. `opencode` aliases `oc-1`.
Each role uses its existing launcher and the space's configured folder.

When the project has no shared definition, the picker reads
`~/.config/herdr-app/herdr-project.json` on that machine, or the same file under
`HERDR_APP_HOME`.
Use `"*"` for the default and an exact Git `origin` for any project you want
to configure centrally. For example:

```json
{
  "*": { "tabs": ["nvim"] },
  "github.com/pbogut/chezmoi": {
    "name": "Dotfiles",
    "tabs": ["nvim", "git"]
  }
}
```

Herdr reads `origin` on the project's machine without contacting the Git host.
`git@github.com:pbogut/chezmoi.git` and `https://github.com/pbogut/chezmoi.git`
both match the key above, including in linked worktrees. A missing or
unmatched origin uses `"*"`, as do non-Git folders.

The first match wins: the file beside `.bare`, the origin entry, then `"*"`.
Each is a whole definition. An empty origin entry `{}` keeps the initial shell
even if `"*"` lists tabs. With no matching entry and no `"*"`, the shell stays.
Chezmoi ships just the `"*"` entry shown above. An existing flat global
definition such as `{"tabs":["nvim"]}` still works as the default.

Invalid JSON, unknown roles, duplicate roles, and invalid dev or setup fields produce an error with
the file path. A new project opens with a shell rather than a partial layout.
Herdr TUI uses its existing `herdr-project.sh` definition.

### Dev commands

Set `dev` to an executable and its arguments:

```json
{
  "tabs": ["nvim", "dev", "shell"],
  "dev": ["npm", "run", "dev"]
}
```

The command runs from the space's configured project or worktree folder.
Relative executable and argument paths resolve from that folder. Each array
entry is one argument; spaces, quotes, `$`, and `*` are passed literally.
For shell syntax or shell functions, invoke the shell explicitly:

```json
{
  "dev": ["zsh", "-ic", "npm install && npm run dev"]
}
```

Alt+; reads the current definition on the space's machine when creating a missing
`dev` tab, even if `tabs` does not include `dev`. A running tab is only focused.
Close it and use Alt+; again to launch an edited command. Invalid definitions
show their file path and leave the tab unopened so the configuration can be
corrected and retried.

The fallback file can also supply `dev`. A project file overrides the fallback
as a whole, so omitting `dev` in a project file selects the default `make dev`
behavior. Remote tabs use their own machine's paths and configuration.

### Project tasks

Press Alt+H in the `pbogut` layout or choose **Run project task** in the
command palette. Type the hint to the left of a task to select it immediately,
or click its row. Set `hint` to pin a shortcut using lowercase letters `a` to `z`.
Hints can share a prefix, like `sa` and `sm`, but one cannot equal or start with
another complete hint. The picker reserves your hints first, then assigns the
rest in project order, preferring `fjdkslaurieowhgmvcn`. With no custom hints,
up to 19 tasks take one key each.
Typing the first letter of a longer hint dims other rows without moving them.
Backspace undoes a letter; Escape dismisses the picker.

Press `/` to search by any part of a task name, ignoring case. The first
match starts selected. Use Up/Down or Ctrl+J/K to move, then Enter to choose
a task. Escape returns to the full hint grid.

Tasks fill columns instead of scrolling. If the window is too small to show
them all, enlarge it or zoom out and reopen the picker.
Define tasks in the shared `herdr-project.json` beside `.bare`:

```json
{
  "tasks": [
    { "name": "test", "command": ["make", "test"], "progress": true },
    { "name": "ssh ap", "hint": "sa", "command": ["ssh", "ap"] },
    { "name": "ssh mp", "hint": "sm", "command": ["ssh", "mp"] },
    { "name": "refresh cache", "command": ["make", "refresh-cache"], "close": true }
  ]
}
```

Each task runs in an interactive terminal in the current worktree on its own
machine. `command` uses literal arguments, like `dev`. Use a script or invoke a
shell explicitly for pipelines or shell functions. Names must be unique and
cannot be named tab roles, `setup`, or `teardown`. Tasks use the same whole-file
fallback as `dev`. Opening the picker reads the current definition; selecting a
task checks it again before running. No task runs just because a project opens.

Choosing a running task focuses it. Sibling worktrees can run the same task
independently. `progress` and `close` both default to `false`. Only `progress: true`
shows a spinner while the task runs. Finished tasks keep their output with `✓`
or `✗` unless you set `close: true`, which closes the tab on either exit status.
Select a retained task to confirm a fresh run, or press Esc
to keep its output. Pressing Enter inside the finished terminal closes it.

`mods/pbogut-tab-bar` adapts Herdr App 0.1.21's `sheet-tabs` styling and
overflow to the bottom bar. The active tab curves into the terminal above
it and matches its background. Task status appears in both the bar and the
hidden tab menu. Check `sheet-tabs` and `tabs` when upgrading Herdr.

### Setup hooks

Add a setup script to the project definition:

```json
{
  "tabs": ["nvim", "dev"],
  "setup": {
    "script": "herdr-setup.sh"
  }
}
```

Opening the project or choosing **Reload project config** runs setup before
creating missing configured tabs. A visible `setup` tab shows live output and
accepts input. Other spaces remain usable while it runs. Reopening a project
with setup already running focuses that terminal.

Bash runs the script from the worktree root. Relative script paths resolve
beside the JSON file. The script receives `HERDR_PROJECT_DIR`, the directory
containing that file, and `HERDR_WORKTREE_DIR`, the worktree root. A fallback
definition can also supply setup; its script resolves beside the fallback file.
Remote projects run setup on their own machine.

After a successful run, the setup tab closes and configured tabs open.
Existing tabs keep their programs. If setup fails, its output stays visible
until the tab is closed or Enter is pressed. Fix the script, then reopen the
project or reload its config to retry. Retrying replaces the managed failed
setup tab. Renamed or split tabs are preserved.

Completion is saved only after exit status zero, once per worktree and SHA-256
hash of the script's contents. Editing the script triggers setup on the next
open or reload, unless that content already succeeded for the worktree.
Only the configured script is hashed, including for remote projects.
Recreating a worktree at the same path also runs setup again. Records live under
`HERDR_APP_HOME/state/project-setup` on the worktree's machine and survive App
restarts. Concurrent launches share a worktree lock so they cannot run the same
successful hash twice.

The old `version` field is ignored. Version-based completion records require one
fresh run per worktree to save the script's hash.

### Suspend hooks

If a project starts services outside its terminals, add a `suspend` script to
`herdr-project.json`:

```json
{
  "suspend": { "script": "herdr-suspend.sh" }
}
```

For example, `herdr-suspend.sh` can run `docker compose stop` for the
worktree's Compose project. Keep the worktree and its data in place.
The `dev` tab can start the services again when it reopens.

**Suspend** and **Suspend and snooze** save the tab list, close the tabs and
wait for their terminals to stop before running the script. If the tabs or
terminals take more than 15 seconds to close, Herdr skips the script and
reports a timeout. If you choose **Wake up** while the script is running,
Herdr waits for it to finish before reopening tabs.

**Just snooze** and changes to a suspended space's snooze deadline skip the script.
Ordinary spaces skip project hooks altogether.

Herdr runs the script with Bash on the project's machine, from the worktree
root. As with setup, relative script paths resolve beside the selected JSON
file. The script receives `HERDR_PROJECT_DIR` and `HERDR_WORKTREE_DIR`.
Use a noninteractive script. If it fails, Herdr reports the error and keeps
the space suspended with its saved tabs and any snooze deadline. Choose
**Wake up** to reopen the tabs. Herdr never runs teardown on snooze.

### Teardown hooks

Add a teardown script to the project definition:

```json
{
  "tabs": ["nvim", "dev"],
  "teardown": {
    "script": "herdr-teardown.sh"
  }
}
```

Press Ctrl+G, then x, or open the command palette with Ctrl+Shift+P and choose
**Close project**.
In an ordinary space, this uses Herdr's normal close confirmation and never
reads project configuration. In a project, the action reads the current
definition and asks **Close project?**. If teardown is configured, the dialog
says it will run before the project closes. Cancel or Esc leaves the project
and its tabs open. Confirm runs teardown in a visible,
interactive `teardown` tab. It closes the other tabs in that space before
starting the script. Repeating the action while teardown runs focuses that tab.
Named-tab shortcuts can still create and focus tabs during teardown.

Bash runs the script from the worktree root. Relative script paths resolve
beside the JSON file. `HERDR_PROJECT_DIR` is that file's directory;
`HERDR_WORKTREE_DIR` is the worktree root. Fallback hooks resolve beside the
fallback JSON, and remote projects run teardown on their own machine.

Exit status zero closes the requested space and ends its terminals. A failed
or cancelled teardown leaves the space open; the earlier tabs have already
closed. Failure output stays visible until Enter is pressed or the tab is
closed. Fix the script and choose
**Close project** again to retry. Retrying closes the other tabs, including
the failed teardown tab, before running the script. Finish or close any running
setup tab before requesting project closure.

Teardown runs on every explicit **Close project** request, without a completion
cache. A project without a teardown hook closes after confirmation. Closing an
individual tab, using Herdr's built-in **Close space**, or quitting the window
does not run teardown. Closing a space does not remove its worktree unless
the teardown script does so.

### Remove a worktree and branch

In the Spaces context menu, **git** opens Herdr's built-in **New worktree**
and **Open worktree** actions. It also offers **Remove worktree** in ordinary
linked spaces. These actions follow the terminal's directory. Click **Back**
or press Left to return to the project and child worktree actions. Escape
closes the menu.

Right-click a linked project worktree in Spaces or open the command palette
and choose **Remove worktree and branch**. Check the folder, local branch
and merge target before confirming. Herdr uses the project's configured
folder on its own machine, even if a terminal has changed directories.

- For normal removal, a registered child's immediate parent must contain the child commit.
  The parent can be entirely local.
- For other worktrees, Herdr checks the current default branch on `origin`.
  A live lookup protects the default branch. Herdr ignores cached `origin/HEAD`
  and always refuses to remove the primary checkout.

If you recreate a worktree at the same path on the same branch and open it
in a new space, Herdr checks it against `origin` once it verifies the old
checkout and space are gone. The confirmation says it will also clear the
old child registration. Cancelling leaves the registration intact.

Normal removal requires a clean, unlocked worktree and a branch tip in the
target's history. A squash merge alone won't pass that check.

If a check finds local changes, hidden index entries, a Git worktree lock or
unmerged commits, Herdr shows the reasons and offers **Force remove**. You also
get this option if the recorded parent changed or disappeared, or Herdr can't
verify `origin`'s default branch. Each `ls-remote` or `fetch` has a 12-second
timeout. Check the folder and branch carefully, especially offline.
Click **Force remove** or press `f` to discard local changes, untracked and
ignored files and delete the local branch. Escape cancels. Enter only confirms
normal removal.

Finish pending operations and remove children first, including closed and
archived children. Move nested Git repositories out of the worktree. Even with
force, Herdr refuses to remove a branch in use elsewhere or a different checkout.
It rechecks the branch tip and Git status, including paths beyond the displayed
list. Force discards further edits that leave a file's status unchanged.

Confirming closes the project's tabs and runs its interactive `teardown`
hook if configured. Keep Git cleanup out of that hook, since **Close project**
also runs it. If teardown fails or a check fails afterward, inspect the
teardown tab. Earlier tabs have already closed.

On success Herdr removes the checkout, deletes its local branch, clears the
registration on the owning Core and closes the space. Remote branches stay
intact. Git also removes ignored files in the checkout, so copy any you want
to keep first. Each owning machine needs the updated
`herdr-app-child-worktree` script, `pbogut-tabs` mod, `find` and GNU `timeout`.
The viewing machine needs both updated mods, `pbogut-tabs` and `pbogut-spaces`.

If Git removed the checkout but the last step failed, check the local
branch and the error in the teardown tab. Once the checkout, local branch
and its Git configuration are gone, run this in another checkout on the same Core.
Use the space ID from the error. This only finishes registration cleanup.

```sh
herdr-app-child-worktree finish-remove '{"space":"<space-id>"}'
```

## Space labels

The `pbogut` layout uses `mods/pbogut-spaces`, a copy of Herdr App 0.1.16's
Spaces sidebar. Ordinary spaces use Herdr's native name, which follows the
current directory unless explicitly renamed. Marked projects use the project
name from their configured folder for labels and letter tiles.
Git's common directory identifies the repository across worktrees:
`gitlab.com/assuredpharmacy/pms/.bare` gives `pms` and `P`, as does `pms/.git`.
Set `"name": "PMS"` in the selected project definition to override the label
and its initial for marked project worktrees. If that name is absent, blank, or
not a string, the usual naming rules apply. Regular repositories can still
supply a name beside `.git`, and non-Git folders in their configured folder.
Otherwise the sidebar shows the repository or folder name.
Invalid JSON uses that fallback on initial load; a failed reload keeps the last name.
Folders outside Git use the folder name; a space without a folder uses its name.

The right side shows the terminal's current branch, with a leading `YYYY-MM-DD-`
removed, and ahead/behind counts. `main` and `master` are shown too. Hover over
the branch to see its full name, or over the project to see its configured folder.

The sidebar also updates the space name in Herdr Core so the mobile Inbox
shows `PMS · fix-stock` for `2026-11-17-fix-stock`. Without a branch it uses
just the project name. This applies to existing and new marked projects,
including remote ones. For older projects, the mod only adopts an existing
name if it matches the full label generated by the project picker. It tracks
pending and confirmed names in the Core document. A manual rename
pauses updates until you clear the name. Project searches still match the
original path and its aliases. Git branches, folders and space IDs stay the same.

Lookups are cached by machine and configured folder. Names are read when a
marked project first appears, when reopening it through the project picker, or with
**Reload project config**. Project configuration has no timer-based checks or
file watchers. After upgrading Herdr,
merge changes from the shipped Spaces mod into this copy, keeping the
configured-folder lookup, optional name, and shortened branch display.

## Space folders

The Spaces sidebar groups all spaces into `work`, `personal`, and `other` within
each machine. It uses the folding-folder design from
[Bruno-Tome/herdr-folders](https://github.com/Bruno-Tome/herdr-folders) alongside
the custom project labels above.

`folders.json` defines the folder order, fallback name, and matching rules.
Its source is encrypted at `dot_config/herdr-app/encrypted_folders.json.age`.
Keep the source encrypted when updating rules, then apply that target:

```sh
chezmoi apply ~/.config/herdr-app/folders.json
```

A relative rule such as `gitlab.com/example-work` matches that sequence of
whole directory components anywhere in a path. It works with different project
roots on remote machines. An absolute rule matches only that directory and its
descendants. These are directory paths, not Git remote URLs or glob patterns.
The longest matching rule wins; equally specific rules use the first match.

Matching uses the shared repository root resolved from the space's configured
folder. All worktrees of a `.bare` or regular Git repository follow that root,
even when a worktree lives elsewhere. Non-Git spaces use their configured folder.
Changing a terminal's directory does not change its group.
Initial folder matching applies to ordinary spaces and marked projects alike.

Open two worktrees of the same repository as projects in one folder on one
machine and the sidebar shows a collapsible project header. Each branch appears
once underneath it. For example:

```text
work
  PMS
    checkout
      tax-fix
      receipts
    stock
    master
  API · main
```

The group takes the position of its first worktree. Branches keep their manual
order. `master` is optional. Registered children stay with their parent and
fold independently. With just one top-level worktree, the project keeps its
single row and any children underneath.

Click the project header to fold it on this device. Drag it to reorder the
whole group within its folder, or drag branches within the group. The machine
that owns the spaces saves their order, including moves made from a connected
laptop. With the same folder rules and layout, both clients show the same tree.
The picker and keyboard shortcuts follow the spaces in that order, including
folded branches. Headers have no space number or shortcut.

Config changes load within five seconds. Invalid edits retain the previous
configuration and show an error indicator beside Spaces. Tests use synthetic
rules in `assets/tests/herdr_app/fixtures/folders.json`; they do not decrypt the
managed configuration.

Click a folder header to fold it. The folder button beside + shows or hides empty
folders; they start hidden. Folding and the empty-folder preference survive App
restarts. Ctrl+Shift+PageUp/PageDown follows sidebar order, including folded
spaces. Switching to a folded space expands its ancestors and scrolls
its row into view. Only the local machine automatically sorts its native spaces.
Viewing a remote machine never writes the viewer's folder order back to it.

A disconnected machine shows only its status row. Its spaces and agents stay
out of the sidebars, pickers, and next/previous shortcuts until Herdr loads a
fresh layout. The project picker closes if its selected machine disconnects.

Drag a space onto a folder header to assign it to that folder.
An ordinary space moves independently, even when a project uses the same directory.
A marked project moves together with its marked worktrees on that machine;
ordinary spaces in that repository stay in their own groups.
The header highlights when it can accept the drop. Use the empty-folder toggle
to reveal a destination with no spaces. Drops stay within the source machine;
dragging between space rows reorders only within their existing folder.

Snoozing moves a space to the `snoozed` folder. Suspending saves its tabs
and closes their terminals. You can do either or both.

Ctrl+Shift+P opens the command palette. **Snooze space**, **Unsnooze space**,
**Suspend space** and **Wake up space** act on the current space. To suspend
or wake another project without switching spaces, right-click it in the
sidebar and choose **Suspend** or **Wake up**.

**Suspend** keeps the worktree in its current folder and preserves any snooze
deadline. Visiting a suspended space shows its saved tabs. Press `w` on the
**Suspended** tab or click **Wake up** to reopen them.

Herdr automatically suspends projects after 24 hours of inactivity. It checks
once when the layout and terminals load at startup, then hourly. The project
stays in its folder and keeps any snooze deadline. Ordinary spaces stay open.
Right-click a project and check **Keep awake** to exclude that worktree. The
preference follows the directory on its machine across restarts and reopening.
You can still suspend it manually.

The tab controller records the last use of each open project on its Core. Switching
tabs or panes within a focused project counts, as does an agent starting work.
When you leave a project after at least 30 seconds of continuous window focus,
the controller records the end of that visit. Brief visits, background output
and a running dev server leave the timestamp alone. Newly tracked projects and
projects you wake start with the current time. Tracking uses Herdr's existing
updates and adds no polling or timers.

Herdr skips the project selected in this window, unavailable machines and projects running a
task, setup or teardown. A working or blocked agent or an unread result also
keeps the project awake. Herdr checks each detected Neovim terminal through
its `herdr-app-vim` socket on the project's machine. A modified buffer, even
a hidden one, or an unreachable editor keeps the whole project open until at
least the next check. Herdr never saves buffers or restores a Neovim session.

Automatic suspension closes programs and runs the same [suspend hook](#suspend-hooks)
as manual suspension. Use **Keep awake** for shell jobs, dev servers or other
editors you need to leave running.

Press Ctrl+G, then Shift+S, to snooze the current space. Right-clicking a space
and choosing **Snooze**, or dragging it onto `snoozed`, opens the same picker.
Press `f` to snooze indefinitely, `j` for one hour, `d` for tomorrow at 09:00,
or `k` to pick a date and time. In the calendar, click a day, adjust the local hour
and minute with `−` and `+`, then click **Snooze**. With the keyboard, use the
arrows to choose the day and Page Up/Down to change months. Tab or Shift+Tab
cycles through date, hour, and minute. Up/Down adjusts the time, Enter saves,
and Esc cancels. Only that worktree moves. It keeps its usual folder assignment.

Check the tab list before confirming:

- `c` selects **Suspend and snooze**. Herdr saves the list of open tabs
  and the selected tab, closes their terminals, then runs the optional
  [suspend hook](#suspend-hooks). A single **Suspended** tab shows the saved
  tabs and snooze deadline. The highlighted row gets focus on wake.
- `k` selects **Just snooze**. The tabs keep running in the `snoozed` folder.
- Esc cancels without changing the space or its schedule.

Save your work first. Closing tabs ends their programs. Unsaved edits, jobs,
split layouts and scrollback are lost. Numbered OpenCode slots resume their
saved conversations. Program tabs such as `nvim`, `git` and `dev` restart
fresh. Shell and custom tabs reopen as shells in their saved directories.
Herdr never replays task commands. Restoring uses the saved tabs and skips
project setup, even if the configured list of startup tabs has changed.

The shared folder filter hides `snoozed` by default. Show it with Ctrl+G, then
`f`, to browse snoozed worktrees. A clock marks snoozed spaces and a crescent
moon marks suspended spaces in the sidebar, compact rail and Spaces picker.
Hover over a snoozed row to see when it returns. If a project is both
snoozed and suspended, its context menu offers two actions:

- **Wake up** restores tabs immediately and keeps the project in `snoozed`
  with its original deadline, including an indefinite snooze.
- **Unsnooze now** returns the project to its usual folder. Suspended tabs
  stay suspended and running tabs stay open.

Dragging a space out of `snoozed` also ends the snooze without waking it.
If `snoozed` is empty, use the empty-folder toggle to show its drop target.

When a timer expires, the space returns to its usual folder without taking focus.
A bell beside its name stays until you focus the space. Clearing the bell
leaves suspended tabs closed.
Restarting Herdr keeps the saved tabs, schedule and unread bells. A snooze
that expired while Herdr was closed returns on launch.

Manual assignments override path rules, including an explicit move to `other`.
The Core document keeps them under `assignments`.
Project assignments use machine and Git common directory, such as
`/repos/project/.bare` or `.git`. Non-Git projects use their configured directory.
Existing and future marked project worktrees inherit that assignment.
Ordinary assignments use machine, the `space` tag, and space ID.
They survive App restarts, but a newly created ordinary space uses the folder
rules again, even at the same path.

Right-click an assigned space and choose **Use matching rules** to clear its
assignment. For an ordinary space, this resets only that space. For a project,
it resets the repository's marked projects on that machine.
The menu keeps Herdr's rename,
worktree, and close actions. Its space-only implementation is in
`mods/pbogut-spaces/menu.js`, based on Herdr 0.1.16's menu.

## Agents folders and priority

The `pbogut` layout uses `mods/pbogut-agents`, based on Herdr App 0.1.16's
Agents sidebar. Open the sort menu beside Agents and choose **Folder + priority**.
The existing sort selection stays selected until you choose the new view.
Priority remains the default when no sort is saved.

Each folder contains its nonempty **Needs you**, **Done**, **Working**, and
**Idle** sections, in that order. Click a folder or section header to fold it.
Pinned agents appear above the folders. Agents on different machines share their
folder's section; remote rows show the machine name.
Sub-agent urgency can move its parent into Needs you, as in the native priority
view. Previous/next agent navigation follows the displayed order, including
agents in folded groups.

The sidebar reads resolved assignments from `pbogut.spaces.rows` and folder order
and fallback from `pbogut.spaces.folders`. Manual moves and folder configuration
changes follow Spaces. A new space uses the fallback folder until Spaces resolves it.
After a Herdr upgrade, merge changes from the shipped Agents mod into this copy.

Press Ctrl+G, then `f`, or click the filter in the **Spaces** or **Agents** header.
Type a folder’s displayed hint to toggle it. The list stays open for more changes.
Press Esc to close it.
Both panels and their pickers remember the same selection. Unchecking a folder
hides its spaces and idle agents, including pinned agents, in every sort mode.
Working and blocked agents stay visible. Done agents stay visible until viewed,
then disappear when they become idle. Active subagents can appear on their own
when their parent is hidden.

In every sort view, agent rows show the space's resolved project name and
branch on the first line. A second line shows the session title in italics when available.
Click the italic *T* beside the sort button to hide or show titles. Herdr remembers your choice.
Hover over a shortened title to read it in full. Ordinary spaces keep their native name.
The branch uses the same date-prefix shortening as Spaces; hover over it
to see the full name. Non-Git spaces omit the branch.
Project config reloads update the labels through the shared Spaces snapshot.
Grouped-by-space headers also use the resolved name. In the narrow rail, hover
over an agent's number for its project and full branch.

## Agents picker

In the `pbogut` layout, Alt+I draws hints over the agent icons and Alt+O does
the same for spaces. Type a hint to jump directly, or use `j` and `k` to move
the highlight down and up in sidebar order. `Enter` switches to that row.
Navigation wraps at the ends. Esc cancels; Backspace erases
one letter. A floating bottom bar captures the keys without moving the rows.
Hints keep their targets until you finish. Folded rows stay folded. Hold Alt
and tap the same letter again to search all rows, including folded ones.
Tap the shortcut again in search to close it. Switching between Alt+O and Alt+I
replaces the previous panel; losing keyboard focus dismisses the hint bar.
When the sidebar is hidden, the shortcut opens search directly.

The searchable agents picker (`mods/pbogut-agents/picker.js`) follows the Agents sidebar's
current sort, including pinned agents and agents in folded groups. Sub-agents
follow their parent; pinned sub-agents appear only once.
The first line shows the project name and shortened branch. The second shows
the computer, folder category, and full configured path, as in the Spaces picker.

Icons, status indicators, and the working spinner use the sidebar's shared
`appearance.js` renderer. Status changes update the open picker.
The current agent starts selected. Search matches project, branch, computer,
category, path, agent program, and terminal address without reordering results.
Arrow keys and Ctrl+J/K wrap at either end. Enter or a click focuses the selected
agent; Escape closes the picker. Selection follows the same agent when the
sidebar order changes.

The sidebar publishes its resolved rows under `pbogut.agents.rows`, before
folding. Closed agents are omitted. New agents remain reachable at the end
until the sidebar resolves their order.

## Spaces picker

The searchable spaces picker (`mods/pbogut-spaces/picker.js`) lists one row per open space in
the Spaces sidebar's machine, folder, and worktree order, including folded groups.
The current space is selected on opening. Search matches space and project names,
folders, machines, and branches without reordering results. Arrow keys and
Ctrl+J/K wrap at either end; Enter or a click switches spaces, and Escape closes.
Selecting a space restores its active tab.

The sidebar publishes its resolved rows under `pbogut.spaces.rows` in shared state.
The picker uses those labels, icons, and branch details without repeating Git
lookups. The sidebar decides the icon and color: an initial tile for a space,
or a branch icon for a nested worktree.
Closed spaces are omitted; newly created spaces appear at the end until the
sidebar resolves their order. The list scrolls to the keyboard selection.

## Customized built-in pickers

`mods/pbogut-picker` copies Herdr App 0.1.16's `mods/picker`.
`mods/pbogut-palette` copies its `frame/palette` as a regular native mod.
Ctrl+Shift+K opens the customized Go to picker; Ctrl+Shift+P opens the
customized palette. The palette's "Go to space or tab" entry opens
`pbogut-picker` too.

Both copies add Ctrl+J/K to the existing arrow-key handling. The space/tab
picker wraps at the ends; the palette stops at the ends, matching their
original behavior. The palette has its own recent-command history.

The palette includes upstream discovery of each mod's `mod.json` `palette`
list when opened. `mods/pbogut-keys/mod.json` declares **Snooze space**.
`mods/pbogut-tabs/mod.json` declares **Reload project config**, **Run project
task**, **Suspend space**, **Wake up space**, **Unsnooze space**, **Close
project** and **Remove worktree and branch**. These entries also appear in
Herdr's built-in palette.
Unreadable manifests and invalid entries are skipped; duplicate commands with
the same arguments appear only once.

Chezmoi manages these copies because Herdr rewrites shipped mods and frame
screens on startup. After a Herdr upgrade, compare the copies with the new
shipped versions and merge relevant changes. Keep the navigation aliases,
the palette's `pbogut-picker` target, and its local command icon path.
Shared icons still come from Herdr's `mods/workspace-chrome`.

## Checks

Run from the chezmoi source directory:

```sh
herdr-app check dot_config/herdr-app/mods/pbogut-keys
herdr-app check dot_config/herdr-app/mods/pbogut-copy
herdr-app check dot_config/herdr-app/mods/pbogut-task-picker
node --test assets/tests/herdr_app/task_hints.test.mjs
shellcheck dot_config/herdr-app/mods/pbogut-tabs/task.sh
herdr-app check dot_config/herdr-app/mods/pbogut-projects
herdr-app check dot_config/herdr-app/mods/pbogut-picker
herdr-app check dot_config/herdr-app/mods/pbogut-palette
node --experimental-vm-modules --test assets/tests/herdr_app/palette.test.mjs
herdr-app check dot_config/herdr-app/mods/pbogut-agent-status
herdr-app check dot_config/herdr-app/mods/pbogut-agents
node --experimental-vm-modules --test assets/tests/herdr_app/agents.test.mjs
node --experimental-vm-modules --test assets/tests/herdr_app/agent_picker.test.mjs
python3 -B assets/tests/herdr_app/agents.py
node --experimental-vm-modules --test assets/tests/herdr_agents/push.test.mjs
python3 -B assets/tests/herdr_agents/agents_test.py
python3 -B assets/tests/herdr_agents/push.py
# Herdr checks imports inside the mod directory. Copy the shared source as chezmoi does.
checkdir=$(mktemp -d /tmp/opencode/herdr-check-XXXXXX)
cp -RL dot_config/herdr-app/mods/pbogut-{spaces,tabs,tab-bar} "$checkdir/"
herdr-app check "$checkdir/pbogut-spaces"
herdr-app check "$checkdir/pbogut-tabs"
herdr-app check "$checkdir/pbogut-tab-bar"
node --experimental-vm-modules --test assets/tests/herdr_app/shortcuts.test.mjs
node --test assets/tests/herdr_app/words.test.mjs
node --test assets/tests/herdr_app/link_hints.test.mjs
node --test assets/tests/herdr_app/link_rows.test.mjs
node --experimental-vm-modules --test assets/tests/herdr_app/link_handler.test.mjs
node --test assets/tests/herdr_app/file_wraps.test.mjs
node --test assets/tests/herdr_app/opencode_wraps.test.mjs
node --test assets/tests/herdr_app/lazygit_wraps.test.mjs
node --experimental-vm-modules --test assets/tests/herdr_app/named_tabs.test.mjs
python3 -B assets/tests/herdr_app/pocket.py
node --experimental-vm-modules --test assets/tests/herdr_app/{project_state,documents}.test.mjs
python3 -B assets/tests/herdr_app/documents_remote.py
node --experimental-vm-modules --test assets/tests/herdr_app/space_initials.test.mjs
node --experimental-vm-modules --test assets/tests/herdr_app/space_folders.test.mjs
node --experimental-vm-modules --test assets/tests/herdr_app/space_picker.test.mjs
python3 -B assets/tests/herdr_app/space_folders.py
python3 -B assets/tests/herdr_app/project_tree.py
node --test assets/tests/herdr_app/projects.test.mjs
node --experimental-vm-modules --test assets/tests/herdr_app/project_machines.test.mjs
node --test assets/tests/herdr_app/project_tabs.test.mjs
python3 -B assets/tests/herdr_app/setup_test.py
shellcheck dot_config/herdr-app/mods/pbogut-tabs/setup.sh
shellcheck dot_config/herdr-app/mods/pbogut-tabs/suspend.sh
python3 -B assets/tests/herdr_app/teardown_test.py
shellcheck dot_config/herdr-app/mods/pbogut-tabs/teardown.sh
node --test assets/tests/herdr_app/worktrees.test.mjs
node --test assets/tests/herdr_app/child_worktrees.test.mjs
python3 -B assets/tests/herdr_app/child_worktrees.py
python3 -B assets/tests/herdr_app/child_worktree_opencode.py
python3 -B assets/tests/herdr_app/child_worktree_handoff.py
node --test assets/tests/herdr_app/opencode_session.test.mjs
node --test assets/tests/herdr_app/opencode_rpc.test.mjs
node --test assets/tests/herdr_app/tab_recovery.test.mjs
python3 assets/tests/herdr_app/keyboard.py
python3 assets/tests/herdr_app/prefix_input.py
python3 assets/tests/herdr_app/named_tabs.py
python3 assets/tests/herdr_app/opencode_sessions.py
python3 assets/tests/herdr_app/editor.py
python3 assets/tests/herdr_app/projects.py
python3 assets/tests/herdr_app/projects_remote.py
python3 assets/tests/herdr_app/projects.py --profile
```

The keyboard test requires Xvfb, xdotool, xclip, and Python's Pillow package with
XCB support for capturing cursor movement between frames.
It starts its own window,
home directory, and core session under `/tmp/opencode`, sends keys only there,
and stops those test processes on exit. Screenshots and logs remain in its
printed sandbox directory.
It checks both overflow menus, tab cycling shortcuts, Ctrl+Alt+D and Ctrl+G
focus with 17 tabs in a narrow window. It checks that shortcuts cross the
divider, horizontal scrolling keeps shortcut tabs visible, and renaming a tab
updates the pinned group. Recording launchers check that Alt+U opens an
absolute PNG path with `xdg-open` and a relative text file in Neovim.
The test also checks Ctrl+click from an unfocused split, blank and
soft-wrapped line selections, and 300 rows of history.
The space-folder test also checks Alt+O's sidebar order and labels, folded spaces,
search, current-space selection, Ctrl+J/K, arrow wrapping, scrolled-row clicks,
empty results, and Escape in its isolated window.
The named-tab test uses Zsh and harmless stand-in role programs, including
successful and failed exits and recreating a closed tab. It also verifies
actual SQL, main-editor, and scratch Neovim processes running together,
lazygit file opening, and closing tabs on exit. It checks recovery for all six
program roles after process loss and Core shutdown, preserving literal arguments,
the saved dev command, splits, and focus. It also verifies that setup runs once.
The editor test uses headless Neovim servers to check terminal-specific sockets,
hidden unsaved buffers, missing editors and named-tab routing, including when
an old space-wide lock is still held.
The OpenCode test runs the real App/core and local TUI extension with a small
session-cache fixture instead of an OpenCode account. It checks separate slots,
root selection, normal exit/reopening, window reconnection, process loss,
durable core-shutdown recovery, and adoption of existing named tabs.
It also tests a failed suspend hook, suspending with and without a timer,
terminal cleanup and manual wake. It checks that unsnoozing, visiting a space
and restarting Herdr after the snooze expires all leave its tabs suspended.
The project-picker test copies the source `ls-project` script into its sandbox
and checks discovery among 600 projects, alias search, and opening or focusing
marked projects. It also checks that ordinary spaces are absent from the picker,
do not produce open badges, and can share a directory with a separate project.
Project markers survive a restart without converting ordinary spaces.
It also checks Ctrl+J/K with focused search inputs in all three pickers,
Enter selection, scrolling, virtual-row clicks, and the palette's link to the
customized picker. `--profile` instruments only the sandbox copy and measures
three unfiltered openings. It reports command execution, JavaScript rendering,
and time from initialization to native layout, and asserts that each lazy row
batch stays small. The screenshot timing also includes keyboard injection and
image capture.
The native test also copies `git-new-dated-worktree` and `git-wt` into its
sandbox. It checks Ctrl+Enter, cancellation, dated branch names, the script's
source-branch choice, opening the new space, and retrying after a Git error.
It also checks shared JSON tab definitions, real Neovim launches,
fixed order, reusing running tabs, filling missing tabs, and correcting an invalid
definition. Projects without a definition use the configurable fallback.
Custom dev checks cover literal arguments, worktree-relative paths, fallback
commands, running-tab reuse, reloading on recreation, and closing on failure.
Manual reload checks cover the command palette, fixed tab order, missing
dev tabs, and retaining the applied configuration after invalid edits.
Hook checks cover hash-based setup, interactive teardown failure and retry,
closing other tabs before teardown, named-tab shortcuts during teardown,
closing the requested space while another stays focused, and worktree removal.

The child worktree test also removes disposable local and remote projects.
It checks cancellation, a failed teardown, an untracked file created by
teardown, retrying removal and releasing the parent for integration.

The remote-picker test connects two isolated cores through a local `--via`
transport. It checks native Tab/Shift+Tab with a focused search input, machine
scoping, remote configuration and editor startup, and visible lookup failures.
It also creates a dated remote worktree through the source helpers and verifies
that the new space and its tabs stay on that machine. Setup and teardown use
that machine's fallback definition and worktree directory.
