"""Use two real app windows and two disposable cores, connected via hc machine."""

import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import time
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[3]
HELPER = ROOT / "dot_config/herdr-app/mods/pbogut-tabs/documents.mjs"


def environment(root, name):
    env = {k: os.environ[k] for k in ("PATH", "LANG", "USER", "LOGNAME") if k in os.environ}
    for key in ("HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR"):
        folder = root / name / key
        folder.mkdir(parents=True, mode=0o700)
        env[key] = str(folder)
    home = root / name / "app"
    shutil.copytree(ROOT / "dot_config/herdr-app", home)
    (home / "shared.json").write_text(json.dumps({"frame.welcomed": "skipped", "layout": "pbogut"}))
    (home / "settings.json").write_text(json.dumps({"core": shutil.which("hc"), "telemetry": False}))
    (home / "herdr-project.json").write_text('{"tabs":["shell","shell-2"]}')
    layout = home / "layouts/pbogut.json"
    data = json.loads(layout.read_text())
    children = data["children"][1]["children"]
    children[:] = [node for node in children if node["id"] != "agent-status"]
    layout.write_text(json.dumps(data))
    return dict(env, HERDR_APP_HOME=str(home), HC_SESSION=name, HERDR_TELEMETRY="0", SHELL="/bin/sh")


def call(env, *args):
    return subprocess.check_output(args, text=True, env=env, timeout=15).strip()


def app(env, *args):
    return json.loads(call(env, "herdr-app", *args))


def wait(check, reason):
    deadline = time.monotonic() + 12
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.08)
    raise AssertionError(reason)


