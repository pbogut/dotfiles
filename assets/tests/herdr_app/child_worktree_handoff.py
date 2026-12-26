"""Exercise background delegation from a remote OpenCode terminal to Herdr App."""

from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
import select
import shlex
import shutil
import subprocess
import tempfile
import threading
from urllib.parse import quote

from documents_remote import HELPER, ROOT, app, call, environment, wait


class PermissionRequest(BaseHTTPRequestHandler):
    """Local provider. Its only response is a shell call that must require permission."""

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append((request["model"], request.get("reasoning_effort")))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        tool = {"index": 0, "id": "call_1", "type": "function",
                "function": {"name": "shell", "arguments": '{"command":"touch marker"}'}}
        for delta, reason in [({"role": "assistant", "tool_calls": [tool]}, None), ({}, "tool_calls")]:
            chunk = {"id": "chatcmpl-demo", "object": "chat.completion.chunk", "model": "test",
                     "choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
        self.wfile.write(b"data: [DONE]\n\n")


def install(env):
    home = Path(env["HOME"])
    bin_dir = home / ".scripts"
    bin_dir.mkdir()
    env["PATH"] = f"{bin_dir}:{env['PATH']}"
    for name in ("herdr-app-child-worktree", "herdr-app-opencode"):
        shutil.copyfile(ROOT / f"dot_scripts/executable_{name}", bin_dir / name)
        (bin_dir / name).chmod(0o700)
    shutil.copytree(ROOT / "dot_config/opencode/extensions/herdr-subject", home / "plugin")
    # Drive the actual extension with a small TUI cache. Route all requests
    # through a private V2 server. Lose one reply after the server accepts it.
    fake = bin_dir / "opencode.mjs"
    fake.write_text("""#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import plugin from "../plugin/tui.ts";
const root = process.env.HOME;
const [action, method, path, flag, json] = process.argv.slice(2);
const log = item => appendFileSync(root + "/events", JSON.stringify(item) + "\\n");
if (action === "api") {
  const body = json && JSON.parse(json);
  const { url, binary, password } = JSON.parse(readFileSync(root + "/server"));
  const result = execFileSync(binary, ["--server", url, ...process.argv.slice(2)], {
    env: { ...process.env, OPENCODE_PASSWORD: password }, encoding: "utf8",
  });
  if (path.endsWith("/inbox") && existsSync(root + "/delegate-during-handoff")) {
    const { source, request } = JSON.parse(readFileSync(root + "/delegate-during-handoff"));
    execFileSync(root + "/.scripts/herdr-app-child-worktree", ["delegate"], {
      input: JSON.stringify(request), env: { ...process.env, OPENCODE_SESSION_ID: source },
    });
  }
  if (path === "/api/session") {
    assert(!Object.hasOwn(body, "parentID"));
    assert.equal(body.location.directory, process.cwd());
  } else if (path.endsWith("/prompt")) {
    assert.deepEqual(Object.keys(body).sort(), ["delivery","id","text"]);
    assert.equal(body.delivery, "queue");
    assert.equal(method, "post");
    log({ prompt: { ...body, sessionID: JSON.parse(result).data.sessionID }, cwd: process.cwd() });
    if (existsSync(root + "/drop")) process.exit(1);
  } else assert.equal(method, "get");
  if (path === "/api/session/" + process.env.OPENCODE_SESSION_ID && existsSync(root + "/implicit")) {
    // The running assistant message carries the effective agent and model.
    const response = JSON.parse(result);
    delete response.data.agent;
    delete response.data.model;
    if (readFileSync(root + "/implicit", "utf8") === "idle") response.data.time.idle = Date.now();
    process.stdout.write(JSON.stringify(response));
  } else process.stdout.write(result);
} else {
  assert.equal(action, "--session");
  assert.equal(path, undefined);
  if (existsSync(root + "/occupy")) {
    const { url, binary, password } = JSON.parse(readFileSync(root + "/server"));
    execFileSync(binary, ["--server", url, "api", "post", "/api/session/" + method + "/agent",
      "--data", JSON.stringify({ agent: "plan" })], {
        env: { ...process.env, OPENCODE_PASSWORD: password },
      });
    execFileSync(binary, ["--server", url, "api", "post", "/api/session/" + method + "/prompt",
      "--data", JSON.stringify({ text: "Unrelated conversation", resume: false })], {
        env: { ...process.env, OPENCODE_PASSWORD: password },
      });
  }
  const dispose = plugin.setup({
    ui: { router: { current: () => ({ type: "session", sessionID: method }) } },
    data: { session: { get: () => ({ location: {directory: process.cwd()} }), root: id => id } },
  });
  log({ visible: method, cwd: process.cwd(), terminal: process.env.HC_TERMINAL_ID });
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === "quit") { await dispose(); process.exit(0); }
    log({ unexpectedInput: line });
  }
}
""")
    fake.chmod(0o700)
    (bin_dir / "opencode").symlink_to(fake)


def main(root):
    viewer, host = [environment(root, name) for name in ("viewer", "host")]
    install(host)
    home = Path(host["HOME"])
    parent = home / "cart"
    child = home / "cart--receipt"
    call(host, "git", "init", "-b", "cart", str(parent))
    call(host, "git", "-C", str(parent), "-c", "user.name=Test", "-c", "user.email=t@example.invalid",
         "commit", "--allow-empty", "-m", "Local")
    (Path(host["HERDR_APP_HOME"]) / "herdr-project.json").write_text(json.dumps({
        "tabs": ["shell"], "setup": {"script": "setup.sh"},
    }))
    (Path(host["HERDR_APP_HOME"]) / "setup.sh").write_text(
        'if [[ $PWD == *--receipt && ! -f "$HOME/retry" ]]; then touch "$HOME/failure"; exit 1; fi\n')

    def ui(*args):
        return app(viewer, *args)

    def space(folder):
        return next((s for s in ui("ls")["spaces"] if s["folder"] == str(folder)), {})

    def tabs(folder):
        return [t["name"] for t in space(folder).get("tabs", [])]

    def document():
        return json.loads(call(host, "node", str(HELPER), "{}"))["value"] or {}

    def events():
        path = home / "events"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def prompts():
        return [e for e in events() if "prompt" in e]

    def delegate(task, session="ses_parent", cwd=parent):
        return subprocess.run([str(home / ".scripts/herdr-app-child-worktree"), "delegate"], cwd=cwd,
                              env={**host, "OPENCODE_SESSION_ID": session}, input=json.dumps(task),
                              timeout=10, capture_output=True, text=True)

    display = subprocess.Popen(["Xvfb", "-displayfd", "1", "-screen", "0", "1200x800x24", "-nolisten", "tcp"],
                               stdout=subprocess.PIPE, text=True)
    viewer["DISPLAY"] = ":" + display.stdout.readline().strip()
    process = server = None
    provider = ThreadingHTTPServer(("127.0.0.1", 0), PermissionRequest)
    provider.requests = []
    threading.Thread(target=provider.serve_forever, daemon=True).start()
    try:
        config = Path(host["XDG_CONFIG_HOME"]) / "opencode"
        config.mkdir()
        variants = [{"id": level, "body": {"reasoning_effort": level}} for level in ("medium", "high", "xhigh")]
        (config / "opencode.jsonc").write_text(json.dumps({
            "default_agent": "plan",
            "agents": {"build": {"model": "fixture/other#xhigh"}, "reviewer": {"mode": "primary"}},
            "model": "fixture/other#xhigh", "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}],
            "providers": {key: {
                "name": key, "env": ["TEST_KEY"], "package": "@opencode/ai/providers/openai-compatible",
                "settings": {"baseURL": f"http://127.0.0.1:{provider.server_port}/v1"},
                "models": {name: {"name": name, "variants": variants}},
            } for key, name in (("fixture", "other"), ("project", "test"))},
        }))
        binary, password = shutil.which("opencode"), secrets.token_urlsafe(32)
        server = subprocess.Popen([binary, "serve", "--hostname", "127.0.0.1", "--port", "0"],
                                  env={**host, "TEST_KEY": "fixture", "OPENCODE_PASSWORD": password}, cwd=home,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        assert select.select([server.stdout], [], [], 10)[0]
        url = re.search(r"http://127\.0\.0\.1:\d+", server.stdout.readline()).group()
        (home / "server").write_text(json.dumps(dict(binary=binary, url=url, password=password)))
        policy = [{"action": "shell", "resource": "*", "effect": "ask"},
                  {"action": "edit", "resource": "*", "effect": "deny"}]
        model = dict(providerID="project", id="test", variant="medium")
        source_session = dict(id="ses_parent", agent="build", model=model, permissions=policy,
                              location=dict(directory=str(parent)))
        call({**host, "OPENCODE_PASSWORD": password}, binary, "--server", url, "api", "post", "/api/session",
             "--data", json.dumps(source_session))

        def session_info(session):
            return json.loads(call(host, "opencode", "api", "get", f"/api/session/{session}"))["data"]

        def change_reasoning(session, variant):
            call({**host, "OPENCODE_PASSWORD": password}, binary, "--server", url, "api", "post",
                 f"/api/session/{session}/model", "--data", json.dumps({"model": {**model, "variant": variant}}))

        def permissions(session):
            return json.loads(call(host, "opencode", "api", "get", f"/api/session/{session}/permission"))["data"]

        via = shlex.join(["env", "-i", *[f"{k}={v}" for k, v in host.items()], "/bin/sh", "-c"])
        call(viewer, "hc", "machine", "add", "--via", via, "--name", "desk", "--session", "host")
        with (root / "log").open("w") as log:
            process = subprocess.Popen(["herdr-app"], env=viewer, stdout=log, stderr=log)
            window = call(viewer, "xdotool", "search", "--sync", "--pid", str(process.pid)).splitlines()[0]
            call(viewer, "xdotool", "windowfocus", window)
            ui("do", "layout.switch", "--name", "pbogut")
            project = {"folder": str(parent), "machine": "desk", "label": "Cart"}
            ui("do", "pbogut-tabs.project@" + quote(json.dumps(project), safe=""))
            wait(lambda: tabs(parent) == ["shell"], "Parent is ready")
            source = space(parent)["id"]
            ui("do", "tab.new", json.dumps({"space": source, "folder": str(parent), "name": "parent",
                                            "argv": ["exec", "opencode", "--session", "ses_parent"]}))
            terminal = wait(lambda: events() and events()[0]["terminal"], "Parent TUI started")
            wait(lambda: json.loads(call(host, "hc", "get", terminal, "--json"))["labels"].get("pbogut.oc.session"),
                 "Source session has a live terminal")
            ui("do", "space.new", "--folder", viewer["HOME"], "--machine", "")
            focus = wait(lambda: space(viewer["HOME"]).get("id"), "Focus moved to an unrelated project")
            task = dict(name="receipt", head=call(host, "git", "-C", str(parent), "rev-parse", "HEAD"),
                        parentBranch="cart", purpose="Tax breakdown", task="Render $tax; `echo` 'quoted'",
                        context="Check discounts")
            assert delegate(task, "ses_other").returncode
            assert delegate({**task, "head": "0"*40}).returncode
            for override in ({"agent": "missing"}, {"model": "fixture/missing"}, {"variant": "missing"}):
                assert delegate({**task, **override}).returncode
            assert not document().get("pendingForks")
            empty = {k: v for k, v in task.items() if k not in ("task", "context")}
            empty.update(name="empty", purpose="Explore taxes")
            assert delegate(empty).returncode == 0
            wait(lambda: tabs(home / "cart--empty") == ["shell"], "Unassigned child opens without a prompt")
            assert ui("status")["space"] == focus and not prompts()
            assert json.loads(delegate(empty).stdout)["state"] == "created"
            with ThreadPoolExecutor(max_workers=2) as pool:
                reply, duplicate = pool.map(delegate, (task, task))
            assert reply.returncode == duplicate.returncode == 0, (reply.stderr, duplicate.stderr)
            request = json.loads(reply.stdout)
            assert json.loads(duplicate.stdout)["id"] == request["id"]
            assert json.loads(delegate(task).stdout)["id"] == request["id"]
            assignments = Path(host["XDG_STATE_HOME"]) / "herdr-app/assignments"
            assert [path.name for path in assignments.iterdir()] == [request["id"]]
            assert delegate({**task, "task": "Different work"}).returncode
            assert delegate({**task, "variant": "high"}).returncode
            wait((home / "failure").exists, "Setup failed on the remote checkout")
            assert "setup" in tabs(child) and not prompts() and ui("status")["space"] == focus
            setup = next(t for t in space(child)["tabs"] if t["name"] == "setup")["terminals"][0]["terminal"]
            wait(lambda: json.loads(call(viewer, "hc", "get", setup, "--json"))["labels"].get("pbogut.setup.state")
                 == "failed", "Core has reported the failed setup")
            assert task["task"] not in json.dumps(document())
            # Changing the parent after delegation must not change the queued assignment or its retries.
            change_reasoning("ses_parent", "xhigh")
            assert json.loads(delegate(task).stdout)["id"] == request["id"]
            (home / "retry").touch()
            (home / "drop").touch()
            ui("do", "space.select", "--id", space(child)["id"])
            wait(lambda: space(child)["active"], "Select the failed child")
            ui("do", "pbogut-tabs.reload-project")
            wait(lambda: prompts(), "Child TUI receives the task after setup")
            visible = events()[1]
            assert visible["cwd"] == str(child) and visible["visible"] == prompts()[0]["prompt"]["sessionID"]
            assert all(task[k] in prompts()[0]["prompt"]["text"] for k in ("task", "purpose", "context"))
            pending = wait(lambda: permissions(visible["visible"]), "Permission prompt remains with the child")
            assert pending[0]["action"] == "shell" and pending[0]["resources"] == ["touch marker"]
            session = session_info(visible["visible"])
            assert session["permissions"] == policy and session["agent"] == "build"
            assert session.get("model") == model, session.get("model")
            assert ("test", "medium") in provider.requests, provider.requests
            wait(lambda: document()["forks"][request["id"]]["assignment"]["state"] == "failed",
                 "A lost reply is visible and recoverable")
            assert {"shell", "oc-task"} <= set(tabs(child))
            (home / "drop").unlink()
            # Recover a lost reply even if the user has since changed the child's model.
            change_reasoning(visible["visible"], "xhigh")
            call(host, "hc", "send", visible["terminal"], "quit")
            wait(lambda: "oc-task" not in tabs(child), "Interrupted session closed")
            ui("do", "pbogut-tabs.new-child-worktree@" + source)
            wait(lambda: "pbogut-projects" in ui("status")["overlays"], "Recover assignment")
            call(viewer, "xdotool", "type", "receipt")
            call(viewer, "xdotool", "key", "Return")
            wait(lambda: document()["forks"][request["id"]]["assignment"]["state"] == "sent", "Delivery reconciled")
            assert events()[-1]["visible"] == visible["visible"] and len(prompts()) == 1
            assert session_info(visible["visible"])["model"]["variant"] == "xhigh"
            assert not list((Path(host["XDG_STATE_HOME"]) / "herdr-app/assignments").iterdir())
            assert json.loads(delegate(task).stdout)["state"] == "sent"
            target = space(child)["id"]
            ui("do", "space.select", "--id", focus)
            (child / "local-note").write_text("untracked")
            ui("do", "pbogut-tabs.child-compare@" + target)
            compare = wait(lambda: next((t for t in space(child)["tabs"] if t["name"] == "Compare with parent"),
                                        None), "Open the comparison in the specified child")
            pager = compare["terminals"][0]["terminal"]
            wait(lambda: "local-note" in call(viewer, "hc", "read", pager), "Comparison includes untracked files")
            assert ui("status")["space"] == focus
            ui("do", "tab.close", "--id", compare["id"])
            (child / "local-note").unlink()
            for _ in range(2):
                ui("do", "pbogut-tabs.child-update@" + target)
            wait(lambda: len(prompts()) == 2, "Open a fresh integration tab")
            assert "Update from parent" in prompts()[1]["prompt"]["text"]
            assert prompts()[1]["cwd"] == str(child) and ui("status")["space"] == focus
            assert prompts()[1]["prompt"]["sessionID"] != visible["visible"]
            assert session_info(prompts()[1]["prompt"]["sessionID"]).get("agent") == "build"
            assert len([e for e in events() if "visible" in e]) == 4
            assert permissions(visible["visible"]) == pending and not (child / "marker").exists()
            ui("do", "space.select", "--id", target)
            ui("do", "pbogut-tabs.suspend")
            wait(lambda: "pbogut-spaces" in ui("status")["overlays"], "Confirm suspension")
            call(viewer, "xdotool", "key", "c")
            wait(lambda: tabs(child) == ["Suspended"], "The child was suspended")
            ui("do", "pbogut-tabs.wake")
            wait(lambda: len([e for e in events() if "visible" in e]) == 6, "Both child sessions reattach")
            assert {e["visible"] for e in events()[-2:]} == {p["prompt"]["sessionID"] for p in prompts()}
            assert len(prompts()) == 2 and permissions(visible["visible"]) == pending
            # The user typed in the new conversation before the handoff.
            # Leave their inbox alone and recover into a fresh session.
            (home / "occupy").touch()
            override = {**task, "name": "other", "agent": "reviewer", "model": "fixture/other"}
            occupied = json.loads(delegate(override).stdout)
            other = Path(occupied["folder"])
            wait(lambda: document().get("forks", {}).get(occupied["id"], {}).get("assignment", {}).get("state")
                 == "occupied", "The handoff stopped for an unrelated message")
            first = events()[-1]
            assert first["cwd"] == str(other) and len(prompts()) == 2 and space(child)["active"]
            (home / "occupy").unlink()
            call(host, "hc", "send", first["terminal"], "quit")
            wait(lambda: "oc-task" not in tabs(other), "Free the unrelated tab")
            reopen = {**project, "folder": str(other), "label": "Other"}
            ui("do", "pbogut-tabs.project@" + quote(json.dumps(reopen), safe=""))
            wait(lambda: len(prompts()) == 3, "Retry creates a clean conversation")
            assert prompts()[-1]["prompt"]["sessionID"] != first["visible"]
            replacement = session_info(prompts()[-1]["prompt"]["sessionID"])
            assert replacement["agent"] == "reviewer" and replacement["permissions"] == policy
            assert replacement["model"] == dict(providerID="fixture", id="other", variant="xhigh")
            inbox = json.loads(call(host, "opencode", "api", "get", f"/api/session/{first['visible']}/inbox"))["data"]
            assert [item["payload"]["text"] for item in inbox] == ["Unrelated conversation"]
            # Delegate twice more from the actual child sessions, after waking
            # the first one. No ancestor session should receive another prompt.
            origin = visible["visible"]
            source = child
            for name in ("round", "cents"):
                nested = {**task, "name": name, "parentBranch": source.name, "task": f"Implement {name}"}
                if name == "round":
                    nested["variant"] = "high"
                else:
                    (home / "implicit").write_text("idle")
                    assert delegate(nested, origin, source).returncode
                    (home / "implicit").write_text("running")
                before = len(provider.requests)
                reply = delegate(nested, origin, source)
                (home / "implicit").unlink(missing_ok=True)
                assert reply.returncode == 0, reply.stderr
                saved = json.loads(reply.stdout)
                target = home / f"{source.name}--{name}"
                assert saved["folder"] == str(target) and saved["baseCommit"] == task["head"]
                wait(lambda: document().get("forks", {}).get(saved["id"], {}).get("assignment", {}).get("state")
                     == "sent", f"Nested {name} assignment delivered")
                record = document()["forks"][saved["id"]]
                assert record["parentSpace"] == space(source)["id"].split("/")[-1]
                assert record["parentBranch"] == source.name and record["parentFolder"] == str(source)
                assert record["assignment"]["source"] == origin
                assert space(target)["machine"] == "desk" and space(other)["active"]
                assert {"shell", "oc-task"} <= set(tabs(target))
                assert json.loads(delegate(nested, origin, source).stdout)["id"] == saved["id"]
                assert delegate({**task, "name": target.name.removeprefix("cart--")}).returncode
                origin = record["assignment"]["session"]
                assert prompts()[-1]["cwd"] == str(target) and prompts()[-1]["prompt"]["sessionID"] == origin
                assert nested["task"] in prompts()[-1]["prompt"]["text"]
                session = session_info(origin)
                assert session["agent"] == "build" and session["model"] == {**model, "variant": "high"}
                wait(lambda: ("test", "high") in provider.requests[before:], f"Provider used high for {name}")
                source = target
            helper = str(home / ".scripts/herdr-app-child-worktree")
            def invoke(action, **request):
                return json.loads(subprocess.check_output([helper, action, json.dumps(request)], cwd=source,
                                                          env=host, text=True, timeout=10))

            invoke("archive")
            blocked = {**task, "parentBranch": source.name, "name": "blocked"}
            assert "Reopen" in delegate(blocked, origin, source).stderr
            invoke("reopen")
            call(host, "git", "-C", str(source), "-c", "user.name=Test", "-c", "user.email=t@example.invalid",
                 "commit", "--allow-empty", "-m", "Unpushed work")
            op = invoke("update")
            assert op["state"] == "needs-verification"
            assert "pending update" in delegate({**blocked, "head": op["childTip"]}, origin, source).stderr
            assert not document().get("pendingForks") and len(prompts()) == 5
            assert not (home / f"{source.name}--blocked").exists()
            # A confirmed roll-up and a resumed update both need Build even with Plan as the default.
            for action, folder, expected in [("roll-up", home / "cart--empty", "Roll up to parent"),
                                             ("resume", source, f"Resume only operation {op['id']}")]:
                count = len(prompts())
                ui("do", f"pbogut-tabs.child-{action}@" + space(folder)["id"])
                if action == "roll-up":
                    wait(lambda: "confirm" in ui("status")["overlays"], "Confirm roll-up to parent")
                    call(viewer, "xdotool", "key", "Return")
                wait(lambda: len(prompts()) == count + 1, f"Deliver {action} to the integration tab")
                sent = prompts()[-1]
                assert sent["cwd"] == str(folder) and expected in sent["prompt"]["text"]
                assert session_info(sent["prompt"]["sessionID"]).get("agent") == "build"
            # A second terminal requests a child after the integration tab
            # opens, while the helper checks whether its inbox is empty.
            other_session = document()["forks"][occupied["id"]]["assignment"]["session"]
            (home / "delegate-during-handoff").write_text(json.dumps({
                "source": other_session, "request": {**empty, "name": "new", "parentBranch": other.name},
            }))
            ui("do", "pbogut-tabs.child-update@" + space(other)["id"])
            wait(lambda: tabs(home / f"{other.name}--new") == ["shell"], "Another terminal created a child")
            wait(lambda: document()["forks"][occupied["id"]].get("integration", {}).get("state")
                 in ("failed", "sent"), "Handoff finished")
            assert document()["forks"][occupied["id"]]["integration"]["state"] == "failed"
            assert len(prompts()) == 7
            assert not any("unexpectedInput" in e for e in events())
            assert not ui("status")["errors"]
            print("PASS: nested delegation, agent and model overrides, reasoning, collisions, guards, recovery and permissions.")
    except Exception:
        print((root / "log").read_text()[-1500:])
        print(ui("status"), events(), tabs(child))
        for tab in space(child).get("tabs", []):
            if tab["name"] == "setup":
                print(call(viewer, "hc", "read", tab["terminals"][0]["terminal"]))
        raise
    finally:
        if server and server.poll() is None:
            server.terminate()
            server.wait(timeout=10)
        provider.shutdown()
        provider.server_close()
        if process and process.poll() is None:
            process.terminate()
            process.wait(timeout=10)
        for env in (viewer, host):
            subprocess.run(["hc", "server", "stop"], env=env, timeout=10, stdout=subprocess.DEVNULL)
        display.terminate()
        display.wait(timeout=5)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="child-handoff-", dir="/tmp/pbogut/opencode") as tmp:
        main(Path(tmp))
