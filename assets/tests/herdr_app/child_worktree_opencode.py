"""Verify global command and skill discovery in a disposable OpenCode V2 server."""

import json
import os
from pathlib import Path
import re
import secrets
import select
import shutil
import subprocess
import tempfile

from documents_remote import ROOT, wait


def main(home):
    env = dict(HOME=str(home), PATH=os.environ["PATH"], SHELL="/bin/sh",
               XDG_RUNTIME_DIR=str(home), OPENCODE_PASSWORD=secrets.token_urlsafe(32))
    for kind in ("CONFIG", "STATE", "CACHE", "DATA"):
        env[f"XDG_{kind}_HOME"] = str(home / kind.lower())

    source = ROOT / "dot_config/opencode"
    config = home / "config/opencode"
    commands = {"child-worktree-update": "update", "child-worktree-roll-up": "roll-up"}
    (config / "commands").mkdir(parents=True)
    for name, action in commands.items():
        path = source / f"commands/{name}.md"
        _, metadata, prompt = path.read_text().split("---", 2)
        assert "subagent: false" in metadata and not re.search(r"^agent:", metadata, re.M)
        assert "`child-worktree`" in prompt and f"`{action}`" in prompt
        assert "$ARGUMENTS" in prompt and "!`" not in prompt
        shutil.copyfile(path, config / "commands" / path.name)

    skill = Path("skills/child-worktree/SKILL.md")
    (config / skill.parent).mkdir(parents=True)
    shutil.copyfile(source / skill, config / skill)
    project = home / "project"
    project.mkdir()
    server = subprocess.Popen(
        ["opencode", "serve", "--hostname", "127.0.0.1", "--port", "0"],
        cwd=project, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        assert select.select([server.stdout], [], [], 10)[0], "OpenCode did not start"
        url = re.search(r"http://127\.0\.0\.1:\d+", server.stdout.readline()).group()

        def registry(kind):
            output = subprocess.check_output(
                ["opencode", "--server", url, "api", "get", f"/api/{kind}"],
                cwd=project, env=env, timeout=10)
            return json.loads(output)["data"]

        # Discovery finishes asynchronously after the location first loads.
        wait(lambda: commands.keys() <= {item["name"] for item in registry("command")},
             "Both child worktree commands are available")
        loaded = wait(lambda: next((s for s in registry("skill") if s["id"] == "child-worktree"), None),
                      "The child-worktree skill is available")
        assert loaded["content"].strip() == (source / skill).read_text().split("---", 2)[2].strip()
        assert loaded["description"] and loaded.get("autoinvoke", True)
        print("PASS: OpenCode V2 loaded both global commands and the child-worktree skill.")
    finally:
        server.terminate()
        server.wait(timeout=10)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="child-oc-", dir="/tmp/pbogut/opencode") as tmp:
        main(Path(tmp))
