// The mod's exec() has no stdin. Keep hc connect local and let Core route
// requests to the right session, including machines with a custom transport.
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { core } from "./recovery.mjs";

const name = "pbogut-projects";

async function watch() {
  const app = process.ppid;
  const child = spawn("hc", ["events", "--json"], { stdio: ["ignore", "pipe", "inherit"] });
  const timer = setTimeout(() => child.kill(), 240000);
  // The App can exit without cancelling exec(). Don't keep an orphaned
  // subscriber forwarding events into the next window.
  const parent = setInterval(() => {
    if (process.ppid !== app) child.kill();
  }, 1000);
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const { method, params } = JSON.parse(line);
      // Refresh all connected machines after subscribing, including after a
      // missed event. This closes the gap between two subscriptions.
      let command = "pbogut-tabs.documents";
      if (method === "event" && params.type === "doc" && params.data.name === name) {
        const change = [params.machine ?? null, params.data.version];
        command += `@${encodeURIComponent(JSON.stringify(change))}`;
      } else if (method && method !== "missed") continue;
      await new Promise((resolve, reject) => {
        execFile("herdr-app", ["do", command], { timeout: 5000 }, error => error ? reject(error) : resolve());
      });
    }
    if (child.exitCode) throw new Error("Herdr event connection closed");
  } finally {
    clearInterval(parent);
    clearTimeout(timer);
    child.kill();
  }
}

async function spaces(on) {
  const { value } = await core("doc.get", { name: "herdr-app", on });
  return (value?.spaces ?? []).map(({ id, folder }) => ({ id, folder }));
}

if (process.argv[2] === "watch") {
  await watch();
} else {
  const { on, value, version, layout } = JSON.parse(process.argv.slice(2).join(""));
  try {
    const result = layout ? await spaces(on) :
      await core(version === undefined ? "doc.get" : "doc.set", { name, on, version, value });
    console.log(JSON.stringify(result));
  } catch (error) {
    if (error.kind !== "conflict") throw error;
    console.log('{"conflict":true}');
  }
}
