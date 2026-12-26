"""Exercise child worktrees in a disposable App with a local and a remote Core."""

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
from urllib.parse import quote

from documents_remote import HELPER, ROOT, app, call, environment, wait


def main(root):
    viewer, host = [environment(root, name) for name in ("viewer", "host")]
    # Palette discovery can read mod manifests only under the sandbox HOME.
    viewer["HERDR_APP_HOME"] = str(shutil.move(viewer["HERDR_APP_HOME"], Path(viewer["HOME"]) / "app"))
    # Core reports a failed hook before its status reaches the viewing window.
    # Observe the viewer's notification before requesting another attempt.
    closer = Path(viewer["HERDR_APP_HOME"]) / "mods/pbogut-tabs/close.js"
    closer.write_text(closer.read_text().replace('    notify({\n      title: job.remove',
        '    if (job.remove) console.log("REMOVE_FAILED " + space.id + " " + detail);\n'
        '    notify({\n      title: job.remove'))
    for env in (viewer, host):
        helper = Path(env["HOME"]) / ".scripts/herdr-app-child-worktree"
        helper.parent.mkdir()
        shutil.copyfile(ROOT / "dot_scripts/executable_herdr-app-child-worktree", helper.with_suffix(".cjs"))
        # Lose only the return message, after the real helper and Git have exited.
        helper.write_text("""#!/bin/sh
if [ "$1" = create ] && [ -f "$HOME/drop-reply" ]; then
    rm "$HOME/drop-reply"
    node "$0.cjs" "$@" > "$HOME/result" || exit 1
    mv "$HOME/result" "$HOME/lost-reply"
    echo "Disconnected" >&2
    exit 1
fi
if [ "$1" = prepare ] && [ -f "$HOME/check-collision" ]; then
    node "$0.cjs" "$@" 2>"$HOME/error"
    result=$?
    mv "$HOME/error" "$HOME/collision"
    cat "$HOME/collision" >&2
    exit "$result"
fi
exec node "$0.cjs" "$@"
""")
        helper.chmod(0o700)
        launcher = helper.parent / "herdr-app-opencode"
        shutil.copyfile(ROOT / "dot_scripts/executable_herdr-app-opencode", launcher)
        launcher.chmod(0o700)
        env["PATH"] = f"{helper.parent}:{env['PATH']}"
        reviewer = helper.parent / "opencode"
        reviewer.write_text("""#!/bin/sh
set -eu
test "$1 $2 $3" = "run --agent build"
check=$(herdr-app-child-worktree compare | jq -ce '
    select(.operation.batch and .operation.state == "needs-verification") |
    {operation: .operation.id, reviewedTip: .childTip, checks: [["test", "-f", "batch.txt"]]}')
herdr-app-child-worktree verify-roll-up "$check" | jq -e '.state == "checks-passed"'
""")
        reviewer.chmod(0o700)

    def ui(*args):
        return app(viewer, *args)

    def keys(*args):
        call(viewer, "xdotool", "key", "--clearmodifiers", "--delay", "80", *args)

    def enter(text):
        call(viewer, "xdotool", "type", "--clearmodifiers", text)
        keys("Return")

    def space(folder):
        return next((s for s in ui("ls")["spaces"] if s["folder"] == str(folder)), None)

    def tabs(folder):
        return [t["name"] for t in (space(folder) or {}).get("tabs", [])]

    def document(env):
        return json.loads(call(env, "node", str(HELPER), "{}"))["value"] or {}

    def records(env):
        return list(document(env).get("forks", {}).values())

    def shared(env, key):
        state = json.loads((Path(env["HERDR_APP_HOME"]) / "shared.json").read_text())
        return state.get(key, [])

    def rows(env):
        return shared(env, "pbogut.spaces.rows")

    def hints(env):
        return set(shared(env, "pbogut.spaces.hintTargets"))

    def nested(env, parent_id, children):
        visible = rows(env)
        index = next((i for i, row in enumerate(visible) if row["id"] == parent_id), None)
        if index is None:
            return False
        group = [r for r in visible[index + 1:] if r.get("depth") == 1][:2]
        return ([row["tree"] for row in group] == ["├─", "└─"] and
                {row["id"]: row.get("childName") for row in group} == children and
                all("cart" in row.get("worktreeSearchText", "") for row in group))

    def close(folder):
        ui("do", "space.close", json.dumps({"id": space(folder)["id"], "confirmed": True}))
        wait(lambda: not space(folder), f"Closed {folder}")

    def exercise(env, machine):
        home = Path(env["HOME"])
        repo = home / "test repo"
        seed = home / "seed"
        branch = "2026-12-21-cart"
        parent = repo / branch
        child = repo / f"{branch}--tax-rate"
        author = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"]
        call(env, "git", "init", "-b", "main", str(seed))
        call(env, "git", "-C", str(seed), *author, "commit", "--allow-empty", "-m", "Upstream")
        call(env, "git", "clone", "--bare", str(seed), str(repo / ".bare"))
        (repo / ".git").write_text("gitdir: ./.bare\n")
        call(env, "git", "-C", str(repo), "worktree", "add", "-b", branch, str(parent), "main")
        def git(*args):
            return call(env, "git", "-C", str(parent), *args)

        tracked = parent / "tracked"
        tracked.write_text("committed locally")
        git("add", "tracked")
        git(*author, "commit", "-m", "Local")
        head = git("rev-parse", "HEAD")
        tracked.write_text("staged")
        git("add", "tracked")
        tracked.write_text("unstaged")
        (parent / "wip").write_text("mine")
        index = Path(git("rev-parse", "--path-format=absolute", "--git-path", "index"))
        before = index.read_bytes()

        def unchanged():
            assert git("rev-parse", "HEAD") == head and git("branch", "--show-current") == branch
            assert index.read_bytes() == before and git("show", ":tracked") == "staged"
            assert tracked.read_text() == "unstaged" and (parent / "wip").read_text() == "mine"

        (repo / "herdr-project.json").write_text(json.dumps({
            "tabs": ["shell"], "setup": {"script": "setup.sh"},
        }))
        (repo / "setup.sh").write_text(
            'echo "$PWD" >> "$HERDR_PROJECT_DIR/log"\n'
            'if [[ $PWD == *--tax-rate && ! -e ../failed ]]; then touch ../failed; exit 17; fi\n')
        project = {"folder": str(parent), "machine": machine, "label": "Cart"}
        ui("do", "pbogut-tabs.project@" + quote(json.dumps(project), safe=""))
        wait(lambda: tabs(parent) == ["shell"], "Parent project opens")
        original = space(parent)["id"]

        def create_child(name, source=original):
            ui("do", "pbogut-tabs.new-child-worktree@" + source)
            wait(lambda: "pbogut-projects" in ui("status")["overlays"], "New child worktree opens the prompt")
            enter(name)

        if machine:
            ui("do", "space.new", "--folder", viewer["HOME"], "--machine", "")
            ui("do", "pbogut-tabs.new-child-worktree@" + original)
        else:
            keys("ctrl+shift+p")
            wait(lambda: "pbogut-palette" in ui("status")["overlays"], "Command palette opens")
            enter("new child worktree")
        wait(lambda: "pbogut-projects" in ui("status")["overlays"], "New child worktree opens the prompt")
        keys("Escape")
        assert not child.exists()
        occupied = repo / f"{branch}--occupied"
        occupied.mkdir()
        git("branch", f"{branch}--taken", "main")
        (home / "check-collision").touch()
        for name in ("occupied", "taken"):
            create_child(name)
            wait((home / "collision").exists, "Git helper reports a collision")
            assert "already exists" in (home / "collision").read_text()
            (home / "collision").unlink()
            assert not document(env).get("pendingForks") and not records(env)
            assert not space(repo / f"{branch}--{name}")
            unchanged()
        (home / "check-collision").unlink()
        assert not list(occupied.iterdir()) and not git("branch", "--list", occupied.name)
        assert not (repo / f"{branch}--taken").exists()
        assert git("rev-parse", f"{branch}--taken") == git("rev-parse", "main")
        ui("do", "pbogut-tabs.new-child-worktree@" + original)
        wait(lambda: "pbogut-projects" in ui("status")["overlays"], "Reopen after cancel")
        call(viewer, "xdotool", "type", "--clearmodifiers", "tax rate")
        call(viewer, "herdr-app", "shot", str(root / f"{env['HC_SESSION']}.png"))
        keys("Return")
        wait(lambda: (repo / "failed").exists() and "setup" in tabs(child), "Child worktree runs setup")
        wait(lambda: records(env) and records(env)[0].get("space"), "Core records the child space")
        record, = records(env)
        assert record["parentSpace"] == original.split("/")[-1] and record["baseCommit"] == head
        assert record["space"] == space(child)["id"].split("/")[-1]
        assert space(child)["machine"] == machine and space(child)["active"]
        assert record["branch"] == child.name and record["parentBranch"] == branch
        assert call(env, "git", "-C", str(child), "rev-parse", "HEAD") == head
        assert (child / "tracked").read_text() == "committed locally" and not (child / "wip").exists()
        unchanged()
        assert "shell" not in tabs(child)
        create_child("tax rate")
        # A retry keeps existing terminals, including the original unnamed shell.
        wait(lambda: "shell" in tabs(child) and "setup" not in tabs(child), "Retry setup in the same child")
        assert records(env) == [record]
        assert space(child)["id"].split("/")[-1] == record["space"]
        assert len([s for s in ui("ls")["spaces"] if s["folder"] == str(child)]) == 1
        assert (repo / "log").read_text().splitlines() == [str(parent), str(child), str(child)]
        sibling = repo / f"{branch}--receipt"
        (home / "drop-reply").touch()
        keys("ctrl+g", "shift+n")
        wait(lambda: ui("status")["overlays"] == ["pbogut-projects"], "Ctrl+G N opens the sibling prompt")
        assert space(child)["active"]
        enter("receipt")
        wait((home / "lost-reply").exists, "Dropped successful worktree creation reply")
        lost = json.loads((home / "lost-reply").read_text())
        pending = document(env)["pendingForks"][str(sibling)]
        assert pending["id"] == lost["id"] and pending["baseCommit"] == head
        assert not space(sibling) and records(env) == [record]
        assert (sibling / "tracked").read_text() == "committed locally"
        (sibling / "local").write_text("keep this")
        create_child("receipt")
        wait(lambda: tabs(sibling) == ["shell"], "Sibling gets its own project tabs")
        wait(lambda: {f.get("space") for f in records(env)} ==
             {record["space"], space(sibling)["id"].split("/")[-1]}, "Both siblings are registered")
        assert record in records(env)
        assert not document(env).get("pendingForks")
        recovered, = [f for f in records(env) if f["id"] == pending["id"]]
        assert recovered["identity"] == lost["identity"]
        assert (sibling / "local").read_text() == "keep this"
        assert (repo / "log").read_text().splitlines().count(str(sibling)) == 1
        unchanged()
        assert all(f["parentSpace"] == record["parentSpace"] for f in records(env))
        def child_names():
            return {space(child)["id"]: "tax-rate", space(sibling)["id"]: "receipt"}

        children = child_names()
        wait(lambda: nested(viewer, original, children), "Both children follow their parent")
        call(viewer, "herdr-app", "shot", str(root / f"{env['HC_SESSION']}-tree.png"))
        ui("do", "pbogut-tabs.go-to-parent")
        wait(lambda: space(parent)["active"], "Select the open parent")
        ui("do", "pbogut-spaces.toggle-children")
        wait(lambda: children.keys().isdisjoint(hints(viewer)), "Folding hides child hints")
        keys("ctrl+shift+Page_Down")
        wait(lambda: ui("status")["space"] in children, "Keyboard cycling reaches a folded child")
        wait(lambda: children.keys() <= hints(viewer), "Switching to a child reveals the group")
        ui("do", "pbogut-tabs.go-to-parent@" + space(sibling)["id"])
        wait(lambda: space(parent)["active"], "Context menu targets a specific child")
        close(parent)
        wait(lambda: {row["id"] for row in rows(viewer) if not row["tree"]} >= children.keys(),
             "Children remain reachable after closing the parent")
        ui("do", "pbogut-tabs.go-to-parent@" + space(child)["id"])
        wait(lambda: tabs(parent) == ["shell"], "Reopen the original parent")
        reopened = space(parent)["id"]
        assert reopened != original
        wait(lambda: nested(viewer, reopened, children), "The new parent space adopts both children")
        wait(lambda: {f["parentSpace"] for f in records(env)} == {reopened.split("/")[-1]},
             "Core stores the new parent ID for both siblings")
        close(sibling)
        call(env, "git", "-C", str(sibling), "switch", "-c", "experiment")
        ui("do", "pbogut-tabs.project@" + quote(json.dumps({**project, "folder": str(sibling)}), safe=""))
        wait(lambda: tabs(sibling) == ["shell"], "Reopen a child through the project controller")
        children = child_names()
        wait(lambda: nested(viewer, reopened, children), "Reopened child reattaches to the same parent")
        call(env, "git", "-C", str(sibling), "switch", sibling.name)
        ui("do", "pbogut-tabs.go-to-parent@" + space(sibling)["id"])
        wait(lambda: space(parent)["active"], "Child can navigate after switching back")
        ui("do", "space.select", "--id", space(sibling)["id"])
        wait(lambda: space(sibling)["active"], "Return to the child")
        if not machine:
            ui("do", "space.select", "--id", reopened)
            ui("do", "pbogut-keys.snooze-current")
            wait(lambda: "pbogut-spaces" in ui("status")["overlays"], "Snooze picker opens")
            keys("f", "c")
            wait(lambda: tabs(parent) == ["Suspended"] and reopened not in hints(viewer),
                 "Snoozed parent is suspended and hidden")
            wait(lambda: children.keys() <= hints(viewer), "Unsnoozed children stay visible")
            ui("do", "space.select", "--id", space(child)["id"])
            ui("do", "pbogut-tabs.go-to-parent")
            wait(lambda: space(parent)["active"], "Select a hidden parent without waking it")
            assert tabs(parent) == ["Suspended"]
            ui("do", "pbogut-tabs.unsnooze")
            wait(lambda: nested(viewer, reopened, children), "Unsnoozed parent regains its children")
            ui("do", "pbogut-tabs.wake")
            wait(lambda: tabs(parent) == ["shell"], "Wake restores the parent shell")
        assert (sibling / "local").read_text() == "keep this"
        unchanged()
        if not machine:
            # Change branches only after the byte-for-byte parent checks above.
            shell = space(parent)["tabs"][0]["terminals"][0]["terminal"]
            wait(lambda: json.loads(call(env, "hc", "get", shell, "--json")).get("foreground"),
                 "The restored shell is ready for commands")
            call(env, "hc", "send", shell, "git switch -c payouts")
            wait(lambda: git("branch", "--show-current") == "payouts", "Parent switches branches")
            wait(lambda: {row["id"] for row in rows(viewer) if not row["tree"]} >= children.keys(),
                 "Changing the parent branch separates the original children")
            call(env, "hc", "send", shell, "git switch " + branch)
            wait(lambda: nested(viewer, reopened, children), "Switching back restores the original group")
        # Exercise the helper in the actual linked checkouts with both projects
        # open. Core publishes progress under bare IDs even on the remote host.
        def integrate(action, cwd=child, **args):
            output = subprocess.check_output(
                ["node", str(ROOT / "dot_scripts/executable_herdr-app-child-worktree"), action, json.dumps(args)],
                env=env, cwd=cwd, timeout=30, text=True)
            return json.loads(output)

        def row(path):
            target = space(path)["id"]
            return next((r for r in rows(viewer) if r["id"] == target), {})

        git("config", "user.name", "Test")
        git("config", "user.email", "test@example.invalid")
        (child / "tax").write_text("tax")
        call(env, "git", "-C", str(child), "add", "tax")
        call(env, "git", "-C", str(child), "commit", "-m", "Tax")
        ready = integrate("roll-up")
        assert ready["state"] == "needs-verification", ready
        wait(lambda: row(child).get("worktreeProgress") == "Review and verify" and row(child).get("ahead") == 1,
             "The prepared child is one commit ahead of its immediate parent")
        unchanged()
        git("add", "tracked", "wip")
        git("commit", "-m", "Checkpoint")
        checkpoint = git("rev-parse", "HEAD")
        checks = [["test", "-f", "tax"]]
        with ThreadPoolExecutor(max_workers=1) as pool:
            retry = pool.submit(integrate, "continue", operation=ready["id"],
                                reviewedTip=ready["childTip"], checks=checks)
            wait(lambda: row(child).get("worktreeProgress") == "Roll-up retry 1/50",
                 "The viewer shows the retry while the helper waits")
            assert "The parent advanced." in row(child)["worktreeTip"]
            prepared = retry.result()
        assert prepared["state"] == "needs-verification" and git("rev-parse", "HEAD") == checkpoint
        comparison = integrate("compare")
        assert comparison["operation"] == prepared and comparison["childTip"] != ready["childTip"]
        checks.append(["test", "-f", "wip"])
        rolled = integrate("continue", operation=prepared["id"], reviewedTip=comparison["childTip"], checks=checks)
        assert rolled["state"] == "rolled-up" and rolled["parentTip"] == checkpoint, rolled
        assert git("rev-parse", "HEAD") == rolled["head"] and git("rev-parse", "HEAD^") == checkpoint
        assert (parent / "tax").read_text() == "tax" and (sibling / "local").read_text() == "keep this"
        assert document(env)["forks"][record["id"]]["lastRollUp"] == rolled
        key = (machine + "/" if machine else "") + record["id"]
        wait(lambda: shared(viewer, "pbogut.projects.forks").get(key, {}).get("lastRollUp") == rolled,
             "The viewing client receives the roll-up from the owning Core")

        wait(lambda: row(child).get("worktreeProgress") == "Rolled up",
             "The sidebar replaces the waiting operation with the completed roll-up")
        assert "Rolled up" in row(child)["worktreeTip"]
        assert row(child)["ahead"] == row(child)["behind"] == 0
        wait(lambda: row(sibling).get("behind") == 2, "Rolling up a child updates its sibling's counts")
        call(viewer, "herdr-app", "shot", str(root / f"{env['HC_SESSION']}-rolled-up.png"))

        def lifecycle(path, action):
            ui("do", f"pbogut-tabs.child-{action}@" + space(path)["id"])
            wait(lambda: "confirm" in ui("status")["overlays"], f"Confirm {action} in {path.name}")
            keys("Return")
            wait(lambda: (row(path).get("worktreeProgress") == "Archived") == (action == "archive"),
                 f"Sidebar reflects {action} in {path.name}")

        # A child can itself be a parent, with uncommitted changes left in place.
        grandchild = repo / f"{child.name}--round"
        leaf = repo / f"{grandchild.name}--cents"
        for depth, source, target in [(2, child, grandchild), (3, grandchild, leaf)]:
            (source / "draft").write_text("private")
            create_child(target.name.split("--")[-1], space(source)["id"])
            wait(lambda: tabs(target) == ["shell"] and row(target).get("depth") == depth,
                 f"Independent project at depth {depth}")
            assert space(target)["machine"] == machine and space(target)["active"]
            assert not row(target).get("worktreeProgress"), "A new child starts at the parent tip without a roll-up"
            assert not (target / "draft").exists() and (source / "draft").read_text() == "private"
            (source / "draft").unlink()
            link, = [f for f in records(env) if f["folder"] == str(target)]
            assert link["parentSpace"] == space(source)["id"].split("/")[-1]
            assert link["parentFolder"] == str(source) and link["parentBranch"] == source.name
            assert link["baseCommit"] == rolled["head"]
        assert len({space(p)["id"] for p in (parent, child, grandchild, leaf)}) == 4
        old_space = space(grandchild)["id"]
        close(grandchild)
        wait(lambda: row(leaf).get("depth") == 0 and space(leaf)["id"] in hints(viewer),
             "The leaf is reachable without its immediate parent")
        assert integrate("compare")["blockingChildren"] == [grandchild.name]
        ui("do", "pbogut-tabs.go-to-parent@" + space(leaf)["id"])
        wait(lambda: tabs(grandchild) == ["shell"] and row(leaf).get("depth") == 3,
             "Reopening an intermediate project repairs both links")
        assert space(grandchild)["id"] != old_space and space(grandchild)["active"]
        if not machine:
            ui("do", "pbogut-keys.snooze-current")
            wait(lambda: "pbogut-spaces" in ui("status")["overlays"], "Snooze intermediate project")
            keys("f", "c")
            wait(lambda: tabs(grandchild) == ["Suspended"] and row(leaf).get("depth") == 0
                 and space(leaf)["id"] in hints(viewer), "Suspending a parent leaves the leaf accessible")
            assert integrate("compare")["blockingChildren"] == [grandchild.name]
            ui("do", "pbogut-tabs.go-to-parent@" + space(leaf)["id"])
            wait(lambda: space(grandchild)["active"], "Select the suspended intermediate project")
            assert tabs(grandchild) == ["Suspended"]
            ui("do", "pbogut-tabs.unsnooze")
            wait(lambda: row(leaf).get("depth") == 3, "Restore the nested group")
            ui("do", "pbogut-tabs.wake")
            # Wake selects the restored tab after it appears. Let that
            # selection finish before switching to a different space.
            restored = space(grandchild)["id"]
            wait(lambda: tabs(grandchild) == ["shell"] and restored not in document(env).get("busy", {})
                 and restored not in dict(shared(viewer, "pbogut.spaces.restore-selection")),
                 "Finish restoring the intermediate shell")
        ui("do", "space.select", "--id", space(leaf)["id"])
        wait(lambda: space(leaf)["active"], "Return to the leaf")
        ui("do", "pbogut-tabs.go-to-parent")
        wait(lambda: space(grandchild)["active"], "Go to parent moves exactly one level")
        for path in (grandchild, child, parent):
            ui("do", "space.select", "--id", space(path)["id"])
            wait(lambda: space(path)["active"], "Focus the parent to fold")
            ui("do", "pbogut-spaces.toggle-children")
            wait(lambda: space(leaf)["id"] not in hints(viewer), "Hide the leaf")
        ui("do", "space.select", "--id", space(leaf)["id"])
        wait(lambda: {space(p)["id"] for p in (parent, child, grandchild, leaf)} <= hints(viewer),
             "Selecting the leaf expands every ancestor")
        assert integrate("compare")["blockingChildren"] == [grandchild.name]
        (leaf / "cents").write_text("checked")
        (leaf / "tax").write_text("incoming")
        call(env, "git", "-C", str(leaf), "add", "cents", "tax")
        call(env, "git", "-C", str(leaf), "commit", "-m", "Cents")
        (parent / "tax").write_text("workaround")
        for path, target in [(leaf, grandchild), (grandchild, child), (child, parent)]:
            result = integrate("roll-up", path, checks=[["test", "-f", "cents"]])
            if target == parent:
                assert result["state"] == "parent-conflicts" and result["head"] == git("rev-parse", "HEAD")
                wait(lambda: row(child).get("worktreeProgress") == "Rolled up, local changes need resolution",
                     "The viewer distinguishes a local conflict from an unapplied roll-up")
                assert git("show", ":2:tax") == "incoming" and git("show", ":3:tax") == "workaround"
                (parent / "tax").write_text("incoming with workaround")
                git("restore", "--staged", "--", "tax")
                result = integrate("continue", path, operation=result["id"], restored=result["parentStash"]["oid"],
                                   restoreTip=result["restoreTip"])
                assert git("show", "HEAD:tax") == "incoming" and (parent / "tax").read_text() == "incoming with workaround"
                assert not git("stash", "list")
            assert result["state"] == "rolled-up" and (target / "cents").read_text() == "checked"
            wait(lambda: row(path).get("worktreeProgress") == "Rolled up", f"Show the roll-up of {path.name}")
            if target == child:
                wait(lambda: row(child).get("ahead") == 1 and not row(child).get("worktreeProgress"),
                     "Receiving a grandchild's commit puts the child ahead of its own parent")
                assert row(grandchild)["ahead"] == row(grandchild)["behind"] == 0
            if target == parent:
                break
            assert not (parent / "cents").exists()
            assert integrate("compare", target)["blockingChildren"] == [path.name]
            lifecycle(path, "archive")
            assert (path / "cents").exists() and tabs(path) == ["shell"]
            lifecycle(path, "reopen")
            assert integrate("compare", target)["blockingChildren"] == [path.name]
            lifecycle(path, "archive")
        close(grandchild)
        ui("do", "pbogut-tabs.go-to-parent@" + space(leaf)["id"])
        wait(lambda: tabs(grandchild) == ["shell"] and row(leaf).get("depth") == 3
             and row(grandchild).get("worktreeProgress") == "Archived",
             "Opening the archived project keeps its status and both links")
        assert not integrate("compare")["blockingChildren"]
        # A dirty sibling sorts first. The remaining three levels should
        # still reach the selected root, without stealing the leaf's focus.
        lifecycle(grandchild, "reopen")
        lifecycle(leaf, "reopen")
        (leaf / "batch.txt").write_text("landed")
        call(env, "git", "-C", str(leaf), "add", "batch.txt")
        call(env, "git", "-C", str(leaf), "commit", "-m", "Batch")
        ui("do", "space.select", "--id", space(leaf)["id"])
        wait(lambda: space(leaf)["active"], "Select the leaf before requesting a parent batch")
        ui("do", "pbogut-tabs.child-roll-up-all@" + reopened)
        wait(lambda: "confirm" in ui("status")["overlays"], "Confirm recursive roll-up once")
        keys("Return")
        report = wait(lambda: next((t for t in space(parent)["tabs"] if t["name"] == "Roll up all children"),
                                   None), "Open the summary tab in the selected parent")
        terminal = report["terminals"][0]["terminal"]
        summary = wait(lambda: (out if "Press Enter" in (out := call(viewer, "hc", "read", terminal)) else ""),
                       "Finish the batch and leave the report open")
        assert "3 rolled up, 0 already in parent, 1 skipped" in summary, summary
        assert (parent / "batch.txt").read_text() == "landed"
        assert (parent / "tax").read_text() == "incoming with workaround"
        assert (sibling / "local").read_text() == "keep this" and space(leaf)["active"]
        assert {f["name"] for f in records(env) if f.get("archived")} == {"round", "cents"}
        call(viewer, "hc", "send", terminal, "")
        wait(lambda: "Roll up all children" not in tabs(parent), "Dismiss the report")
        ui("do", "space.select", "--id", space(child)["id"])
        wait(lambda: space(child)["active"], "Return to the first child")
        # A fresh child can be removed without archiving. Keep the existing
        # tree intact for the second viewer and the reconnect checks below.
        scratch = repo / f"{child.name}--scratch"
        keys("ctrl+g", "n")
        wait(lambda: ui("status")["overlays"] == ["pbogut-projects"], "Ctrl+G n opens the child worktree prompt")
        enter("scratch")
        wait(lambda: tabs(scratch) == ["shell"], "Open a disposable child")
        scratch_id = space(scratch)["id"]
        bare_id = scratch_id.split("/")[-1]
        wait(lambda: any(f.get("space") == bare_id for f in records(env)), "Attach the child before removal")
        if machine:
            (repo / "herdr-project.json").write_text(json.dumps({"teardown": {"script": "remove.sh"}}))
            (repo / "remove.sh").write_text(
                'echo "$PWD" >> "$HERDR_PROJECT_DIR/cleanup.log"\n'
                'if [[ ! -e ../retried ]]; then touch draft ../retried; fi\n')

        def remove_prompt(target=scratch_id, force=False):
            ui("do", "pbogut-tabs.remove-worktree@" + target)
            dialog = "pbogut-spaces" if force else "confirm"
            wait(lambda: dialog in ui("status")["overlays"], "Confirm removal of the local worktree and branch")

        keys("ctrl+g", "shift+d")
        wait(lambda: "confirm" in ui("status")["overlays"], "Ctrl+G D asks before removing the active worktree and branch")
        keys("Escape")
        assert tabs(scratch) == ["shell"] and scratch.exists() and not (repo / "cleanup.log").exists()
        if machine:
            remove_prompt()
            keys("Return")
            wait(lambda: (scratch / "draft").exists(), "Teardown runs in the selected remote worktree")
            terminal = space(scratch)["tabs"][0]["terminals"][0]["terminal"]
            wait(lambda: "Removal failed" in call(viewer, "hc", "read", terminal, "--lines", "20"),
                 "Post-teardown edits prevent deletion")
            wait(lambda: json.loads(call(viewer, "hc", "get", terminal, "--json"))["labels"].get(
                "pbogut.teardown.state") == "failed", "Core has reported the failed removal")
            wait(lambda: "REMOVE_FAILED " + scratch_id in (root / "app.log").read_text(),
                 "The viewing window sees the failed removal")
            # Keep the failed tab open. Dismissing the last tab closes the space.
            keys("alt+k")
            wait(lambda: "shell" in tabs(scratch), "Open a shell to inspect the failed removal")
            assert git("branch", "--list", scratch.name)
        else:
            call(env, "git", "-C", str(scratch), *author, "commit", "--allow-empty", "-m", "Unmerged work")
            git("worktree", "lock", "--reason", "local scratch", str(scratch))
            (scratch / "draft").write_text("discard")
        remove_prompt(force=True)
        call(viewer, "herdr-app", "shot", str(root / f"force-remove-{machine or 'local'}.png"))
        keys("Return", "Escape")
        wait(lambda: not ui("status")["overlays"], "Cancel force removal")
        assert (scratch / "draft").exists() and git("branch", "--list", scratch.name)
        assert any(f.get("space") == bare_id for f in records(env))
        ui("do", "space.select", "--id", space(child)["id"])
        remove_prompt(force=True)
        keys("f")
        wait(lambda: not scratch.exists() and not space(scratch), "Remove the worktree and close only its space")
        assert not git("branch", "--list", scratch.name) and space(child)["active"]
        assert not any(f["folder"] == str(scratch) for f in records(env))
        assert not integrate("compare")["blockingChildren"]
        if machine:
            assert (repo / "cleanup.log").read_text().splitlines() == [str(scratch)] * 2
        else:
            # A checkout recreated by Git can reuse a closed child's path and
            # branch. Its old registration survives cancellation until removal.
            create_child("scratch", space(child)["id"])
            wait(lambda: tabs(scratch) == ["shell"], "Reuse the removed child name")
            old = space(scratch)["id"]
            wait(lambda: any(f.get("space") == old for f in records(env)), "Attach the original checkout")
            close(scratch)
            git("worktree", "remove", str(scratch))
            git("branch", "-d", scratch.name)
            git("worktree", "add", "-b", scratch.name, str(scratch), "main")
            ui("do", "pbogut-tabs.project@" + quote(json.dumps({**project, "folder": str(scratch)}), safe=""))
            wait(lambda: tabs(scratch) == ["shell"], "Open the replacement as a regular project")
            replacement = space(scratch)["id"]
            assert replacement != old
            remove_prompt(replacement)
            call(viewer, "herdr-app", "shot", str(root / "remove-recreated.png"))
            keys("Escape")
            assert scratch.exists() and any(f.get("space") == old for f in records(env))
            remove_prompt(replacement)
            keys("Return")
            wait(lambda: not scratch.exists() and not space(scratch), "Remove the recreated worktree")
            assert not git("branch", "--list", scratch.name)
            assert not integrate("compare")["blockingChildren"]

            # A regular linked project checks the bare clone's origin. Its
            # branch name alone must never be treated as a child registration.
            topic = repo / "topic's checkout"
            git("worktree", "add", "-b", "other--topic", str(topic), "main")
            (repo / "herdr-project.json").write_text(json.dumps({
                "tabs": ["shell"], "teardown": {"script": "remove.sh"},
            }))
            hook = repo / "remove.sh"
            hook.write_text('echo "$PWD" >> "$HERDR_PROJECT_DIR/cleanup.log"\nexit 17\n')
            ui("do", "pbogut-tabs.project@" + quote(json.dumps({**project, "folder": str(topic)}), safe=""))
            wait(lambda: tabs(topic) == ["shell"], "Open a regular linked worktree")
            for attempt in range(2):
                keys("ctrl+shift+p")
                wait(lambda: "pbogut-palette" in ui("status")["overlays"], "Open the command palette")
                enter("remove worktree and branch")
                wait(lambda: "confirm" in ui("status")["overlays"], "Confirm removal from the command palette")
                call(viewer, "herdr-app", "shot", str(root / "remove-worktree.png"))
                keys("Return")
                if attempt:
                    break
                wait(lambda: (repo / "cleanup.log").exists(), "Hook runs before regular worktree removal")
                terminal = space(topic)["tabs"][0]["terminals"][0]["terminal"]
                wait(lambda: json.loads(call(env, "hc", "get", terminal, "--json"))["labels"].get(
                    "pbogut.teardown.state") == "failed", "A failing teardown keeps the checkout")
                assert topic.exists() and git("branch", "--list", "other--topic")
                hook.write_text('echo "$PWD" >> "$HERDR_PROJECT_DIR/cleanup.log"\n')
                keys("alt+k")
                wait(lambda: "shell" in tabs(topic), "Inspect the worktree before retrying")
            wait(lambda: not topic.exists() and not space(topic), "Remove the regular worktree after retry")
            assert not git("branch", "--list", "other--topic")
            assert (repo / "cleanup.log").read_text().splitlines() == [str(topic)] * 2
        assert not ui("status")["errors"]
        return reopened, children

    display = subprocess.Popen(["Xvfb", "-displayfd", "1", "-screen", "0", "1200x800x24", "-nolisten", "tcp"],
                               stdout=subprocess.PIPE, text=True)
    viewer["DISPLAY"] = ":" + display.stdout.readline().strip()
    process = peer = None
    try:
        via = shlex.join(["env", "-i", *[f"{k}={v}" for k, v in host.items()], "/bin/sh", "-c"])
        call(viewer, "hc", "machine", "add", "--via", via, "--name", "desk", "--session", "host")
        with (root / "app.log").open("w") as log:
            process = subprocess.Popen(["herdr-app"], env=viewer, stdout=log, stderr=log)
            window = call(viewer, "xdotool", "search", "--onlyvisible", "--sync", "--pid", str(process.pid)).splitlines()[0]
            call(viewer, "xdotool", "windowfocus", window)
            ui("do", "layout.switch", "--name", "pbogut")
            ui("do", "space.new", "--folder", viewer["HOME"], "--machine", "")
            exercise(viewer, None)
            parent, children = exercise(host, "desk")
            assert len(records(viewer)) == 4
            host["DISPLAY"] = viewer["DISPLAY"]
            peer = subprocess.Popen(["herdr-app"], env=host, stdout=log, stderr=log)
            call(host, "xdotool", "search", "--sync", "--pid", str(peer.pid))
            app(host, "do", "layout.switch", "--name", "pbogut")
            bare = {key.removeprefix("desk/"): name for key, name in children.items()}
            wait(lambda: nested(host, parent.removeprefix("desk/"), bare), "Host resolves the same tree with bare IDs")
            leaf, = [f for f in records(host) if f["name"] == "cents"]
            wait(lambda: any(r["id"] == leaf["space"] and r.get("depth") == 3 and
                             r.get("worktreeProgress") == "Archived" for r in rows(host)),
                 "A second client sees the archived third level")
            app(host, "do", "pbogut-tabs.go-to-parent@" + next(iter(bare)))
            wait(lambda: app(host, "status")["space"] == parent.removeprefix("desk/"), "Host focuses the parent")
            app(host, "do", "pbogut-spaces.toggle-children")
            wait(lambda: bare.keys().isdisjoint(hints(host)), "Host folds its own group")
            assert children.keys() <= hints(viewer)
            assert leaf["space"] not in hints(host) and "desk/" + leaf["space"] in hints(viewer)
            assert ui("status")["space"] in children
            assert not app(host, "status")["errors"]
            peer.terminate()
            peer.wait(timeout=10)
            # Simulate interruption after marking the reopened project, before
            # replacing the former space ID. The next client must verify and repair it.
            snapshot = json.loads(call(host, "node", str(HELPER), "{}"))
            saved = next(iter(snapshot["value"]["forks"].values()))
            current_id = saved["space"]
            saved["space"] = "closed"
            assert "version" in json.loads(call(host, "node", str(HELPER), json.dumps(snapshot)))
            peer = subprocess.Popen(["herdr-app"], env=host, stdout=log, stderr=log)
            call(host, "xdotool", "search", "--sync", "--pid", str(peer.pid))
            app(host, "do", "layout.switch", "--name", "pbogut")
            app(host, "do", "space.select", "--id", parent.removeprefix("desk/"))
            wait(lambda: document(host)["forks"][saved["id"]]["space"] == current_id,
                 "Startup repairs the interrupted link in Core")
            wait(lambda: parent.removeprefix("desk/") in hints(host), "Parent is visible after restart")
            wait(lambda: bare.keys().isdisjoint(hints(host)), "Host remembers its fold after restart")
            app(host, "do", "pbogut-keys.space-next")
            wait(lambda: bare.keys() <= hints(host), "Restarted client can still reveal both children")
            assert nested(host, parent.removeprefix("desk/"), bare)
            assert not app(host, "status")["errors"]
            print("PASS: nested children locally and remotely, roll-up, archive/reopen, removal, navigation and two-client folds.")
    except Exception:
        print((root / "app.log").read_text()[-3000:])
        if process and process.poll() is None:
            print(ui("status"))
            call(viewer, "herdr-app", "shot", str(root / "failure.png"))
        raise
    finally:
        for window_process in (peer, process):
            if window_process and window_process.poll() is None:
                window_process.terminate()
                window_process.wait(timeout=10)
        for env in (viewer, host):
            subprocess.run(["hc", "server", "stop"], env=env, timeout=10, stdout=subprocess.DEVNULL)
        display.terminate()
        display.wait(timeout=5)


if __name__ == "__main__":
    root = Path(tempfile.mkdtemp(prefix="child-", dir="/tmp/pbogut/opencode"))
    print(f"Child worktree sandbox: {root}", flush=True)
    main(root)
