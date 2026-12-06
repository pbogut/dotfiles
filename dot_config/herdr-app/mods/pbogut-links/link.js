import { openFile } from "./open-file.js";

// Remote clicks have no verified path. Keep expansion in the source machine's
// namespace; never resolve a remote path using this computer's filesystem.
function remotePath(link, source) {
  let path = link.raw;
  if (/^file:/i.test(path)) {
    // Match Herdr's handler_file_uri: remove URI metadata before decoding.
    path = path.slice(5).split(/[?#]/, 1)[0];
    if (path.startsWith("//")) {
      const uri = /^\/\/([^/]*)(\/.*)$/.exec(path);
      if (!uri || (uri[1] && uri[1].toLowerCase() !== "localhost")) return null;
      path = uri[2];
    }
    try { return decodeURIComponent(path); } catch { return null; }
  }
  // Herdr's without_suffix removes exactly one trailing period, before
  // diagnostic coordinates. Commas and other filename punctuation stay.
  path = path.replace(/\.$/, "");
  const range = link.line && /(?:#L\d+(?:-L?\d+)?|:\d+-L?\d+)$/.exec(path);
  path = range ? path.slice(0, range.index) : path.replace(/(?::\d+){1,2}$/, "");
  if (path.startsWith("$PWD/") && source.cwd) path = source.cwd + path.slice(4);
  if (!path.includes("/") || /^[a-z][\w+.-]*:/i.test(path) ||
      /[\x00-\x1f]/.test(path) || /\$(?!HOME\/)/.test(path)) return null;
  return path;
}

export async function handleLink({ link, source }) {
  if (link.kind !== "file" || !source.space) return "pass";
  const path = link.path || (source.machine ? remotePath(link, source) : null);
  if (!path || (!source.cwd && !/^(?:\/|~\/|\$HOME\/)/.test(path))) return "pass";
  await openFile({ path, line: link.line }, source);
  return "handled";
}
