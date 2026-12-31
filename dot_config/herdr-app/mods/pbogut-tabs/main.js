import { View, div } from "gpui-kit";
import {
  appHome,
  checking,
  exec,
  home,
  machines,
  nextCommand,
  notify,
  openOverlay,
  panes,
  readTextFile,
  run,
  setShared,
  shared,
  spaces,
  terminals,
} from "herdr";
import { commandFor, compareTabs, roleOf } from "./roles.js";
import {
  PROJECT_SPACES,
  isProject,
  folderKey,
  loadProjectConfig,
  machinePaths,
} from "./project.js";
import ProjectClose from "./close.js";
import ProjectTasks from "./tasks.js";
import ProjectActivity from "./activity.js";
import ProjectDocuments from "./documents.js";
import Pocket, { PocketError } from "./pocket.js";
import {
  acceptAssignment, attachWorktree, childAction, childSession, goToParent, handleFork, unlinkedProjects, verifyParent,
} from "./forks.js";
import { idleEditors } from "./idle.js";
import Suspension from "./suspend.js";
import { KEEP_AWAKE, confirmSnooze, snoozeKey, suspended, tabPlan, unsnooze, wake } from "./snooze-state.js";

const HOUR = 60 * 60 * 1000;

export default class NamedTabs extends View {
  init(_props, cx) {
    this.queue = [];
    this.delayedProjects = new Set();
    this.setups = new Map();
    this.setupSerial = 0;
    this.closer = new ProjectClose();
    this.tasks = new ProjectTasks();
    if (checking()) return;
    this.activity = new ProjectActivity();
    this.checkedStartup = new Set();
    this.linkedMachines = new Set();
    this.linking = new Set();
    this.assignments = new Set();
    this.documents = new ProjectDocuments(this.activity);
    this.suspension = new Suspension(this.documents, this.activity);
    this.pocket = new Pocket(this, cx);
    this.documents.update(cx);
    this.documents.watch(cx);
    this.syncTabs();
    this.hourly = cx.timer.every(HOUR, (cx) => this.checkIdle(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "documents" || command.startsWith("documents@")) {
          this.documents.changed(command);
          this.documents.update(cx);
          continue;
        }
        if (command === "suspend" || command === "wake" || command === "unsnooze") {
          const space = spaces().find((s) => s.active);
          if (!space) continue;
          if (command === "suspend") {
            if (suspended()[space.id]) notify({ title: "This space is already suspended", level: "info" });
            else confirmSnooze(space);
          } else if (command === "unsnooze") {
            if (!unsnooze(snoozeKey(space)))
              notify({ title: "This space isn't snoozed", level: "info" });
          } else if (!wake(space.id)) notify({ title: "This space is already awake", level: "info" });
          continue;
        }
        if (command.startsWith("suspend@") || command.startsWith("restore@")) {
          try {
            const request = command.startsWith("suspend@")
              ? JSON.parse(decodeURIComponent(command.slice(8))) : null;
            const id = request ? request.id : command.slice(8);
            const space = spaces().find((s) => s.id === id);
            if (!space) continue;
            this.checkHooks(space);
            this.suspension.start(id, request, cx);
          } catch (error) {
            notify({ title: "Could not change snooze", body: String(error.message ?? error), level: "error" });
          }
          continue;
        }
        if (command === "last" || command === "last-oc") {
          const recent = this.syncTabs();
          if (!recent) continue;
          let id = recent[1];
          if (command === "last-oc") {
            const openCodeTabs = new Set(
              panes().filter((pane) => pane.program?.key === "opencode").map((pane) => pane.tab),
            );
            id = recent.find((id) => openCodeTabs.has(id));
          }
          if (id && id !== recent[0]) run("tab.select", { id });
          continue;
        }
        if (/^child-(compare|update|roll-up|roll-up-all|resume|abort|archive|reopen)(@|$)/.test(command)) {
          const target = command.split("@")[1];
          const child = spaces().find(s => target === undefined ? s.active : s.id === target);
          cx.spawn(async () => {
            try {
              const result = await childAction(command, child, this.documents, s =>
                !this.setups.has(s.id) && !this.closer.busy(s.id) && !suspended()[s.id] &&
                !this.suspension.busy.has(s.id) && !this.documents.busy(s) &&
                !this.closer.hook(s, "setup", "running") && !this.closer.hook(s, "setup", "failed"));
              if (result) notify({ title: `Child worktree: ${result.state}`, level: "info" });
            } catch (error) {
              notify({ title: "Child worktree", body: String(error.message ?? error), level: "error" });
            }
          });
          continue;
        }
        if (command === "go-to-parent" || command.startsWith("go-to-parent@")) {
          const target = command.split("@")[1];
          const child = spaces().find(s => target === undefined ? s.active : s.id === target);
          cx.spawn(async () => {
            try {
              await goToParent(child, this.documents);
            } catch (error) {
              notify({ title: "Could not open parent worktree", body: String(error.message ?? error), level: "error" });
            }
          });
          continue;
        }
        if (command === "new-project") {
          openOverlay({
            mod: "pbogut-projects", kind: "dialog", width: 540, props: { newProject: true },
          });
          continue;
        }
        if (command === "new-child-worktree" || command === "new-sibling-worktree" ||
            command.startsWith("new-child-worktree@") || command.startsWith("create-child-worktree@")) {
          cx.spawn(async () => {
            try {
              await handleFork(command, this.documents);
            } catch (error) {
              const title = command === "new-sibling-worktree"
                ? "Could not create sibling" : "Could not create child worktree";
              notify({ title, body: String(error.message ?? error), level: "error" });
            }
          });
          continue;
        }
        if (command === "tasks" || command.startsWith("task@")) {
          if (this.asleep(spaces().find((space) => space.active)?.id)) continue;
          cx.spawn(async () => {
            try {
              await this.tasks.handle(command);
            } catch (error) {
              notify({
                title: "Could not run project task",
                body: String(error.message ?? error),
                level: "error",
              });
            }
          });
          continue;
        }
        if (command === "reload-project" || command.startsWith("project@")) {
          try {
            const reload = command === "reload-project";
            const project = reload
              ? spaces().find((space) => space.active)
              : JSON.parse(decodeURIComponent(command.slice(8)));
            if (reload || project?.id) {
              if (!isProject(project, shared(PROJECT_SPACES))) {
                if (reload)
                  notify({
                    title: "Could not reload project config",
                    body: "The active space is not a project.",
                    level: "info",
                  });
                continue;
              }
            }
            if (!project?.folder?.startsWith("/")) {
              if (reload)
                notify({
                  title: "Could not reload project config",
                  body: "The active space has no project folder.",
                  level: "error",
                });
              continue;
            }
            this.queueProject({ project, reload }, cx);
          } catch (error) {
            notify({
              title: "Could not open project",
              body: String(error.message ?? error),
              level: "error",
            });
          }
          continue;
        }
        const [name, target, extra] = command.split("@");
        if (name === "remove-worktree" || (name === "close-project" && (extra === undefined || extra === "confirmed"))) {
          const space = spaces().find((space) =>
            target === undefined ? space.active : space.id === target,
          );
          if (space && !this.suspension.busy.has(space.id))
            this.closer.close(space, this.setups.has(space.id), cx, name, extra);
          continue;
        }
        const role = roleOf(name);
        if (!role || extra !== undefined) continue;
        const space = target === undefined ? spaces().find((space) => space.active)?.id : target;
        if (!space || this.asleep(space)) continue;
        this.queueTab({ role, space, explicit: target !== undefined }, cx);
      }
    });
  }

  checkHooks(space) {
    if (this.setups.has(space.id) || this.closer.busy(space.id) ||
        this.closer.hook(space, "setup", "running") || this.closer.hook(space, "teardown", "running"))
      throw new PocketError("Wait for project setup or teardown to finish.");
  }

  queueTab(request, cx) {
    const queued = [this.pending, ...this.queue].find(next =>
      !next?.layout && next?.space === request.space && next.role === request.role);
    if (!queued) this.queue.push(request);
    // A desktop shortcut can still focus a tab Pocket has started opening.
    else if (queued.background && !request.background) Object.assign(queued, request, { background: false });
    this.drain(cx);
    if (request.error) throw request.error;
  }

  queueProject(request, cx) {
    const { project } = request;
    const queued = [this.pending, ...this.queue, ...this.delayedProjects].find(next =>
      next?.project && (next.project.machine ?? null) === (project.machine ?? null) &&
      folderKey(next.project.folder) === folderKey(project.folder));
    if (!queued) this.queue.push(request);
    else if (project.openCode) queued.project.openCode = true;
    this.drain(cx);
    return queued ?? request;
  }

  openPocketChild(project, cx) {
    return new Promise((resolve, reject) => {
      const request = { project, pocket: true, resolve, reject };
      const queued = this.queueProject(request, cx);
      // Another launch can hold the queue while waiting for a remote layout.
      if (queued !== request || this.pending !== request) {
        queued.pocket = true;
        resolve(queued.created);
      }
    });
  }

  // The target may reconnect while waiting for the queue, config, layout or setup check.
  pocketChildReady(request, space) {
    if (!request.pocket) return true;
    const machine = request.project.machine ?? null;
    const ready = this.documents.ready(machine) &&
      machines().some(m => m.name === machine && m.layout === "ready");
    if (ready && (!space || (!suspended()[space.id] && !this.suspension.busy.has(space.id) &&
        !this.documents.busy(space) && !this.closer.busy(space.id) && !this.closer.hook(space, "teardown", "running"))))
      return true;
    const message = ready ? "Wake the child and wait for it to be available." : "The child machine is unavailable.";
    request.reject?.(new PocketError(message));
    notify({ title: "Could not open child", body: message, level: "error" });
    return false;
  }

  close() {
    this.pocket?.close();
    this.hourly?.cancel();
    this.activity?.leave(Date.now());
    this.activity?.save();
    return this.documents?.close();
  }

  checkIdle(cx, only) {
    const live = spaces();
    if (!live.some(s => s.active)) return;
    for (const space of live) {
      if (only && !only.has(space.machine ?? null)) continue;
      const { id } = space;
      if (space.active || this.suspension.busy.has(id) || this.documents.busy(space) || !space.tabs.length ||
          !this.documents.ready(space.machine)) continue;
      const key = snoozeKey(space);
      const check = (current, placeholder) => {
        const last = this.activity.records[id]?.lastUsed;
        const saved = suspended()[id];
        if (!Number.isFinite(last) || Date.now() - last < 24 * HOUR ||
            this.activity.visit?.id === id || !isProject(current, shared(PROJECT_SPACES)) ||
            (saved && saved.tab !== placeholder) ||
            snoozeKey(current) !== key || shared(KEEP_AWAKE)?.[key] ||
            this.setups.has(id) || this.closer.busy(id) || this.pending?.space === id)
          return null;
        return idleEditors(current, new Set(this.tasks.starting.values()), placeholder);
      };
      const editors = check(space);
      if (!editors) continue;
      this.suspension.start(id, { key, tabs: tabPlan(space) }, cx, {
        editors,
        valid(current, placeholder) {
          return !this.cancelled && check(current, placeholder)?.every(t => editors.includes(t));
        },
      });
    }
  }

  asleep(id) {
    if (!suspended()[id] && !this.suspension.busy.has(id)) return false;
    notify({ title: "Wake the space before opening tabs", level: "info" });
    return true;
  }

  async parentReady(request, cx) {
    try {
      await verifyParent(request.project ?? request.layout.parent, request.paths, this.documents);
      return this.pending === request;
    } catch (error) {
      if (this.pending !== request) return false;
      this.pending = null;
      if (request.layout) this.queue = this.queue.filter(next => next.layout !== request.layout);
      notify({ title: "Could not open parent worktree", body: String(error.message ?? error), level: "error" });
      this.drain(cx);
      return false;
    }
  }

  openProject(request, cx) {
    cx.spawn(async (cx) => {
      const project = request.project;
      if (
        project.id &&
        !spaces().some(
          (space) => space.id === project.id && isProject(space, shared(PROJECT_SPACES)),
        )
      ) {
        this.pending = null;
        this.drain(cx);
        return;
      }
      try {
        request.paths = await machinePaths(project.machine, exec, {
          home: home(),
          appHome: appHome(),
        });
        request.config = await loadProjectConfig(
          project.folder,
          exec,
          readTextFile,
          `${request.paths.appHome}/herdr-project.json`,
          project.machine,
        );
      } catch (error) {
        request.failed = true;
        request.reject?.(new PocketError("Could not load the child project configuration. Check Herdr for details."));
        request.config = { tabs: [] };
        notify({
          title: "Could not load project configuration",
          body: String(error.message ?? error),
          level: "error",
        });
      }
      if (project.parentOf && !(await this.parentReady(request, cx))) return;
      if (this.pending !== request) return;
      const existing = spaces().find(
        (space) =>
          isProject(space, shared(PROJECT_SPACES)) &&
          (project.id
            ? space.id === project.id
            : (space.machine ?? null) === (project.machine ?? null) &&
              folderKey(space.folder) === folderKey(project.folder)),
      );
      if (!this.pocketChildReady(request, existing)) {
        this.pending = null;
        this.drain(cx);
        return;
      }
      if (existing) {
        this.linkWorktree(existing, cx, request.paths);
        if (!request.reload && !project.background) run("space.select", { id: existing.id });
        request.resolve?.(existing.id);
        // Selecting a sleeping project must not start setup or fill default tabs.
        if (project.parentOf || request.failed || suspended()[existing.id] || this.suspension.busy.has(existing.id)) {
          this.pending = null;
          this.drain(cx);
        } else this.projectReady(request, existing, false, cx);
      } else if (project.id) {
        this.pending = null;
        this.drain(cx);
      } else {
        try {
          // run() returns no ID. Use the app's response so another space created
          // in the same directory cannot accidentally receive the project marker.
          const result = await exec("env", [
            `HERDR_APP_HOME=${appHome()}`,
            "herdr-app",
            "do",
            "space.new",
            JSON.stringify({
              name: project.label,
              folder: project.folder,
              machine: project.machine ?? "",
              ...(project.background ? { focus: false } : {}),
            }),
          ]);
          if (result.code !== 0)
            throw new Error(
              result.stderr?.trim() ||
                result.stdout?.trim() ||
                "Could not create the project space.",
            );
          const { space } = JSON.parse(result.stdout);
          if (typeof space !== "string" || !space)
            throw new Error("Space creation returned no space ID.");
          if (this.pending !== request) return;
          request.created = space;
          request.resolve?.(space);
          this.timeout(request, project.label || project.folder, cx);
          cx.notify();
        } catch (error) {
          this.pending = null;
          request.reject?.(new PocketError("Herdr could not create the child space. Check Herdr for details."));
          const body = String(error.message ?? error);
          if (project.createdByGit) {
            openOverlay({
              mod: "confirm", kind: "dialog", width: 560,
              props: {
                title: "Retry opening the new project?",
                detail: `Git created the checkout on ${project.machine ?? "this computer"} at ${project.folder}.\n${body}`,
                command: { name: `pbogut-tabs.project@${encodeURIComponent(JSON.stringify(project))}` },
              },
            });
          } else {
            notify({ title: "Could not open project", body, level: "error" });
          }
          this.drain(cx);
        }
      }
    });
  }

  linkWorktree(space, cx, paths) {
    if (this.linking.has(space.id)) return;
    this.linking.add(space.id);
    cx.spawn(async cx => {
      try {
        // space.new and the two Core documents can be delivered in any order.
        // Back off until they agree, the space closes or the machine drops.
        let delay = 100;
        while (await attachWorktree(space, paths, this.documents) === "retry") {
          await cx.sleep(delay);
          if (this.documents.closed || !this.documents.ready(space.machine ?? null) ||
              !spaces().some(s => s.id === space.id && isProject(s, shared(PROJECT_SPACES)))) break;
          delay = Math.min(15000, delay * 2);
        }
      } catch (error) {
        notify({ title: "Could not link worktree", body: String(error.message ?? error), level: "error" });
      } finally {
        this.linking.delete(space.id);
      }
    });
  }

  // space.new can return long before the layout arrives. Verify the parent
  // after it appears, just before marking it and starting the project.
  openedProject(request, cx) {
    const current = () => spaces().find(space => space.id === request.created &&
      (space.machine ?? null) === (request.project.machine ?? null) &&
      folderKey(space.folder) === folderKey(request.project.folder));
    const space = current();
    if (!space) return;
    this.delayedProjects.delete(request);
    if (!request.project.parentOf) return this.projectReady(request, space, true, cx);
    request.loading = true;
    cx.spawn(async cx => {
      if (!(await this.parentReady(request, cx))) return;
      const live = current();
      if (live) this.projectReady(request, live, true, cx);
      else {
        this.pending = null;
        this.drain(cx);
      }
    });
  }

  projectReady(request, space, created, cx) {
    if (this.pending === request) this.pending = null;
    if (created) {
      // Remember the exact name sent to space.new, including external launcher aliases.
      setShared("pbogut.projects.names", {
        ...(shared("pbogut.projects.names") ?? {}),
        [space.id]: request.project.label ?? "",
      });
      setShared(PROJECT_SPACES, { ...(shared(PROJECT_SPACES) ?? {}), [space.id]: true });
      this.linkWorktree(space, cx, request.paths);
    }
    if (!isProject(space, shared(PROJECT_SPACES))) {
      this.drain(cx);
      return;
    }
    if (!this.pocketChildReady(request, space) || this.closer.busy(space.id)) {
      this.drain(cx);
      return;
    }
    if (!("initial" in request)) request.initial = created ? space.tabs[0]?.id : null;
    if (!request.failed && request.config.setup && !request.setupDone) {
      this.startSetup(request, space, cx);
      this.drain(cx);
      return;
    }
    const assigned = request.project.assignment || Object.entries(shared("pbogut.projects.forks") ?? {})
      .find(([key, f]) => key === (space.machine ? `${space.machine}/${f.id}` : f.id) &&
        !f.archived && f.folder === folderKey(space.folder) && f.assignment?.task && f.assignment.state !== "sent")?.[1].id;
    if (!request.failed && assigned) {
      cx.spawn(async cx => {
        try {
          // Wait for the marked space to reach the owning Core before launch.
          while (await attachWorktree(space, request.paths, this.documents) === "retry") {
            if (this.documents.closed || !spaces().some(s => s.id === space.id)) return;
            await cx.sleep(250);
          }
          const value = await this.documents.sync(space.machine ?? null);
          const record = value.forks?.[assigned];
          if (record?.archived || !record?.assignment?.task || record.folder !== folderKey(space.folder) || record.assignment.state === "sent" ||
              suspended()[space.id] || this.closer.busy(space.id) || !spaces().some(s => s.id === space.id)) return;
          childSession(space, request.paths, record, "assignment", false);
        } catch (error) {
          notify({ title: "Could not open the child session", body: String(error.message ?? error), level: "error" });
        }
      });
    }
    const { config } = request;
    if (!request.failed && request.project.openCode && !config.tabs.includes("oc-1"))
      config.tabs.push("oc-1");
    if (!request.failed)
      run(
        `pbogut-spaces.reload@${encodeURIComponent(
          JSON.stringify({
            folder: space.folder,
            machine: space.machine ?? null,
          }),
        )}`,
      );
    this.sortTabs(space);
    const layout = { initial: config.tabs.length ? request.initial : null, background: request.project.background };
    if (request.project.parentOf) layout.parent = request.project;
    this.queue.unshift(
      ...config.tabs.map((role, index) => ({
        space: space.id,
        role,
        layout,
        config,
        paths: request.paths,
        last: index === config.tabs.length - 1,
      })),
    );
    this.drain(cx);
  }

  startSetup(request, space, cx) {
    const previous = this.setups.get(space.id);
    if (previous) {
      // The failed terminal can print its retry instructions before the
      // remote status label reaches this window.
      if (previous.request.project.assignment) previous.retry = request;
      if (request.project.openCode) previous.request.project.openCode = true;
      if (previous.tab && space.active && !request.reload && !request.project.background)
        run("tab.select", { id: previous.tab });
      return;
    }
    const setup = request.config.setup;
    const job = {
      request,
      space: space.id,
      token: `${space.id}:${Date.now()}:${++this.setupSerial}`,
      previousTab: space.tabs.find((tab) => tab.active)?.id,
    };
    job.args = [
      `${request.paths.appHome}/mods/pbogut-tabs/setup.sh`,
      "check",
      request.paths.appHome,
      setup.directory,
      setup.script,
      job.token,
    ];
    this.setups.set(space.id, job);
    cx.spawn(async (cx) => {
      try {
        const result = await exec("bash", job.args, {
          cwd: space.folder,
          on: space.machine ?? null,
        });
        if (request.project.parentOf) await verifyParent(request.project, request.paths, this.documents);
        if (this.setups.get(space.id) !== job) return;
        const current = spaces().find((candidate) => candidate.id === space.id);
        if (!current || !this.pocketChildReady(request, current)) {
          this.setups.delete(space.id);
          return;
        }
        if (result.code === 0) {
          this.finishSetup(job, true, cx);
          return;
        }
        if (result.code !== 75)
          throw new Error(result.stderr.trim() || `Setup check exited ${result.code}.`);
        for (const tab of current.tabs) {
          if (!tab.named || tab.name !== "setup" || tab.panes !== 1) continue;
          const pane = panes().find((pane) => pane.tab === tab.id);
          const terminal = terminals().find((terminal) => terminal.address === pane?.terminal);
          const labels = terminal?.labels;
          if (!labels?.["pbogut.setup"]) continue;
          if (labels["pbogut.setup.state"] === "failed") {
            if (request.project.background && current.active && tab.active)
              throw new Error("Close the selected failed setup tab before retrying.");
            run("tab.close", { id: tab.id });
          }
          else if (labels["pbogut.setup.state"] === "running") {
            job.token = labels["pbogut.setup"];
            job.tab = tab.id;
            job.restart = labels["pbogut.setup.hash"] !== result.stdout.trim();
            if (current.active && !request.project.background) run("tab.select", { id: tab.id });
            return;
          }
        }
        job.before = new Set(current.tabs.map((tab) => tab.id));
        run("tab.new", {
          name: "setup",
          space: space.id,
          folder: space.folder,
          focus: false,
          argv: ["exec", "bash", job.args[0], "run", ...job.args.slice(2)],
        });
        cx.timer.after(15000, (cx) => {
          if (this.setups.get(space.id) === job && !job.tab) {
            this.finishSetup(job, false, cx, "The setup terminal did not appear.");
          }
        });
        cx.notify();
      } catch (error) {
        this.finishSetup(job, false, cx, String(error.message ?? error));
      }
    });
  }

  finishSetup(
    job,
    success,
    cx,
    detail = "See the setup tab. Reopen the project or reload its config to retry.",
  ) {
    if (this.setups.get(job.space) !== job) return;
    this.setups.delete(job.space);
    const space = spaces().find((space) => space.id === job.space);
    if (!space) return;
    if (!success) {
      if (job.retry) {
        this.startSetup(job.retry, space, cx);
        return;
      }
      notify({ title: "Project setup failed", body: `${space.folder}\n${detail}`, level: "error" });
      return;
    }
    if (job.restart) {
      this.startSetup(job.request, space, cx);
      return;
    }
    if (!job.request.project.background && space.active && job.focused && space.tabs.some((tab) => tab.id === job.previousTab))
      run("tab.select", { id: job.previousTab });
    job.request.setupDone = true;
    this.projectReady(job.request, space, false, cx);
  }

  updateSetups(cx) {
    for (const job of this.setups.values()) {
      const space = spaces().find((space) => space.id === job.space);
      if (!space) {
        this.setups.delete(job.space);
        continue;
      }
      if (job.request.project.background && space.active &&
          space.tabs.some(tab => tab.id === job.request.initial && tab.active))
        job.request.initial = null;
      const setupTab = space.tabs.find((tab) => tab.id === job.tab);
      if (setupTab) job.focused = space.active && setupTab.active;
      const terminal = terminals().find(
        (terminal) => terminal.labels?.["pbogut.setup"] === job.token,
      );
      const state = terminal?.labels?.["pbogut.setup.state"];
      if (state === "success" || state === "failed") {
        this.finishSetup(job, state === "success", cx);
        continue;
      }
      if (!job.tab && job.before) {
        const tab = space.tabs.find(
          (tab) => !job.before.has(tab.id) && tab.named && tab.name === "setup",
        );
        if (tab) {
          job.tab = tab.id;
          if (space.active && !job.request.project.background) run("tab.select", { id: tab.id });
        }
      }
      if (job.tab && !space.tabs.some((tab) => tab.id === job.tab) && !job.checking) {
        job.checking = true;
        cx.spawn(async (cx) => {
          try {
            const result = await exec("bash", job.args, {
              cwd: space.folder,
              on: space.machine ?? null,
            });
            this.finishSetup(
              job,
              result.code === 0,
              cx,
              "Setup was interrupted. Reopen the project to retry.",
            );
          } catch (error) {
            this.finishSetup(job, false, cx, String(error.message ?? error));
          }
        });
      }
    }
  }

  // Read Herdr's selection so clicks, shortcuts and scripted focus all count.
  syncTabs() {
    const live = spaces();
    this.activity.update(live, space =>
      this.setups.has(space.id) || this.closer.busy(space.id) || this.suspension.busy.has(space.id) ||
      this.documents.busy(space) || this.suspension.selection.has(space.id) ||
      (this.pending?.layout && this.pending.space === space.id),
      on => this.documents.ready(on));
    const previous = this.tabsBySpace;
    this.tabsBySpace = new Map();
    const saved = suspended();
    let active;
    for (const space of live) {
      const known = previous?.get(space.id);
      const ids = new Set(space.tabs.map((tab) => tab.id));
      let recent = known?.recent.filter((id) => ids.has(id)) ?? [];
      if (space.active) {
        const current = space.tabs.find((tab) => tab.active)?.id;
        if (current) {
          if (recent[0] !== current) recent = [current, ...recent.filter((id) => id !== current)];
          active = recent;
        }
      }
      this.tabsBySpace.set(space.id, { ids, recent });
      if (!this.suspension.busy.has(space.id) && !saved[space.id] && !this.documents.busy(space) &&
          space.tabs.some((tab) => !known?.ids.has(tab.id)))
        this.sortTabs(space);
    }
    return active;
  }

  sortTabs(space) {
    const tabs = [...space.tabs].sort(compareTabs);
    if (tabs.every((tab, index) => tab.id === space.tabs[index].id)) return;
    tabs.forEach((tab, index) => run("tab.move", { id: tab.id, index: index + 1 }));
  }

  complete(request, space, tab) {
    if (request.layout) {
      this.closeInitial(request, space);
    } else if (!request.background && (space.active || request.explicit)) {
      run("tab.select", { id: tab.id });
      // Repeating a shortcut doesn't change selection, but its pin may be offscreen.
      if (space.active && tab.active) run("pbogut-tab-bar.reveal");
    }
  }

  closeInitial(request, space) {
    if (!request.last || !request.layout?.initial || !space) return;
    const initial = space.tabs.find(
      (tab) => tab.id === request.layout.initial && !tab.named && tab.panes === 1,
    );
    if (request.layout.background && space.active && initial?.active) return;
    const roles = request.config.tabs;
    if (initial && space.tabs.some((tab) => tab.named && roles.includes(roleOf(tab.name)))) {
      run("tab.close", { id: initial.id });
    }
    request.layout.initial = null;
  }

  timeout(request, name, cx) {
    cx.timer.after(15000, (cx) => {
      if (this.pending !== request) return;
      this.pending = null;
      if (request.created && request.project?.createdByGit) {
        // The space already exists. Release the queue while waiting for its exact ID.
        this.delayedProjects.add(request);
        notify({ title: "Waiting for the new project space", body: request.project.folder, level: "info" });
        cx.timer.after(600_000, () => {
          if (this.delayedProjects.delete(request))
            notify({ title: "The new project space did not appear", body: request.project.folder, level: "error" });
        });
        this.drain(cx);
        return;
      }
      this.closeInitial(
        request,
        spaces().find((space) => space.id === request.space),
      );
      notify({
        title: `Could not create ${name}`,
        body: "It did not appear. Try opening it again.",
        level: "error",
      });
      this.drain(cx);
    });
  }

  loadSettings(request, space, cx) {
    request.loading = true;
    cx.spawn(async (cx) => {
      try {
        const paths = await machinePaths(space.machine, exec, { home: home(), appHome: appHome() });
        if (request.role === "dev" && isProject(space, shared(PROJECT_SPACES))) {
          request.config = await loadProjectConfig(
            space.folder,
            exec,
            readTextFile,
            `${paths.appHome}/herdr-project.json`,
            space.machine,
          );
        }
        request.paths = paths;
      } catch (error) {
        notify({
          title: "Could not load tab configuration",
          body: String(error.message ?? error),
          level: "error",
        });
      }
      if (this.pending !== request) return;
      request.loading = false;
      this.pending = null;
      // Recheck the space and existing tabs after the asynchronous file read.
      if (request.paths) this.queue.unshift(request);
      this.drain(cx);
    });
  }

  drain(cx) {
    while (!this.pending && this.queue.length) {
      const request = this.queue.shift();
      if (request.project) {
        if (!this.pocketChildReady(request)) continue;
        this.pending = request;
        this.openProject(request, cx);
        continue;
      }
      let space;
      if (request.background || request.layout?.background) {
        try {
          space = this.pocket.target(request.space);
        } catch (error) {
          request.error = error;
          if (request.layout) this.queue = this.queue.filter(next => next.layout !== request.layout);
          notify({ title: `Could not open ${request.role}`, body: error.message, level: "error" });
          continue;
        }
      } else {
        space = spaces().find((space) => space.id === request.space);
        if (!space || this.suspension.busy.has(space.id) || suspended()[space.id]) continue;
      }
      // Setup and each previous tab can take arbitrarily long. Check the
      // parent again before starting each program, then refresh the live tabs.
      const parent = request.layout?.parent;
      if (parent) {
        if (this.closer.busy(space.id) || !isProject(space, shared(PROJECT_SPACES)) ||
            (space.machine ?? null) !== (parent.machine ?? null) ||
            folderKey(space.folder) !== folderKey(parent.folder)) continue;
        if (!request.checked) {
          this.pending = request;
          request.loading = true;
          cx.spawn(async cx => {
            if (!(await this.parentReady(request, cx))) return;
            request.loading = false;
            request.checked = true;
            this.pending = null;
            this.queue.unshift(request);
            this.drain(cx);
          });
          continue;
        }
      }
      const tab = space.tabs.find((tab) => tab.named && roleOf(tab.name) === request.role);
      if (tab) {
        if (tab.name !== request.role) run("tab.rename", { id: tab.id, name: request.role });
        this.complete(request, space, tab);
        continue;
      }
      this.pending = request;
      if (
        !request.paths &&
        (space.machine || (request.role === "dev" && isProject(space, shared(PROJECT_SPACES))))
      ) {
        this.loadSettings(request, space, cx);
        continue;
      }
      const paths = request.paths ?? { appHome: appHome(), home: home() };
      const argv = commandFor(request.role, space, paths.appHome, paths.home, request.config?.dev);
      try {
        run("tab.new", {
          name: request.role,
          space: space.id,
          folder: space.folder || undefined,
          focus: false,
          // Replace the App's keep-open shell so program exit closes the pane.
          argv: argv ? ["exec", ...argv] : undefined,
        });
      } catch (error) {
        this.pending = null;
        if (request.background) request.error = error;
        this.closeInitial(request, space);
        notify({
          title: `Could not create ${request.role}`,
          body: String(error.message ?? error),
          level: "error",
        });
        continue;
      }
      // Creation talks to the core. Wait for the actual tab in spaces(), not a delay.
      this.timeout(request, request.role, cx);
    }
  }

  render(cx) {
    if (checking()) return div().h(0);
    this.syncTabs();
    this.closer.update(cx);
    this.updateSetups(cx);
    this.suspension.update(this.closer, cx);
    this.documents.update(cx);
    this.pocket.update(cx);
    const ready = machines().filter(m => m.layout === "ready" && this.documents.ready(m.name));
    for (const { name } of ready) {
      const pending = this.documents.documents?.get(name)?.snapshot?.value.pendingForks;
      for (const record of Object.values(pending ?? {})) {
        if (record.assignment?.state !== "queued" || this.assignments.has(record.id)) continue;
        this.assignments.add(record.id);
        cx.spawn(async () => {
          try {
            await acceptAssignment(name, record, this.documents);
          } catch (error) {
            notify({ title: "Could not create child worktree", body: String(error.message ?? error), level: "error" });
          } finally {
            this.assignments.delete(record.id);
          }
        });
      }
      if (this.linkedMachines.has(name)) continue;
      for (const space of unlinkedProjects(name)) this.linkWorktree(space, cx);
    }
    this.linkedMachines = new Set(ready.map(m => m.name));
    const startup = ready.filter(m => !this.checkedStartup.has(m.name));
    if (startup.length && spaces().some(s => s.active) && terminals().length) {
      for (const m of startup) this.checkedStartup.add(m.name);
      this.checkIdle(cx, new Set(startup.map(m => m.name)));
    }
    for (const request of this.delayedProjects) this.openedProject(request, cx);
    if (this.pending) {
      const request = this.pending;
      if (request.loading) return div().h(0);
      if (request.project) {
        if (request.created) this.openedProject(request, cx);
        return div().h(0);
      }
      const space = spaces().find((space) => space.id === request.space);
      const tab = space?.tabs.find((tab) => tab.named && roleOf(tab.name) === request.role);
      if (tab || !space) {
        this.pending = null;
        if (tab) this.complete(request, space, tab);
        this.drain(cx);
      }
    }
    return div().h(0);
  }
}
