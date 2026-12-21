"""Verify project order and local folding with two connected Herdr windows."""

import json
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
from urllib.parse import quote

from PIL import Image

from documents_remote import ROOT, app, call, environment, wait


def main(root):
    host, viewer = [environment(root, name) for name in ("desktop", "laptop")]
    for env in (host, viewer):
        home = Path(env["HERDR_APP_HOME"])
        settings = json.loads((ROOT / "dot_config/herdr-app/settings.json").read_text())
        settings.update(core=shutil.which("hc"), telemetry=False, sounds={"enabled": False})
        (home / "settings.json").write_text(json.dumps(settings))
        shutil.copyfile(Path(__file__).with_name("fixtures") / "folders.json", home / "folders.json")
    helper = Path(host["HOME"]) / ".scripts/herdr-app-child-worktree"
    helper.parent.mkdir()
    shutil.copyfile(ROOT / "dot_scripts/executable_herdr-app-child-worktree", helper)
    helper.chmod(0o700)

    repo = Path(host["HOME"]) / "gitlab.com/example-work/pms"
    repo.mkdir(parents=True)
    api = repo.parent / "api"
    call(host, "git", "init", "-b", "main", str(api))
    call(host, "git", "-C", str(api), "-c", "user.name=Test", "-c", "user.email=test@example.com",
         "commit", "--allow-empty", "-m", "Fixture")
    call(host, "git", "clone", "--bare", str(api), str(repo / ".bare"))
    (repo / ".git").write_text("gitdir: ./.bare\n")
    for folder, name in [(api, "API"), (repo, "PMS")]:
        (folder / "herdr-project.json").write_text(json.dumps({"name": name, "tabs": ["shell"]}))
    feature = "2026-12-21-checkout"
    for branch in [feature, "stock", "master"]:
        call(host, "git", "-C", str(repo), "worktree", "add", "-b", branch, str(repo / branch), "main")

    def shared(env, key):
        return json.loads((Path(env["HERDR_APP_HOME"]) / "shared.json").read_text()).get(key, [])

    def order(env):
        return [r["branch"] for r in shared(env, "pbogut.spaces.rows") if r["folder"] == "work"]

    def hints(env):
        return [key.removeprefix("desktop/") for key in shared(env, "pbogut.spaces.hintTargets")
                if env is host or key.startswith("desktop/")]

    def open_project(folder):
        request = quote(json.dumps({"label": folder.name, "folder": str(folder)}), safe="")
        app(host, "do", f"pbogut-tabs.project@{request}")
        return wait(lambda: next((s["id"] for s in app(host, "ls")["spaces"]
                                  if s["folder"] == str(folder) and s["tabs"]), None), f"Open {folder.name}")

    def create_child(parent, name):
        app(host, "do", f"pbogut-tabs.new-child-worktree@{parent}")
        wait(lambda: "pbogut-projects" in app(host, "status")["overlays"], "Child worktree prompt")
        call(host, "xdotool", "type", name)
        call(host, "xdotool", "key", "Return")
        return wait(lambda: next((r["id"] for r in shared(host, "pbogut.spaces.rows")
                                  if r.get("childName") == name and r.get("depth") == 1), None), f"Nest {name}")

    def shot(env, name):
        call(env, "xdotool", "mousemove", "900", "650")
        path = root / f"{name}.png"
        call(env, "herdr-app", "shot", str(path))
        with Image.open(path) as image:
            image.crop((0, 0, 268, 440)).save(root / f"{name}-sidebar.png")

    display = subprocess.Popen(["Xvfb", "-displayfd", "1", "-screen", "0", "1280x920x24", "-nolisten", "tcp"],
                               stdout=subprocess.PIPE, text=True)
    windows = []
    try:
        via = shlex.join(["env", "-i", *[f"{k}={v}" for k, v in host.items()], "/bin/sh", "-c"])
        call(viewer, "hc", "machine", "add", "--via", via, "--name", "desktop", "--session", host["HC_SESSION"])
        viewer["DISPLAY"] = host["DISPLAY"] = ":" + display.stdout.readline().strip()

        def start(env):
            with (root / f"{env['HC_SESSION']}.log").open("w") as log:
                proc = subprocess.Popen(["herdr-app"], env=env, stdout=log, stderr=log)
            windows.append(proc)
            window = call(env, "xdotool", "search", "--sync", "--pid", str(proc.pid)).splitlines()[0]
            call(env, "xdotool", "windowmove", window, "0", "0", "windowsize", window, "1280", "920")
            call(env, "xdotool", "windowfocus", window)
            app(env, "do", "layout.switch", "--name", "pbogut")

        start(host)
        checkout = open_project(repo / feature)
        api_id = open_project(api)
        stock = open_project(repo / "stock")
        wait(lambda: order(host) == [feature, "stock", "main"], "Group interleaved spaces without master")
        child = create_child(checkout, "tax-fix")
        sibling = create_child(checkout, "receipts")
        master = open_project(repo / "master")
        expected = [checkout, child, sibling, stock, master, api_id]
        wait(lambda: hints(host) == expected, "Adding master preserves manual worktree order")
        wait(lambda: [s["id"] for s in app(host, "ls")["spaces"]] == expected, "Host saves its native order")
        app(host, "do", "space.select", "--id", checkout)
        shot(host, "desktop")

        start(viewer)
        notes = Path(viewer["HOME"]) / "github.com/example-personal/notes"
        notes.mkdir(parents=True)
        app(viewer, "do", "space.new", "--folder", str(notes), "--machine", "", "--name", "Notes")
        wait(lambda: hints(viewer) == expected and order(viewer) == order(host), "Viewer matches the host order")
        wait(lambda: [r["childName"] for r in shared(viewer, "pbogut.spaces.rows") if r.get("depth") == 1]
             == ["tax-fix", "receipts"], "Viewer preserves nested sibling order")
        app(viewer, "do", "space.select", "--id", f"desktop/{checkout}")
        shot(viewer, "laptop")
        call(viewer, "xdotool", "mousemove", "100", "230", "click", "1")
        wait(lambda: hints(viewer) == [api_id], "Folding on the laptop hides only the PMS branches")
        assert hints(host) == expected and order(viewer) == order(host)
        shot(viewer, "laptop-folded")
        call(viewer, "xdotool", "mousemove", "100", "230", "mousedown", "1")
        call(viewer, "xdotool", "mousemove", "100", "260")
        call(viewer, "xdotool", "mouseup", "1")
        expected = [api_id, checkout, child, sibling, stock, master]
        wait(lambda: hints(host) == expected and [s["id"] for s in app(host, "ls")["spaces"]] == expected,
             "The desktop receives the whole group move and stays expanded")
        wait(lambda: hints(viewer) == [api_id] and order(viewer) == order(host),
             "Both clients agree on the new order while the laptop stays folded")
        call(viewer, "xdotool", "key", "ctrl+shift+Page_Down")
        wait(lambda: app(viewer, "status")["space"] == f"desktop/{child}" and hints(viewer) == expected,
             "Next reaches the folded child and reveals the project")
        for env in (host, viewer):
            assert not app(env, "status")["errors"], app(env, "status")
        print("PASS: owner order, remote header drag, sibling order, independent folds and keyboard reveal.")
    except Exception:
        for env, proc in zip((host, viewer), windows):
            if proc.poll() is None:
                print(env["HC_SESSION"], order(env), hints(env), app(env, "status"), flush=True)
                shot(env, f"{env['HC_SESSION']}-failure")
        raise
    finally:
        for proc in reversed(windows):
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)
        for env in (viewer, host):
            subprocess.run(["hc", "server", "stop"], env=env, timeout=10, stdout=subprocess.DEVNULL)
        display.terminate()
        display.wait(timeout=5)


if __name__ == "__main__":
    root = Path(tempfile.mkdtemp(prefix="tree-", dir="/tmp/pbogut/opencode"))
    print(f"Project tree screenshots: {root}", flush=True)
    main(root)
