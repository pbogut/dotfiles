// Shared by the Spaces UI and the always-loaded tab controller.
import { openOverlay, panes, run, setShared, shared } from "herdr";
import { assignmentKey, spaceAssignmentKey } from "./folders.js";
import { roleOf } from "./roles.js";

// Keep existing schedules (null or a timestamp) and unread bells independent
// of the tabs. A timer can return a space long before its first visit.
export const SNOOZES = "pbogut.spaces.snoozes";
// Same machine and worktree key as snooze, independent of its deadline and tabs.
export const KEEP_AWAKE = "pbogut.projects.keep-awake";
export const RETURNED = "returned";
export const snoozeKey = (s) =>
  shared("pbogut.projects.spaces")?.[s.id] === true && s.folder
    ? assignmentKey(s.machine, s.folder)
    : spaceAssignmentKey(s.machine, s.id);
export const snoozes = () => shared(SNOOZES) ?? {};
export const isSnoozed = (value) => value === null || Number.isFinite(value);
export const setSnooze = (key, value) => setShared(SNOOZES, { ...snoozes(), [key]: value });

export function clearSnooze(key) {
  const entries = snoozes();
  if (!Object.hasOwn(entries, key)) return;
  delete entries[key];
  setShared(SNOOZES, entries);
}

const SUSPENDED = "pbogut.spaces.suspended";
export const suspended = () => shared(SUSPENDED) ?? {};

export function saveSuspension(id, record) {
  const saved = { ...suspended() };
  if (record) saved[id] = record;
  else delete saved[id];
  setShared(SUSPENDED, saved);
}

export function wake(id) {
  if (!suspended()[id]) return false;
  run(`pbogut-tabs.restore@${id}`);
  return true;
}

export function unsnooze(key) {
  if (!isSnoozed(snoozes()[key])) return false;
  setSnooze(key, RETURNED);
  return true;
}

// Suspend alone leaves the schedule untouched, including a running timer.
export function confirmSnooze(space, until) {
  const tabs = tabPlan(space);
  const request = { id: space.id, key: snoozeKey(space), tabs, name: space.name };
  // Herdr converts undefined overlay values to null, an indefinite snooze.
  if (until !== undefined) request.until = until;
  openOverlay({
    mod: "pbogut-spaces",
    kind: "dialog",
    width: 460,
    height: (until === undefined ? 211 : 245) + Math.min(168, tabs.length * 24),
    props: { confirmSnooze: request },
  });
}

// Never capture shell history, task commands or terminal contents.
export function tabPlan(space) {
  const all = panes();
  return space.tabs.map((tab) => {
    const parts = all.filter((p) => p.tab === tab.id);
    const name = tab.named ? tab.name : "";
    const role = roleOf(name);
    const shell = !role || role.startsWith("shell");
    const folder = shell && parts.find((p) => p.cwd?.startsWith("/"))?.cwd;
    return {
      id: tab.id, name, role, active: tab.active,
      folder: folder || space.folder,
      panes: parts.map((p) => p.pane),
    };
  });
}
