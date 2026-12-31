"""Exercise the native mod with an isolated home, Core, display and fake Pocket."""

import json
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time

from documents_remote import app, call, environment


def main(root):
    env = environment(root, "pocket")
    env["PATH"] = f"{Path(shutil.which('node')).parent}:/usr/bin"
    home = Path(env["HERDR_APP_HOME"])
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
            call(env, "xdotool", "search", "--sync", "--pid", str(process.pid))
            connection, _ = server.accept()
            connection.settimeout(10)
            with connection, connection.makefile("rb") as stream:
                assert json.loads(stream.readline()) == {"type": "hello", "version": 1, "token": "test-only"}
                connection.sendall(b'{"type":"ready"}\n')
                assert json.loads(stream.readline())["type"] == "spaces"

                def receive(match):
                    deadline = time.monotonic() + 10
                    while time.monotonic() < deadline:
                        message = json.loads(stream.readline())
                        if match(message):
                            return message
                    raise AssertionError("Pocket update timed out")

                space = app(env, "do", "space.new", "--folder", env["HOME"], "--name", "Łódź")["space"]
                receive(lambda m: any(s["id"] == space and s["name"] == "Łódź" and s["tabs"][0]["terminals"]
                                      for s in m.get("spaces", [])))
                assert not app(env, "status")["errors"]
                print("PASS: native handshake and UTF-8 snapshot with terminal addresses.")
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
