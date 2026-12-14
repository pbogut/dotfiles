import { machines } from "herdr";

// Herdr keeps the previous layout in spaces() during outages and reconnects.
// Wait for its current layout snapshot before exposing remote targets again.
export function available() {
  const ready = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name));
  const machine = (name) => !name || ready.has(name);
  const address = (id) => !id.includes("/") || machine(id.split("/")[0]);
  return {
    machine,
    address,
    space: (s) => machine(s.machine),
    terminal: (t) => address(t.address),
  };
}
