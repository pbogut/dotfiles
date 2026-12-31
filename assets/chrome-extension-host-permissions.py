"""Replace a Chromium extension's requested hosts in a ZIP streamed by chezmoi."""

import io
import json
import sys
import zipfile


with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    manifest = json.loads(archive.read("manifest.json"))
    manifest.pop("optional_host_permissions", None)
    manifest["host_permissions"] = json.loads(sys.argv[1])

    with zipfile.ZipFile(sys.stdout.buffer, "w") as output:
        for entry in archive.infolist():
            if entry.filename == "manifest.json":
                output.writestr(entry, json.dumps(manifest, indent=2) + "\n")
            else:
                output.writestr(entry, archive.read(entry))
