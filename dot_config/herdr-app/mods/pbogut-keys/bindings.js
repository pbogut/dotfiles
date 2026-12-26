export const prefixBindings = {
  c: ["tab.new"],
  q: ["tab.close"],
  v: ["pane.split", { direction: "right" }],
  s: ["pane.split", { direction: "down" }],
  "shift-s": ["pbogut-keys.snooze-current"],
  "shift-z": ["pbogut-tabs.suspend"],
  w: ["pbogut-tabs.wake"],
  n: ["pbogut-tabs.new-child-worktree"],
  "shift-n": ["pbogut-tabs.new-sibling-worktree"],
  "shift-d": ["pbogut-tabs.remove-worktree"],
  x: ["pbogut-tabs.close-project"],
  f: ["pbogut-keys.folder-filter"],
};

export const pickers = { spaces: "pbogut-spaces", agents: "pbogut-agents" };
