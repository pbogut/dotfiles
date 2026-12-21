"""Exercise New child worktree in a disposable App with a local and a remote Core."""

import json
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

    def ui(*args):
        return app(viewer, *args)

    def keys(*args):
        call(viewer, "xdotool", "key", "--clearmodifiers", *args)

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

        def create_child(name):
            ui("do", "pbogut-tabs.new-child-worktree@" + original)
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
        create_child("receipt")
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
        assert not ui("status")["errors"]

    display = subprocess.Popen(["Xvfb", "-displayfd", "1", "-screen", "0", "1200x800x24", "-nolisten", "tcp"],
                               stdout=subprocess.PIPE, text=True)
    viewer["DISPLAY"] = ":" + display.stdout.readline().strip()
    process = None
    try:
        via = shlex.join(["env", "-i", *[f"{k}={v}" for k, v in host.items()], "/bin/sh", "-c"])
        call(viewer, "hc", "machine", "add", "--via", via, "--name", "desk", "--session", "host")
        with (root / "app.log").open("w") as log:
            process = subprocess.Popen(["herdr-app"], env=viewer, stdout=log, stderr=log)
            window = call(viewer, "xdotool", "search", "--sync", "--pid", str(process.pid)).splitlines()[0]
            call(viewer, "xdotool", "windowfocus", window)
            ui("do", "layout.switch", "--name", "pbogut")
            ui("do", "space.new", "--folder", viewer["HOME"], "--machine", "")
            exercise(viewer, None)
            exercise(host, "desk")
            assert len(records(viewer)) == 2
            print("PASS: local and remote child worktrees, collisions, dirty parent, lost reply and setup retry.")
    except Exception:
        print((root / "app.log").read_text()[-3000:])
        if process and process.poll() is None:
            print(ui("status"))
            call(viewer, "herdr-app", "shot", str(root / "failure.png"))
        raise
    finally:
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        for env in (viewer, host):
            subprocess.run(["hc", "server", "stop"], env=env, timeout=10, stdout=subprocess.DEVNULL)
        display.terminate()
        display.wait(timeout=5)


if __name__ == "__main__":
    root = Path(tempfile.mkdtemp(prefix="child-", dir="/tmp/pbogut/opencode"))
    print(f"Child worktree sandbox: {root}", flush=True)
    main(root)
