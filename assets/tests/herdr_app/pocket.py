"""Exercise the native mod with an isolated home, Core, display and fake Pocket."""

import json
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
from urllib.parse import quote

from documents_remote import ROOT, app, call, environment, wait


def main(root):
    env = environment(root, "pocket")
    scripts = Path(env["HOME"]) / ".scripts"
    scripts.mkdir()
    env["PATH"] = f"{scripts}:{Path(shutil.which('node')).parent}:/usr/bin"
    helper = scripts / "herdr-app-child-worktree"
    shutil.copyfile(ROOT / "dot_scripts/executable_herdr-app-child-worktree", helper)
    helper.chmod(0o700)
    launcher = scripts / "herdr-app-opencode"
    launcher.write_text('#!/bin/sh\ntest "$1" = --start || exit 1\nexec cat\n')
    launcher.chmod(0o700)
    home = Path(env["HERDR_APP_HOME"])
    parent = root / "main"
    call(env, "git", "init", "-b", "main", str(parent))
    call(env, "git", "-C", str(parent), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
         "commit", "--allow-empty", "-m", "Local")
    head = call(env, "git", "-C", str(parent), "rev-parse", "HEAD")
    (home / "herdr-project.json").write_text('{"tabs":["shell"],"setup":{"script":"setup.sh"}}')
    (home / "setup.sh").write_text('touch "$HERDR_WORKTREE_DIR/ready"\n')
    token = Path(env["HOME"]) / ".local/state/opencode-pocket/plugin-token"
    token.parent.mkdir(parents=True)
    token.write_text("test-only\n")
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen()
        server.settimeout(12)
        path = home / "layouts/pbogut.json"
        layout = json.loads(path.read_text())
        tabs = next(block for block in layout["children"][1]["children"] if block["id"] == "named-tabs")
        tabs["content"]["props"] = {"pocketPorts": [server.getsockname()[1]]}
        path.write_text(json.dumps(layout))
        display = subprocess.Popen(["Xvfb", "-displayfd", "1", "-screen", "0", "1200x800x24", "-nolisten", "tcp"],
                                   stdout=subprocess.PIPE, text=True)
        env["DISPLAY"] = ":" + display.stdout.readline().strip()
        with (root / "app.log").open("w") as log:
            process = subprocess.Popen(["herdr-app"], env=env, cwd=root, stdout=log, stderr=log)
        try:
            window = call(env, "xdotool", "search", "--sync", "--pid", str(process.pid)).splitlines()[0]
            call(env, "xdotool", "windowfocus", window)
            connection, _ = server.accept()
            connection.settimeout(10)
            with connection, connection.makefile("rb") as stream:
                assert json.loads(stream.readline()) == {"type": "hello", "version": 1, "token": "test-only"}
                connection.sendall(b'{"type":"ready"}\n')
                latest = json.loads(stream.readline())
                assert latest["type"] == "spaces"

                def receive(match):
                    nonlocal latest
                    deadline = time.monotonic() + 10
                    if match(latest):
                        return latest
                    while time.monotonic() < deadline:
                        message = json.loads(stream.readline())
                        if message["type"] == "spaces":
                            latest = message
                        if match(message):
                            return message
                    raise AssertionError("Pocket update timed out")

                def request(action, target, **args):
                    message = dict(type="request", id=action, action=action, spaceId=target, **args)
                    connection.sendall((json.dumps(message) + "\n").encode("ascii"))
                    reply = receive(lambda m: m.get("id") == action and m["type"] == "result")
                    assert "result" in reply, reply
                    return reply["result"]

                def row(match):
                    message = receive(lambda m: any(match(s) for s in m.get("spaces", [])))
                    return next(s for s in message["spaces"] if match(s))

                space = app(env, "do", "space.new", "--folder", env["HOME"], "--name", "Łódź")["space"]
                row(lambda s: s["id"] == space and s["name"] == "Łódź" and s["tabs"] and s["tabs"][0]["terminals"])
                payload = quote(json.dumps({"folder": str(parent), "label": "test"}), safe="")
                app(env, "do", f"pbogut-tabs.project@{payload}")
                names = lambda s: [t["name"] for t in s["tabs"]]
                project = row(lambda s: s["canCreateChild"] and names(s) == ["shell"])["id"]
                app(env, "do", "pbogut-tabs.suspend")
                wait(lambda: "pbogut-spaces" in app(env, "status")["overlays"], "Confirm suspension")
                call(env, "xdotool", "key", "c")
                row(lambda s: s["id"] == project and s["suspended"] and names(s) == ["Suspended"])
                app(env, "do", "space.select", "--id", space)
                assert request("wake", project) == {"spaceId": project}
                row(lambda s: s["id"] == project and not s["suspended"] and names(s) == ["shell"])
                assert request("open", project, slot="oc-3") == {"spaceId": project, "slot": "oc-3"}
                row(lambda s: s["id"] == project and "oc-3" in names(s))
                proposal = request("preview", project, name="tax")
                preview_id = proposal.pop("previewId")
                child = root / "main--tax"
                assert proposal == {"branch": "main--tax", "folder": str(child), "head": head, "mode": "create"}
                assert not child.exists()
                result = request("create", project, previewId=preview_id, openCode=True)
                created = row(lambda s: s["parentSpaceId"] == project and s["branch"] == "main--tax"
                              and names(s) == ["shell", "oc-1"])
                assert result == {"spaceId": created["id"], "slot": "oc-1"}
                assert (child / "ready").exists()
                assert app(env, "status")["space"] == space
                assert not app(env, "status")["errors"]
                print("PASS: native handshake, UTF-8 rows, wake, open, preview, child setup and background oc-1.")
        except Exception:
            print((root / "app.log").read_text()[-3000:])
            raise
        finally:
            process.terminate()
            process.wait(timeout=10)
            subprocess.run(["hc", "server", "stop"], env=env, timeout=10, stdout=subprocess.DEVNULL)
            display.terminate()
            display.wait(timeout=5)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/tmp/opencode") as sandbox:
        main(Path(sandbox))