def main(root):
    host, viewer = [environment(root, name) for name in ("host", "viewer")]
    project = root / "repo"
    project.mkdir()
    display = subprocess.Popen(["Xvfb", "-displayfd", "1", "-screen", "0", "1200x800x24", "-nolisten", "tcp"],
                               stdout=subprocess.PIPE, text=True)
    windows = []

    def request(env, **params):
        return json.loads(call(env, "node", str(HELPER), json.dumps(params)))

    def doc(env):
        return request(env)["value"] or {}

    def shared(env, key):
        return json.loads((Path(env["HERDR_APP_HOME"]) / "shared.json").read_text()).get(key, {})

    def tabs(env):
        return next((s["tabs"] for s in app(env, "ls")["spaces"] if s["folder"] == str(project)), [])

    try:
        via = shlex.join(["env", "-i", *[f"{k}={v}" for k, v in host.items()], "/bin/sh", "-c"])
        call(viewer, "hc", "machine", "add", "--via", via, "--name", "desk", "--session", "host")
        host["DISPLAY"] = viewer["DISPLAY"] = ":" + display.stdout.readline().strip()
        for env in (host, viewer):
            with (root / f"{env['HC_SESSION']}.log").open("w") as log:
                process = subprocess.Popen(["herdr-app"], env=env, stdout=log, stderr=log)
            windows.append((env, process))
            window = call(env, "xdotool", "search", "--sync", "--pid", str(process.pid)).splitlines()[0]
            env["WINDOW"] = window
            call(env, "xdotool", "windowfocus", window)
            app(env, "do", "layout.switch", "--name", "pbogut")
            app(env, "do", "space.new", "--folder", env["HOME"], "--machine", "")

        payload = quote(json.dumps({"folder": str(project), "label": "test"}), safe="")
        app(host, "do", f"pbogut-tabs.project@{payload}")
        wait(lambda: [t["name"] for t in tabs(host)] == ["shell", "shell-2"], "Project opens on the host")
        space = next(s["id"] for s in app(host, "ls")["spaces"] if s["folder"] == str(project))
        remote = f"desk/{space}"
        wait(lambda: shared(viewer, "pbogut.projects.spaces").get(remote), "Viewer receives project marker")
        wait(lambda: space in doc(host).get("activity", {}), "Activity saved on host")
        app(host, "do", "space.select", "--id", space)
        call(host, "xdotool", "windowfocus", host["WINDOW"])
        app(host, "do", "pbogut-tabs.suspend")
        wait(lambda: "pbogut-spaces" in app(host, "status")["overlays"], "Confirm suspension")
        call(host, "xdotool", "key", "c")
        wait(lambda: [t["name"] for t in tabs(viewer)] == ["Suspended"], "Remote layout updates")
        wait(lambda: shared(viewer, "pbogut.spaces.suspended").get(remote), "Viewer receives saved tabs")
        wait(lambda: not doc(host).get("busy"), "Suspend releases claim")
        assert not doc(viewer).get("projects")
        call(viewer, "xdotool", "windowfocus", viewer["WINDOW"])
        previous = app(viewer, "status")["space"]
        # A retained pane must take keyboard focus again on the second visit.
        # Wait for each frame: space.select returns before the button is laid out.
        for target in (remote, previous, remote):
            app(viewer, "do", "space.select", "--id", target)
            call(viewer, "herdr-app", "shot", str(root / "visit.png"))
        call(viewer, "xdotool", "key", "w")
        wait(lambda: [t["name"] for t in tabs(host)] == ["shell", "shell-2"], "Remote wake restores host tabs")
        wait(lambda: not shared(host, "pbogut.spaces.suspended"), "Host clears stale snapshot")
        wait(lambda: not doc(host).get("busy"), "Wake releases claim")
        wait(lambda: space in doc(host).get("activity", {}), "Wake restarts activity tracking")
        selected = next(t for t in tabs(viewer) if not t["active"])
        app(viewer, "do", "tab.select", "--id", selected["id"])
        wait(lambda: doc(host)["activity"][space]["reason"] == "tab", "Remote tab activity reaches the host")
        key = json.dumps([None, str(project)], separators=(",", ":"))
        remote_key = json.dumps(["desk", str(project)], separators=(",", ":"))
        snapshot = request(viewer, on="desk")
        snapshot["value"].update(keepAwake={key: True}, snoozes={key: None})
        assert "version" in request(viewer, on="desk", **snapshot)
        wait(lambda: shared(host, "pbogut.projects.keep-awake").get(key), "Host receives remote Keep awake")
        wait(lambda: remote_key in shared(viewer, "pbogut.spaces.snoozes"), "Viewer receives snooze")
        app(viewer, "do", "pbogut-tabs.suspend")
        wait(lambda: "pbogut-spaces" in app(viewer, "status")["overlays"], "Confirm remote suspension")
        call(viewer, "xdotool", "key", "c")
        wait(lambda: [t["name"] for t in tabs(host)] == ["Suspended"], "Viewer suspends the project")
        wait(lambda: shared(host, "pbogut.spaces.suspended").get(space), "Host receives remote snapshot")
        wait(lambda: not doc(host).get("busy"), "Viewer releases claim")
        plan = doc(host)["suspended"][space]
        assert plan["key"] == key and plan["tab"] == tabs(host)[0]["id"]
        assert all("/" not in tab["id"] for tab in plan["tabs"])
        app(host, "do", "space.select", "--id", space)
        app(host, "do", "pbogut-tabs.wake")
        wait(lambda: [t["name"] for t in tabs(viewer)] == ["shell", "shell-2"], "Host wakes remote snapshot")
        wait(lambda: not shared(viewer, "pbogut.spaces.suspended"), "Viewer clears stale snapshot")
        assert doc(host)["snoozes"] == {key: None}
        for env in (host, viewer):
            assert not app(env, "status")["errors"], app(env, "status")
        print("PASS: live project discovery, two-way suspend and wake, remote activity, Keep awake and snooze.")
    except Exception:
        for path in root.glob("*.log"):
            print(path.name, path.read_text()[-2500:])
        print("Host document:", doc(host))
        for env, process in windows:
            if process.poll() is None:
                print(env["HC_SESSION"], app(env, "status"), tabs(env))
        raise
    finally:
        for env, process in reversed(windows):
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=10)
        for env in (viewer, host):
            subprocess.run(["hc", "server", "stop"], env=env, timeout=10, stdout=subprocess.DEVNULL)
        display.terminate()
        display.wait(timeout=5)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/tmp/pbogut/opencode") as sandbox:
        main(Path(sandbox))
