import { appHome, exec, notify } from "herdr";

export async function openFileHint(hit, source) {
  const path = hit.path.startsWith("/") ? hit.path : `${source.cwd}/${hit.path}`;
  const options = { on: source.machine };
  // Inspect only the selected file. Hosts without `file` can still use the editor.
  const type = await exec("file", ["-Lb", "--mime-type", "--", path], options).catch(() => null);
  if (!type?.stdout.startsWith("image/")) return openFile(hit, source);
  try {
    const result = await exec("xdg-open", [path], options);
    if (result.code !== 0) throw new Error(result.stderr?.trim() || path);
  } catch (error) {
    notify({ title: "Could not open image", body: String(error.message ?? error), level: "error" });
  }
}

export async function openFile(hit, source) {
  const { space, machine, cwd } = source;
  const id = machine && space.startsWith(`${machine}/`) ? space.slice(machine.length + 1) : space;
  try {
    let path = hit.path;
    if (/^(?:~|\$HOME)\//.test(path)) {
      const home = await exec("sh", ["-c", 'printf "%s" "$HOME"'], { on: machine });
      if (home.code !== 0 || !home.stdout) throw new Error(home.stderr?.trim() || "Could not resolve the source machine's home");
      path = home.stdout + path.slice(path.indexOf("/"));
    }
    const args = [
      ...(!machine ? [`HERDR_APP_HOME=${appHome()}`] : []),
      `HERDR_APP_SPACE_ID=${id}`, "herdr-app-vim",
      ...(hit.line ? ["--line", String(hit.line)] : []), "--", path,
    ];
    const result = await exec("env", args, { cwd, on: machine });
    if (result.code !== 0) throw new Error(result.stderr?.trim() || path);
  } catch (error) {
    notify({ title: "Could not open file in Neovim", body: String(error.message ?? error), level: "error" });
  }
}
